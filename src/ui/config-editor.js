// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import {
  DraftHistory, addChain, addChainFile, addEffect, chainFile, capacity, draftBytes, draftFromConfiguration, draftJson, followEntry, missingEffects,
  draftProblems, soundFitWarnings, duplicateEntry, entryKey, entryName, entrySummary, moveEntry, newDraft, openFile, removeEntry,
  renameEntry, setName,
} from '../model/config-draft.js';
import {
  OUTDATED_TEXT, PedalChainsWatch, bytesText, checkConfigurationFile, configurationFileName, pedalChainsMark, perMille, soundsChangedText,
} from '../model/configuration.js';
import { isValidKey } from '../link/records.js';
import { MAX_KEY_LENGTH, MAX_NAME_LENGTH } from '../link/protocol.js';
import { uploadConfirmLines } from './configuration-panel.js';
import { askConfirm } from './dialog.js';
import { chooseLibraryChain } from './library-dialog.js';
import { BUILT_IN_LIBRARY, offerChain } from '../model/chain-library.js';
import { LibraryFetchError, LibraryShelf, chainAddress, fetchChainFile } from '../model/library-fetch.js';
import { ChainEditor } from './chain-editor.js';
import { AddRow, ChainsPanel } from './chains-panel.js';
import { button, make, saveBlob } from './dom.js';

/** @typedef {import('../model/config-draft.js').Draft} Draft */
/** @typedef {import('../model/config-draft.js').PedalFacts} PedalFacts */
/** @typedef {import('../model/configuration.js').ConfigurationStore} ConfigurationStore */
/** @typedef {import('../model/session.js').PedalSession} PedalSession */
/** @typedef {import('../model/connection.js').Connection} Connection */
/** @typedef {import('../model/type-catalogue.js').TypeCatalogue} TypeCatalogue */

/**
 * @typedef {object} ConfigEditorElements
 * @property {HTMLElement} section
 * @property {HTMLElement} source
 * @property { box: HTMLElement, text: HTMLElement, open: HTMLButtonElement } outdated Shown when the pedal's chains have changed since
 * @property {HTMLElement} status
 * @property {HTMLElement} chainView Where the chain editor goes, on the Chains tab
 * @property {HTMLInputElement} name
 * @property {HTMLElement} entries
 * @property {HTMLElement[]} addRows Where the ways to add to the list go: above it and below it
 * @property {HTMLInputElement} chainFile
 * @property {HTMLButtonElement} undo
 * @property {HTMLButtonElement} redo
 * @property {HTMLButtonElement} saveJson
 * @property {HTMLButtonElement} saveBin
 * @property {HTMLButtonElement} upload
 * @property {HTMLButtonElement} close
 * @property {HTMLElement} problems
 * @property {HTMLElement} heap
 * @property {HTMLElement} chains
 * @property {HTMLElement} types
 * @property {HTMLElement} sounds
 * @property {HTMLButtonElement} openRunning
 * @property {HTMLButtonElement} openNew
 * @property {HTMLButtonElement} openFile
 * @property {HTMLInputElement} file
 * @property {import('./chains-panel.js').ChainsPanelElements} chainsTab
 */

/** @param {string[]} cells @param {boolean} [problem] */
function row(cells, problem) {
  const tr = document.createElement('tr');
  cells.forEach((text, i) => {
    const td = make(i === 0 ? 'th' : 'td', text);
    if (i === 0) td.setAttribute('scope', 'row');
    tr.append(td);
  });
  if (problem) tr.lastElementChild?.classList.add('problem');
  return tr;
}

/**
 * The configuration editor (phase 7c): a view in the page that holds a draft
 * configuration, opened from the running one, a file or empty, and changed
 * entry by entry with undo and redo. It sends nothing to the pedal except
 * effect type descriptions (DESCRIBE_TYPE, read-only) and, after the user
 * confirms, the upload through the Configuration section's store. Text from
 * the pedal or a file is set with textContent.
 *
 * Its chains are edited on the Chains tab (chains-panel.js, chain-editor.js),
 * which works on the same draft.
 */
