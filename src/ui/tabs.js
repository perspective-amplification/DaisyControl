// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * The page's tabs: one bar of buttons, each showing one panel of sections.
 * Switching tabs only shows and hides panels: nothing is sent to the pedal,
 * and what a hidden panel holds (a sounds draft, the editor) stays as it is.
 * The open tab is kept in the address (#sounds and so on), replaced rather
 * than added to the history, so a reload opens it and Back does not step
 * through tabs. A tab can be left out of the bar while it does not apply (Cab
 * IRs, without an amp-build pedal). Keyboard: the ARIA tabs pattern (arrow keys, Home and End
 * move between tabs and open them; Tab goes on into the panel).
 */

/** The tabs, in order; the first is the one with no name in the address. */
export const TAB_IDS = /** @type {const} */ (['pedal', 'sounds', 'chains', 'configuration', 'cab', 'settings', 'log']);

/** @typedef {typeof TAB_IDS[number]} TabId */

/**
 * The tab an address's fragment names, or the first.
 * @param {string} hash location.hash, with or without the '#'
 * @returns {TabId}
 */
export function tabFromHash(hash) {
  const name = hash.replace(/^#/, '').toLowerCase();
  return /** @type {readonly string[]} */ (TAB_IDS).includes(name) ? /** @type {TabId} */ (name) : TAB_IDS[0];
}

/**
 * The fragment for a tab: none for the first.
 * @param {TabId} id
 */
export function hashFor(id) {
  return id === TAB_IDS[0] ? '' : `#${id}`;
}

/**
 * The tab a key moves to from the current one, or null for other keys.
 * @param {TabId} current
 * @param {string} key KeyboardEvent.key
 * @param {readonly TabId[]} [ids] The tabs in the bar now, in order; default all
 * @returns {TabId | null}
 */
export function tabForKey(current, key, ids = TAB_IDS) {
  const i = ids.indexOf(current);
  const n = ids.length;
  switch (key) {
    case 'ArrowRight': return ids[(i + 1) % n];
    case 'ArrowLeft': return ids[(i + n - 1) % n];
    case 'Home': return ids[0];
    case 'End': return ids[n - 1];
    default: return null;
  }
}

/**
 * The text of the count on the Log tab: new warnings and errors seen while
 * another tab was open.
 * @param {number} n
 */
export function unseenText(n) {
  if (n <= 0) return '';
  return n > 99 ? '99+' : String(n);
}

/**
 * @typedef {object} TabsElements
 * @property {HTMLElement} bar The element with role="tablist"
 * @property {Location} location
 * @property {History} history
 * @property {Window} window
 */

export class Tabs {
  /**
   * Each tab button has role="tab", data-tab="<id>" and aria-controls naming
   * its panel. A panel may hold an element with data-tab-empty, shown while
   * every section in the panel is hidden (no pedal connected).
   * @param {TabsElements} els
   */
  constructor(els) {
    this.els = els;
    /** @type {Map<TabId, { tab: HTMLElement, panel: HTMLElement }>} */
    this.tabs = new Map();
    for (const tab of els.bar.querySelectorAll('[role="tab"]')) {
      const id = tabFromHash(/** @type {HTMLElement} */ (tab).dataset.tab ?? '');
      const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '');
      if (!panel) throw new Error(`tab ${id} has no panel`);
      this.tabs.set(id, { tab: /** @type {HTMLElement} */ (tab), panel });
      tab.addEventListener('click', () => this.open(id));
      tab.addEventListener('keydown', (e) => this.onKey(/** @type {KeyboardEvent} */ (e), id));
    }
    /** @type {TabId} */
    this.current = TAB_IDS[0];
    /** Listeners for a tab being opened. @type {((id: TabId) => void)[]} */
    this.listeners = [];
    this.watchEmpty();
    this.open(tabFromHash(els.location.hash), { scroll: false, write: false });
    // A reload puts the bar's own scroll back after this runs: reveal again.
    if (els.window.document.readyState !== 'complete') els.window.addEventListener('load', () => this.reveal(), { once: true });
    // Someone edits the address, or follows a link to a tab.
    els.window.addEventListener('hashchange', () => this.open(tabFromHash(els.location.hash), { write: false }));
  }

  /** @param {(id: TabId) => void} listener */
  onOpen(listener) {
    this.listeners.push(listener);
  }

  /**
   * Puts a tab in the bar or leaves it out. If it is left out while open, the
   * first tab opens. The first tab is always in the bar.
   * @param {TabId} id @param {boolean} shown
   */
  setShown(id, shown) {
    const entry = this.tabs.get(id);
    if (!entry || id === TAB_IDS[0] || entry.tab.hidden === !shown) return;
    // Hiding what has the keyboard's focus would lose its place in the page.
    const active = this.els.window.document.activeElement;
    const focus = active !== null && (entry.tab.contains(active) || entry.panel.contains(active));
    entry.tab.hidden = !shown;
    if (!shown && this.current === id) this.open(TAB_IDS[0], { focus });
  }

  /**
   * Opens a tab, or the first if that one is not in the bar.
   * @param {TabId} id
   * @param {{ focus?: boolean, scroll?: boolean, write?: boolean }} [options]
   */
  open(id, options = {}) {
    const { focus = false, scroll = true, write = true } = options;
    const target = this.tabs.get(id);
    if (!target) return;
    if (target.tab.hidden) {
      this.open(TAB_IDS[0], { ...options, write: true });
      return;
    }
    const changed = id !== this.current;
    this.current = id;
    for (const [tid, { tab, panel }] of this.tabs) {
      const selected = tid === id;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      panel.hidden = !selected;
    }
    if (focus) target.tab.focus();
    this.reveal();
    if (write) {
      const url = `${this.els.location.pathname}${this.els.location.search}${hashFor(id)}`;
      this.els.history.replaceState(this.els.history.state, '', url);
    }
    // With the page scrolled past the bar, start the new panel at its top.
    if (scroll && changed) {
      const top = this.els.bar.getBoundingClientRect().top + this.els.window.scrollY;
      if (this.els.window.scrollY > top) this.els.window.scrollTo({ top });
    }
    for (const listener of this.listeners) listener(id);
  }

  /** On a narrow screen, scrolls the bar so the open tab is in view. */
  reveal() {
    this.tabs.get(this.current)?.tab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  /** @param {KeyboardEvent} e @param {TabId} id */
  onKey(e, id) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const next = tabForKey(id, e.key, TAB_IDS.filter((t) => this.tabs.get(t)?.tab.hidden === false));
    if (!next) return;
    e.preventDefault();
    this.open(next, { focus: true });
  }

  /**
   * Shows each panel's note for when it has nothing to show, following the
   * sections' hidden attributes as the panels set them.
   */
  watchEmpty() {
    /** @type {{ note: HTMLElement, sections: HTMLElement[] }[]} */
    const watched = [];
    for (const { panel } of this.tabs.values()) {
      const note = /** @type {HTMLElement | null} */ (panel.querySelector('[data-tab-empty]'));
      if (!note) continue;
      const sections = /** @type {HTMLElement[]} */ ([...panel.querySelectorAll(':scope > section')]);
      watched.push({ note, sections });
    }
    const update = () => {
      for (const { note, sections } of watched) note.hidden = sections.some((s) => !s.hidden);
    };
    update();
    const observer = new MutationObserver(update);
    for (const { sections } of watched) for (const s of sections) observer.observe(s, { attributes: true, attributeFilter: ['hidden'] });
  }
}