export class ConfigEditor {
  /**
   * @param {ConfigEditorElements} els
   * @param {{ store: ConfigurationStore, session: PedalSession, conn: Connection, catalogue: TypeCatalogue, storage?: Storage | null, tabs: import('./tabs.js').Tabs }} deps
   */
  constructor(els, deps) {
    this.els = els;
    this.store = deps.store;
    this.session = deps.session;
    this.conn = deps.conn;
    this.catalogue = deps.catalogue;
    this.tabs = deps.tabs;
    /** @type {DraftHistory | null} */
    this.history = null;
    /** Where the draft came from, for the status line. */
    this.origin = '';
    /**
     * The sound list version the draft's sounds were read at, if they came
     * from the pedal; 'lost' once the pedal has disconnected since, as a
     * version from before a restart says nothing (protocol version 16).
     * @type {number | 'lost' | null}
     */
    this.soundsReadAt = null;
    /** What to focus after the list is drawn again. @type {{ index: number, role: string } | null} */
    this.focusAfter = null;
    /** Type keys asked for, so each is asked once per render cycle. @type {Set<string>} */
    this.asked = new Set();
    /** Whether the pedal still runs the chains the draft came from. */
    this.pedalChains = new PedalChainsWatch();
    this.chainEditor = new ChainEditor(els.chainView, this);
    this.chainsPanel = new ChainsPanel(els.chainsTab, this);
    this.addRows = els.addRows.map((row) => new AddRow(row, this));
    /** Fetches from other sites, only when the user acts (AGENTS.md). @type {import('../model/library-fetch.js').FetchFn} */
    this.fetch = (input, init) => fetch(input, init);
    this.shelf = new LibraryShelf({
      fetch: this.fetch,
      storage: deps.storage ?? null,
      readBuiltIn: async (path) => {
        const res = await fetch(`${BUILT_IN_LIBRARY}${path}`);
        if (!res.ok) throw new LibraryFetchError(`The chain library kept with the app cannot be read (HTTP ${res.status}).`);
        return new Uint8Array(await res.arrayBuffer());
      },
    });

    els.openRunning.addEventListener('click', () => void this.openRunning());
    for (const o of [els.outdated, els.chainsTab.outdated]) {
      o.text.textContent = OUTDATED_TEXT;
      o.open.addEventListener('click', () => void this.openRunning());
    }
    els.openNew.addEventListener('click', () => void this.open(newDraft(), 'A new configuration.'));
    els.openFile.addEventListener('click', () => els.file.click());
    els.file.addEventListener('change', () => void this.openChosenFile());
    els.undo.addEventListener('click', () => this.undo());
    els.redo.addEventListener('click', () => this.redo());
    els.saveJson.addEventListener('click', () => this.saveJson());
    els.saveBin.addEventListener('click', () => this.saveBin());
    els.upload.addEventListener('click', () => void this.upload());
    els.close.addEventListener('click', () => void this.close());
    els.name.addEventListener('change', () => this.rename());
    els.chainFile.addEventListener('change', () => void this.addChosenChain());
    this.tabs.onOpen((id) => { if (id === 'chains') this.showChains(); });
    els.section.addEventListener('keydown', (e) => this.onKey(e));
    this.store.on('change', () => {
      this.pedalChains.look(this.store.running, this.pedalMark());
      this.renderOpeners();
      if (this.history) this.render();
    });
    // The Configuration section is hidden while the editor is open, so the
    // store's messages (a refused upload, say) are shown here too.
    this.store.on('message', (m) => { if ((this.history || this.onChains) && m) this.say(m.text); });
    this.session.on('change', () => this.renderOpeners());
    this.conn.on('state', ({ state }) => {
      if (typeof this.soundsReadAt === 'number' && (state === 'disconnected' || state === 'lost' || state === 'connecting')) {
        this.soundsReadAt = 'lost';
      }
      this.renderOpeners();
      if (this.history) this.render();
    });
    window.addEventListener('beforeunload', (e) => {
      if (this.history?.dirty) e.preventDefault();
    });
    this.renderOpeners();
  }

  /** Whether the Chains tab is the open one. */
  get onChains() { return this.tabs.current === 'chains'; }

  get draft() {
    return /** @type {DraftHistory} */ (this.history).current;
  }

  /** @param {string | null} text */
  say(text) {
    this.els.status.textContent = text ?? '';
    this.els.chainsTab.status.textContent = text ?? '';
  }

  /** Where the draft came from, and whether it has changed. */
  sourceText() {
    return `${this.origin}${this.history?.dirty ? ' Changed since opened or saved.' : ''}`;
  }

  /** An effect type as the lists of them name it. @param {string} key */
  typeLabel(key) {
    const name = this.catalogue.types.get(key)?.name;
    return name ? `${name} (${key})` : key;
  }

  pedalMark() {
    return pedalChainsMark(this.store.running, this.session.effects, this.conn.info?.firmwareVersion ?? '');
  }

  renderOpeners() {
    this.els.openRunning.disabled = !this.store.canRead;
    for (const o of [this.els.outdated, this.els.chainsTab.outdated]) {
      o.box.hidden = !this.history || !this.pedalChains.changed;
      o.open.disabled = !this.store.canRead;
    }
    this.chainsPanel.render();
  }

  /** The Chains tab was opened: with a draft open, shows a chain of it. */
  showChains() {
    if (this.history && !this.chainEditor.isOpen) this.openFirstChain();
    this.chainsPanel.render();
  }

  openFirstChain() {
    const first = this.draft.entries.findIndex((e) => e.kind === 'chain');
    if (first >= 0) this.chainEditor.open(first, { focus: false });
  }

  /**
   * @param {Draft} draft @param {string} origin
   * @param {number | null} [soundsReadAt] The sound list version, if its sounds are the pedal's
   */
  async open(draft, origin, soundsReadAt = null) {
    if (this.history?.dirty && !(await this.confirmDiscard())) return;
    this.chainEditor.shut();
    this.history = new DraftHistory(draft);
    this.origin = origin;
    this.soundsReadAt = soundsReadAt;
    if (soundsReadAt === null) this.pedalChains.forget();
    else this.pedalChains.opened(this.store.running, this.pedalMark());
    this.renderOpeners();
    this.asked.clear();
    document.body.classList.add('editing');
    this.els.section.hidden = false;
    this.say(null);
    this.render();
    if (this.onChains) this.chainsPanel.focus();
    else this.els.section.querySelector('h2')?.focus();
  }

  /**
   * A configuration to add a chain to: the open one, else the pedal's, else
   * an empty one with no pedal connected. Never an empty one beside a pedal,
   * as uploading it would replace all the pedal's chains.
   * @returns {Promise<boolean>} Whether there is one now
   */
  async ensureDraft() {
    if (this.history) return true;
    if (this.store.canRead) {
      await this.openRunning();
      return !!this.history;
    }
    if (this.conn.state !== 'disconnected' && this.conn.state !== 'lost') {
      this.say('The pedal’s configuration cannot be read just now, so nothing was added. Try again in a moment.');
      return false;
    }
    await this.open(newDraft(), 'A new configuration, started with no pedal connected. Uploading it would replace all of a pedal’s chains.');
    return true;
  }

  async openRunning() {
    const got = await this.store.read();
    if (!got) return;
    await this.open(draftFromConfiguration(got.configuration, { fromPedal: true }), `The pedal’s running configuration, read ${new Date().toLocaleTimeString()}.`, got.listVersion);
  }

  async openChosenFile() {
    const file = this.els.file.files?.[0];
    this.els.file.value = '';
    if (!file) return;
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (err) {
      this.store.message(`Could not read ${file.name}: ${/** @type {Error} */ (err).message}`);
      return;
    }
    const result = openFile(file.name, bytes);
    if (!result.draft) {
      await askConfirm({ title: 'This file cannot be opened', lines: [`${file.name} cannot be edited:`], list: result.problems, confirmLabel: 'Close', noConfirm: true });
      return;
    }
    await this.open(result.draft, `From ${file.name}.`);
  }

  async confirmDiscard() {
    const answer = await askConfirm({
      title: 'Discard the changes?',
      lines: ['The configuration in the editor has changes that are not saved to a file or uploaded. They are lost if you go on.'],
      confirmLabel: 'Discard changes',
    });
    return !!answer;
  }

  async close() {
    if (this.history?.dirty && !(await this.confirmDiscard())) return;
    this.history = null;
    this.chainEditor.shut();
    document.body.classList.remove('editing');
    this.els.section.hidden = true;
    this.say(null);
    this.chainsPanel.render();
    if (this.onChains) this.chainsPanel.focus();
    else this.els.openRunning.focus();
  }

  /** @param {Draft} next @param {string} [said] */
  apply(next, said) {
    const h = /** @type {DraftHistory} */ (this.history);
    this.changeDraft(() => h.push(next));
    this.say(said ?? null);
    this.render();
  }

  /**
   * Changes the draft, keeping the open chain open wherever it went in the
   * list, and closing it if it is gone.
   * @param {() => void} change
   */
  changeDraft(change) {
    const before = this.draft;
    change();
    if (!this.chainEditor.isOpen) return;
    const index = followEntry(before, this.draft, this.chainEditor.index);
    if (index < 0) this.chainEditor.shut();
    else this.chainEditor.index = index;
  }

  undo() {
    const h = this.history;
    if (!h?.canUndo) return;
    this.changeDraft(() => h.undo());
    this.say('Undone.');
    this.render();
  }

  redo() {
    const h = this.history;
    if (!h?.canRedo) return;
    this.changeDraft(() => h.redo());
    this.say('Redone.');
    this.render();
  }

  /** @param {KeyboardEvent} e */
  onKey(e) {
    if (!this.history || !(e.ctrlKey || e.metaKey)) return;
    const t = /** @type {HTMLElement} */ (e.target);
    if (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA') return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); } else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); this.redo(); }
  }

  rename() {
    const name = this.els.name.value;
    if (name === this.draft.name) return;
    if (!/^[\x20-\x7e]{1,23}$/.test(name)) {
      this.say(`A name is 1 to ${MAX_NAME_LENGTH} printable ASCII characters; the name is unchanged.`);
      this.els.name.value = this.draft.name;
      return;
    }
    this.apply(setName(this.draft, name), `Named “${name}”.`);
  }

  /**
   * Starts a chain holding one effect, at the end of the list, and opens it.
   * @param {string} key The effect's type
   */
  async newChain(key) {
    if (!key || !(await this.ensureDraft())) return;
    // Its name, if the pedal has not described it yet
    if (!this.catalogue.types.has(key) && this.conn.isConnected) await this.catalogue.getAll([key]);
    if (!this.history) return;
    const next = addChain(this.draft, key, `New ${this.catalogue.types.get(key)?.name ?? key}`, this.typeKeys());
    const index = next.entries.length - 1;
    this.apply(next, `Added the chain “${entryName(next.entries[index])}”, holding ${key}, at the end of the configuration.`);
    this.chainEditor.open(index);
    this.chainsPanel.render();
  }

  /** Puts a missing effect back in the list as itself. @param {string} key */
  putBack(key) {
    if (!key) return;
    try {
      const next = addEffect(this.draft, key);
      this.focusAfter = { index: next.entries.length - 1, role: 'delete' };
      this.apply(next, `Put back ${this.typeLabel(key)}, at the end.`);
    } catch (err) {
      this.say(`Not added: ${/** @type {Error} */ (err).message}.`);
    }
  }

  /** Adds the chain in the file chosen with Add chain from file. */
  async addChosenChain() {
    const file = this.els.chainFile.files?.[0];
    this.els.chainFile.value = '';
    if (!file) return;
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (err) {
      this.say(`Could not read ${file.name}: ${/** @type {Error} */ (err).message}`);
      return;
    }
    await this.addChainBytes(bytes, file.name);
  }

  /**
   * Adds a chain from its file's bytes, at the end, as Add chain from file
   * and Add chain from library do. @param {Uint8Array} bytes @param {string} from
   */
  async addChainBytes(bytes, from) {
    if (!(await this.ensureDraft())) return;
    const r = addChainFile(this.draft, bytes, this.typeKeys());
    if (!r.draft) {
      await askConfirm({ title: 'This chain cannot be added', lines: [`${from} is not added:`], list: r.problems, confirmLabel: 'Close', noConfirm: true });
      return;
    }
    const added = r.draft.entries[r.draft.entries.length - 1];
    const json = added.kind === 'chain' ? added.json : null;
    const credit = json?.author ? ` It is by ${json.author}${json.licence ? `, shared under ${json.licence}` : ''}.` : '';
    const renamed = r.renamedFrom ? ` Its key ${r.renamedFrom} was taken, so it is ${entryKey(added)}.` : '';
    const index = r.draft.entries.length - 1;
    if (!this.onChains) this.focusAfter = { index, role: 'edit' };
    this.apply(r.draft, `Added the chain “${entryName(added)}” from ${from}, at the end.${credit}${renamed} It has no sound yet: add one on the Sounds tab after uploading.`);
    if (this.onChains) {
      this.chainEditor.open(index);
      this.chainsPanel.render();
    }
  }

  /**
   * Add chain from library: the libraries on the shelf (the base set kept
   * with the app, and those the user has added), each chain offered if the
   * connected pedal has its effect types and firmware. A library is fetched
   * only when the user picks it or presses Refresh in the dialog.
   */
  async addFromLibrary() {
    const pedal = this.pedalForLibrary();
    const chosen = await chooseLibraryChain({ shelf: this.shelf, offer: (c) => offerChain(c, pedal) });
    if (!chosen) return;
    let bytes;
    try {
      bytes = await this.shelf.chainBytes(chosen.id, chosen.chain);
    } catch (err) {
      this.say(err instanceof LibraryFetchError ? err.message : `${chosen.chain.name} could not be read: ${/** @type {Error} */ (err).message}.`);
      return;
    }
    await this.addChainBytes(bytes, `the library ${chosen.library.name}`);
  }

  /** What offerChain() checks a chain against: the connected pedal, or null. */
  pedalForLibrary() {
    if (!this.conn.isConnected || !this.conn.info) return null;
    return { types: this.store.types ? this.store.types.map((t) => t.key) : null, firmwareVersion: this.conn.info.firmwareVersion ?? null };
  }

  /** Add chain from address: a single chain file on a site, fetched once the user confirms. */
  async addFromAddress() {
    const r = await askConfirm({
      title: 'Add chain from address',
      lines: [
        'The address of a chain’s .json file, published on a site such as GitHub Pages.',
        'It is fetched once, now; the site sees your IP address, as any site you visit does. Nothing else is sent.',
      ],
      input: { label: 'Address', value: '', problem: (t) => chainAddress(t).problem },
      confirmLabel: 'Fetch and add',
    });
    if (!r) return;
    const { url } = chainAddress(r.value);
    if (!url) return;
    this.say(`Fetching the chain from ${url.host}…`);
    let bytes;
    try {
      bytes = await fetchChainFile(this.fetch, url);
    } catch (err) {
      this.say(err instanceof LibraryFetchError ? err.message : `The chain could not be fetched: ${/** @type {Error} */ (err).message}.`);
      return;
    }
    await this.addChainBytes(bytes, url.host);
  }

  /** Saves one chain to a file of its own. @param {number} index */
  saveChain(index) {
    const { json, problems } = chainFile(this.draft, index);
    if (!json) { this.say(`Not saved: ${problems.join(' ')}`); return; }
    const name = `${json.key}.json`;
    saveBlob(new Blob([`${JSON.stringify(json, null, 2)}\n`], { type: 'application/json' }), name);
    this.say(`Saved the chain “${json.name}” as ${name}.`);
  }

  /** @param {number} index @param {number} to */
  move(index, to) {
    if (to < 0 || to >= this.draft.entries.length) return;
    const name = entryName(this.draft.entries[index], this.catalogue.types);
    this.focusAfter = { index: to, role: to < index ? 'up' : 'down' };
    this.apply(moveEntry(this.draft, index, to), `Moved “${name}” to place ${to + 1} of ${this.draft.entries.length}.`);
  }

  /** Opens a chain in the chain editor, on the Chains tab. @param {number} index */
  editChain(index) {
    this.say(null);
    this.chainEditor.open(index, { focus: false });
    this.tabs.open('chains');
    this.chainEditor.heading.focus();
  }

  /** Back from the chain editor. @param {number} index The chain that was open */
  showConfiguration(index) {
    this.tabs.open('configuration');
    /** @type {HTMLElement | null} */ (this.els.entries.children[index]?.querySelector('[data-role="edit"]'))?.focus();
  }

  /** @param {number} index */
  duplicate(index) {
    const next = duplicateEntry(this.draft, index, this.typeKeys());
    this.focusAfter = { index: index + 1, role: 'name' };
    this.apply(next, `Copied as “${entryName(next.entries[index + 1])}” (${entryKey(next.entries[index + 1])}). Sounds stay with the original.`);
  }

  /** @param {number} index */
  remove(index) {
    const name = entryName(this.draft.entries[index], this.catalogue.types);
    const { draft, removedSounds } = removeEntry(this.draft, index);
    const n = draft.entries.length;
    this.focusAfter = n ? { index: Math.min(index, n - 1), role: 'delete' } : null;
    const sounds = removedSounds ? ` and its ${removedSounds} sound${removedSounds === 1 ? '' : 's'}` : '';
    this.apply(draft, `Deleted “${name}”${sounds}. Undo brings ${removedSounds ? 'them' : 'it'} back.`);
  }

  /**
   * @param {number} index @param {'key' | 'name'} field @param {HTMLInputElement} input
   */
  changeEntry(index, field, input) {
    const e = this.draft.entries[index];
    const value = input.value;
    const was = field === 'key' ? entryKey(e) : entryName(e);
    if (value === was) return;
    const bad = field === 'key'
      ? (!isValidKey(value) ? `A key is 1 to ${MAX_KEY_LENGTH} characters a-z, 0-9 or _.` : null)
      : (!/^[\x20-\x7e]{1,23}$/.test(value) ? `A name is 1 to ${MAX_NAME_LENGTH} printable ASCII characters.` : null);
    if (bad) {
      this.say(`${bad} “${was}” is unchanged.`);
      input.value = was;
      return;
    }
    try {
      const moved = field === 'key' ? this.draft.sounds.filter((s) => s.chain === was).length : 0;
      this.apply(renameEntry(this.draft, index, { [field]: value }),
        field === 'key' ? `Key changed to ${value}${moved ? `; its ${moved} sound${moved === 1 ? '' : 's'} follow it` : ''}.` : `Renamed “${value}”.`);
    } catch (err) {
      this.say(`${/** @type {Error} */ (err).message}; “${was}” is unchanged.`);
      input.value = was;
    }
  }

  /** The pedal's effect type keys, which a chain's key should not take. */
  typeKeys() {
    return (this.store.types ?? []).map((t) => t.key);
  }

  /** What the pedal reported, if connected. @returns {PedalFacts | null} */
  pedalFacts() {
    const { store, session } = this;
    if (!store.limits && !store.types) return null;
    const effects = session.effects ?? [];
    return {
      panel: session.panel,
      limits: store.limits,
      types: store.types,
      chains: store.chainCosts && effects.length === store.chainCosts.length
        ? store.chainCosts.map((c, i) => ({ ...c, key: effects[i].key }))
        : null,
      described: this.catalogue.types,
    };
  }

  /** Reads descriptions of the types the chains use, then draws again. */
  describeTypes() {
    if (!this.conn.client || !this.conn.isConnected || !this.session.live) return;
    const keys = new Set();
    for (const e of this.draft.entries) {
      if (e.kind !== 'chain') continue;
      for (const x of JSON.stringify(e.json.tree).matchAll(/"effect":"([a-z0-9_]{1,15})"/g)) keys.add(x[1]);
    }
    const knownKeys = new Set((this.store.types ?? []).map((t) => t.key));
    // The palette names every type the pedal has.
    for (const k of knownKeys) keys.add(k);
    const wanted = [...keys].filter((k) => !this.catalogue.types.has(k) && !this.asked.has(k) && (!knownKeys.size || knownKeys.has(k)));
    if (!wanted.length) return;
    for (const k of wanted) this.asked.add(k);
    void this.catalogue.getAll(wanted).then(() => { if (this.history) this.render(); });
  }

  render() {
    const { els } = this;
    const h = /** @type {DraftHistory} */ (this.history);
    const d = h.current;
    els.source.textContent = this.sourceText();
    if (document.activeElement !== els.name) els.name.value = d.name;
    els.undo.disabled = !h.canUndo;
    els.redo.disabled = !h.canRedo;
    els.upload.disabled = !this.store.canUpload || !this.store.types;

    const missing = missingEffects(d, this.typeKeys());
    for (const row of this.addRows) row.render(missing);

    this.renderEntries(d);
    const pedal = this.pedalFacts();
    const { problems, warnings } = draftProblems(d, pedal);
    els.problems.replaceChildren(...(problems.length || warnings.length
      ? [...problems.map((p) => make('li', p.text, 'problem')), ...warnings.map((w) => make('li', w))]
      : [make('li', pedal ? 'No problems found. The pedal checks again when it stores and builds it.' : 'No problems found in the file itself. Connect to a pedal to check it against that pedal’s limits and effects.')]));
    const bytes = draftBytes(d).bytes;
    els.saveBin.disabled = !bytes;
    els.saveJson.disabled = !draftJson(d).json;
    this.renderEstimate(d, pedal, bytes);
    this.renderSounds(d);
    if (this.onChains && !this.chainEditor.isOpen) this.openFirstChain();
    else this.chainEditor.render();
    this.chainsPanel.render();
    this.describeTypes();
  }

  /** @param {Draft} d */
  renderEntries(d) {
    const { els } = this;
    // Keep the focus on the same control of the same entry when drawn again.
    const active = /** @type {HTMLElement | null} */ (document.activeElement);
    const li = active && els.entries.contains(active) ? active.closest('li') : null;
    const kept = li && active?.dataset.role ? { index: [...els.entries.children].indexOf(li), role: active.dataset.role } : null;
    const n = d.entries.length;
    const items = d.entries.map((e, i) => {
      const li = make('li', undefined, 'entry');
      const name = entryName(e, this.catalogue.types);
      const head = make('p');
      head.append(make('strong', name), ` (${entryKey(e)})`);
      li.append(head, make('p', entrySummary(e), 'hint'));
      // A chain shared with credits keeps them in view
      if (e.kind === 'chain' && typeof e.json.author === 'string') {
        li.append(make('p', `By ${e.json.author}${typeof e.json.licence === 'string' ? `, ${e.json.licence}` : ''}`, 'hint credit'));
      }
      if (e.kind !== 'effect') {
        const fields = make('div', undefined, 'entry-fields');
        for (const field of /** @type {const} */ (['name', 'key'])) {
          const label = make('label', field === 'name' ? 'Name ' : 'Key ');
          const input = /** @type {HTMLInputElement} */ (make('input'));
          input.type = 'text';
          input.value = field === 'name' ? entryName(e) : entryKey(e);
          input.maxLength = field === 'name' ? MAX_NAME_LENGTH : MAX_KEY_LENGTH;
          input.dataset.role = field;
          input.spellcheck = false;
          input.setAttribute('aria-label', `${field === 'name' ? 'Name' : 'Key'} of ${name}`);
          // Applied once focus has moved on (Tab), so it stays where it went.
          input.addEventListener('change', () => setTimeout(() => this.changeEntry(i, field, input), 0));
          label.append(input);
          fields.append(label);
        }
        li.append(fields);
      }
      const actions = make('div', undefined, 'slot-actions');
      const up = button('Move up', () => this.move(i, i - 1), `Move ${name} up`);
      up.dataset.role = 'up';
      up.disabled = i === 0;
      const down = button('Move down', () => this.move(i, i + 1), `Move ${name} down`);
      down.dataset.role = 'down';
      down.disabled = i === n - 1;
      actions.append(up, down);
      if (e.kind === 'chain') {
        const edit = button('Edit chain', () => this.editChain(i), `Edit chain ${name}`);
        edit.dataset.role = 'edit';
        const save = button('Save as JSON', () => this.saveChain(i), `Save chain ${name} as JSON`);
        save.dataset.role = 'save-chain';
        actions.append(edit, save);
      }
      if (e.kind !== 'effect') {
        const dup = button('Duplicate', () => this.duplicate(i), `Duplicate ${name}`);
        dup.dataset.role = 'duplicate';
        actions.append(dup);
      }
      const del = button('Delete', () => this.remove(i), `Delete ${name}`);
      del.dataset.role = 'delete';
      actions.append(del);
      li.append(actions);
      return li;
    });
    els.entries.replaceChildren(...(items.length ? items : [make('li', 'No chains yet. Add one with the buttons above, or start a new one on the Chains tab.', 'hint')]));
    const f = this.focusAfter ?? kept;
    this.focusAfter = null;
    if (f) {
      const target = /** @type {HTMLElement | null} */ (els.entries.children[f.index]?.querySelector(`[data-role="${f.role}"]:not(:disabled)`)
        ?? els.entries.children[f.index]?.querySelector('button:not(:disabled)'));
      target?.focus();
    }
  }

  /** @param {Draft} d @param {PedalFacts | null} pedal @param {Uint8Array | null} bytes */
  renderEstimate(d, pedal, bytes) {
    const { els } = this;
    const size = bytes ? `The record is ${bytesText(bytes.length)}${pedal?.limits ? ` of the ${bytesText(pedal.limits.maxConfigurationBytes)} the pedal stores` : ''}.` : '';
    if (!pedal) {
      els.heap.textContent = `${size} Connect to a pedal for an estimate of what it needs.`.trim();
      els.chains.replaceChildren();
      els.types.replaceChildren();
      return;
    }
    const cap = capacity(d, pedal);
    const heap = cap.heapNeeded === null ? 'Heap: not known for every chain.'
      : `Heap: about ${bytesText(cap.heapNeeded)} for every chain at once${cap.heapAvailable === null ? '' : `; the app estimates about ${bytesText(Math.max(0, cap.heapAvailable))} is available (the heap free now, plus what the running chains take, less the pedal’s reserve)`}.`;
    els.heap.textContent = `${size} ${heap}`.trim();
    const over = cap.heapNeeded !== null && cap.heapAvailable !== null && cap.heapNeeded > cap.heapAvailable;
    els.heap.classList.toggle('problem', over);
    els.chains.replaceChildren(...cap.chains.map((c) => {
      const cpu = c.cpu === 0xffff ? 'not measured' : `${perMille(c.cpu)}${c.measured ? ' (measured)' : ' (estimate)'}`;
      const note = { ok: '', warn: 'Over the pedal’s warning level', refuse: 'The pedal leaves it out at this level, and then does not use the configuration', unmeasured: '' }[c.level];
      return row([c.name, cpu, c.heap === null ? '—' : bytesText(c.heap), note], c.level === 'warn' || c.level === 'refuse');
    }));
    els.types.replaceChildren(...cap.types.map((t) => row([t.key, String(t.uses), t.limit === 255 ? 'No pool (heap only)' : String(t.limit), t.over ? 'More than its pool holds' : ''], t.over)));
  }

  /** @param {Draft} d */
  renderSounds(d) {
    const keys = new Set(d.entries.map(entryKey));
    const rows = d.sounds.map((s, i) => row([String(i + 1), s.name || '(the chain’s name)', s.chain, String(s.values.length), keys.has(s.chain) ? '' : 'Its chain is not in this configuration'], !keys.has(s.chain)));
    this.els.sounds.replaceChildren(...rows);
  }

  saveJson() {
    const { json, problems } = draftJson(this.draft);
    if (!json) { this.say(`Not saved: ${problems.map((p) => p.text).join(' ')}`); return; }
    const name = configurationFileName(this.draft.name).replace(/\.bin$/, '.json');
    saveBlob(new Blob([`${JSON.stringify(json, null, 2)}\n`], { type: 'application/json' }), name);
    this.history?.markSaved();
    this.say(`Saved as ${name}.`);
    this.render();
  }

  saveBin() {
    const { bytes, problems } = draftBytes(this.draft);
    if (!bytes) { this.say(`Not saved: ${problems.map((p) => p.text).join(' ')}`); return; }
    const name = configurationFileName(this.draft.name);
    saveBlob(new Blob([/** @type {BlobPart} */ (bytes)], { type: 'application/octet-stream' }), name);
    this.history?.markSaved();
    this.say(`Saved as ${name} (${bytesText(bytes.length)}).`);
    this.render();
  }

  async upload() {
    const d = this.draft;
    const { problems } = draftProblems(d, this.pedalFacts());
    const { bytes } = draftBytes(d);
    const check = bytes ? checkConfigurationFile(bytes, { limits: this.store.limits, types: this.store.types }) : null;
    if (!bytes || !check?.configuration || problems.length) {
      await askConfirm({
        title: 'This configuration cannot be sent',
        lines: ['Put these right first:'],
        list: problems.map((p) => p.text),
        confirmLabel: 'Close',
        noConfirm: true,
      });
      return;
    }
    // Read just before asking, so the pedal refuses the upload if its sounds
    // change while the question is open (protocol version 16).
    const listVersion = await this.store.listVersion();
    if (listVersion === null) return;
    const lines = uploadConfirmLines(check.configuration, 'the editor', this.session.effects?.length ?? null, this.session.state?.soundCount ?? null);
    const changed = check.configuration.sounds.length ? soundsChangedText(this.soundsReadAt, listVersion) : null;
    if (this.pedalChains.changed) lines.push(OUTDATED_TEXT);
    if (changed) lines.push(changed);
    if (d.removedSounds) {
      lines.push(`Your edits removed ${d.removedSounds} sound${d.removedSounds === 1 ? '' : 's'}, with the chains you deleted.`);
    }
    if (d.removedValues) {
      lines.push(`Your edits dropped ${d.removedValues} value${d.removedValues === 1 ? '' : 's'} from sounds, on nodes or controls that went. Other values moved with their nodes.`);
    }
    const fit = soundFitWarnings(d);
    if (check.warnings.length || fit.length) lines.push('To be aware of:');
    const answer = await askConfirm({
      title: `Replace the pedal’s configuration with “${d.name}”?`,
      lines,
      list: [...fit, ...check.warnings],
      confirmLabel: 'Replace and restart',
    });
    if (!answer) return;
    const before = this.store.running;
    if (await this.store.upload(bytes, d.name, listVersion)) {
      this.history?.markSaved();
      this.pedalChains.sent(before);
      this.renderOpeners();
      this.say('Sent. The pedal is restarting to build it; the Configuration section reports what it built.');
      this.render();
    }
  }
}
