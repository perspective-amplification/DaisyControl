// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { MAX_SOUNDS } from '../link/protocol.js';
import { soundUsesTempo } from '../link/records.js';
import { BackupError, backupFileName, makeBackup, parseBackup } from '../model/sound-backup.js';
import { draftOps, invalidReason, movedOrigins, nameProblem, shownName, soundsEqual } from '../model/sounds.js';
import { askConfirm } from './dialog.js';

/** @typedef {import('../model/sounds.js').SoundStore} SoundStore */
/** @typedef {import('../model/sounds.js').DraftItem} DraftItem */
/** @typedef {import('../model/session.js').PedalSession} PedalSession */
/** @typedef {import('../model/connection.js').Connection} Connection */

/**
 * @typedef {object} SoundsPanelElements
 * @property {HTMLElement} section
 * @property {HTMLElement} status
 * @property {HTMLElement} message
 * @property {HTMLElement} draft
 * @property {HTMLElement} draftText
 * @property {HTMLTableSectionElement} rows
 * @property {HTMLButtonElement} save
 * @property {HTMLButtonElement} add
 * @property {HTMLElement} full Says the list is full
 * @property {HTMLButtonElement} refresh
 * @property {HTMLButtonElement} backup
 * @property {HTMLButtonElement} restore
 * @property {HTMLInputElement} file
 * @property {HTMLButtonElement} write
 * @property {HTMLButtonElement} discard
 */

/**
 * Why Add sound and Duplicate are disabled, when the list is full.
 * @param {number} count Sounds in the list shown
 * @returns {string | null}
 */
export function fullListText(count) {
  return count >= MAX_SOUNDS
    ? `The list is full: the pedal holds ${MAX_SOUNDS} sounds. Delete a sound to add or duplicate one.`
    : null;
}

/**
 * What to say about one row of the list, as sentences.
 * @param {DraftItem} item
 * @param {{ sounds: import('../link/records.js').Sound[] | null, effects: import('../link/messages.js').EffectListEntry[],
 *   state: import('../link/messages.js').Message | null, live: boolean, problem: string | null, moved: Set<number> }} ctx
 * @returns {string[]}
 */
export function rowStatus(item, ctx) {
  const out = [];
  const st = ctx.state;
  if (ctx.live && st && item.origin !== null && item.origin === st.soundIndex) {
    out.push(st.edited ? 'Playing, edited and not saved.' : 'Playing.');
  }
  const invalid = invalidReason(item.sound, ctx.effects);
  if (invalid) out.push(`Invalid: ${invalid}`);
  if (item.origin === null) out.push('New, not yet on the pedal.');
  else if (ctx.sounds && (ctx.moved.has(item.origin) || !soundsEqual(item.sound, ctx.sounds[item.origin]))) {
    out.push('Changed, not yet on the pedal.');
  }
  if (ctx.problem) out.push(`The pedal would refuse it: ${ctx.problem}`);
  if (soundUsesTempo(item.sound)) out.push('Uses its own tempo.');
  return out;
}

/**
 * The Sounds section: the pedal's list or the app's draft of changes to it,
 * with playing, saving, editing, writing, backup and restore. Everything that
 * changes the pedal is confirmed first. Pedal-supplied text is only ever set
 * with textContent.
 */
export class SoundsPanel {
  /**
   * @param {SoundsPanelElements} els
   * @param {SoundStore} store
   * @param {PedalSession} session
   * @param {Connection} conn
   */
  constructor(els, store, session, conn) {
    this.els = els;
    this.store = store;
    this.session = session;
    this.conn = conn;
    /** Problems of the draft's sounds, by position. @type {(string | null)[]} */
    this.problems = [];
    this.checkToken = 0;
    /** Button to focus after the rows are rebuilt. @type {{ row: number, action: string } | null} */
    this.focusAfter = null;
    /** Write progress, while writing. @type {string | null} */
    this.progress = null;
    /** What the last action did, said before the status until the next one. @type {string | null} */
    this.notice = null;

    // A new action replaces what the last one said.
    for (const b of [els.refresh, els.save, els.add, els.write, els.discard]) {
      b.addEventListener('click', () => { this.notice = null; });
    }
    els.refresh.addEventListener('click', () => { void store.refresh(); });
    els.save.addEventListener('click', () => { void this.save(); });
    els.add.addEventListener('click', () => { void this.add(); });
    els.write.addEventListener('click', () => { void this.write(); });
    els.discard.addEventListener('click', () => store.discard());
    els.backup.addEventListener('click', () => this.backup());
    els.restore.addEventListener('click', () => els.file.click());
    els.file.addEventListener('change', () => { void this.restore(); });
    els.rows.addEventListener('click', (e) => {
      const button = /** @type {HTMLElement} */ (e.target).closest('button');
      if (!button?.dataset.action) return;
      void this.rowAction(button.dataset.action, Number(button.dataset.row));
    });

    store.on('change', ({ what }) => {
      if (what === 'draft' || what === 'list') void this.checkDraft();
      this.render();
    });
    store.on('message', (text) => this.showMessage(text));
    session.on('change', ({ what }) => {
      if (what === 'state' || what === 'live' || what === 'effects') this.render();
    });
    this.render();
  }

  /** @param {string | null} text */
  showMessage(text) {
    this.els.message.textContent = text ?? '';
    this.els.message.hidden = !text;
  }

  /** Checks the draft's sounds against the pedal, for the status column. */
  async checkDraft() {
    const token = ++this.checkToken;
    const draft = this.store.draft;
    if (!draft || !this.session.live) {
      this.problems = [];
      return;
    }
    try {
      const checked = await this.store.check(draft.map((d) => d.sound));
      if (token !== this.checkToken) return;
      this.problems = checked.sounds;
      this.render();
    } catch { /* reported when writing */ }
  }

  render() {
    const { els, store, session } = this;
    const list = store.sounds;
    els.section.hidden = !list;
    if (!list) {
      els.rows.replaceChildren();
      return;
    }
    const items = store.draftOrList();
    const live = session.live;
    const busy = !!store.busy;
    const canAct = store.canAct;
    const canEdit = live && !busy;
    const st = session.state;

    els.status.textContent = [this.notice, this.statusText(items.length)].filter(Boolean).join(' ');
    els.draft.hidden = !store.draft;
    els.draftText.textContent = store.draftFile
      ? `This list is read from ${store.draftFile} and is not yet on the pedal.`
      : 'These changes are not yet on the pedal.';
    els.save.disabled = !canAct || !st || st.invalidSound;
    els.add.disabled = !canEdit || items.length >= MAX_SOUNDS;
    // Says why Add sound and Duplicate are disabled.
    const full = fullListText(items.length);
    els.full.hidden = full === null;
    els.full.textContent = full ?? '';
    els.refresh.disabled = !live || busy;
    els.backup.disabled = !live || busy;
    els.restore.disabled = !canEdit;
    els.write.disabled = !canAct || !store.dirty;
    els.discard.disabled = busy;

    // Rebuilding the rows would drop the focus: keep it on the same button.
    const active = /** @type {HTMLElement | null} */ (document.activeElement);
    if (!this.focusAfter && active && els.rows.contains(active) && active.dataset.action) {
      this.focusAfter = { row: Number(active.dataset.row), action: active.dataset.action };
    }
    const moved = movedOrigins(items);
    const rows = items.map((item, i) => this.row(item, i, items.length, { canAct, canEdit }, moved));
    els.rows.replaceChildren(...rows);
    if (this.focusAfter) {
      const { row, action } = this.focusAfter;
      this.focusAfter = null;
      const target = /** @type {HTMLButtonElement | null} */ (els.rows.querySelector(`button[data-row="${row}"][data-action="${action}"]`));
      if (target && !target.disabled) target.focus();
      else /** @type {HTMLElement | null} */ (els.rows.querySelector(`tr[data-row="${row}"] button:not(:disabled)`))?.focus();
    }
  }

  /** @param {number} count */
  statusText(count) {
    const busy = this.store.busy;
    if (busy === 'reading') return 'Reading the pedal’s sounds…';
    if (busy === 'saving') return 'Saving the sound…';
    if (busy === 'writing') return this.progress ?? 'Writing the list to the pedal…';
    const where = this.store.draft ? 'in your changed list' : 'on the pedal';
    const menu = this.session.state?.soundMenu && this.session.live
      ? ' The pedal’s sound menu is open: sounds can be played, saved and written when it is closed.' : '';
    return `${count} of ${MAX_SOUNDS} sounds ${where}.${menu}`;
  }

  /**
   * @param {DraftItem} item
   * @param {number} i
   * @param {number} count
   * @param {{ canAct: boolean, canEdit: boolean }} can
   * @param {Set<number>} moved
   */
  row(item, i, count, can, moved) {
    const { store, session } = this;
    const effects = store.effects;
    const name = shownName(item.sound, effects);
    const tr = document.createElement('tr');
    tr.dataset.row = String(i);
    const st = session.state;
    if (session.live && st && item.origin !== null && item.origin === st.soundIndex) tr.className = 'playing';

    const cell = (/** @type {string} */ text, header = false) => {
      const c = document.createElement(header ? 'th' : 'td');
      if (header) c.setAttribute('scope', 'row');
      c.textContent = text;
      tr.append(c);
      return c;
    };
    cell(String(i + 1), true);
    const nameCell = cell(item.sound.name || '');
    if (!item.sound.name) {
      const em = document.createElement('span');
      em.className = 'hint';
      em.textContent = `(${name})`;
      nameCell.append(em);
    }
    cell(effects.find((e) => e.key === item.sound.chain)?.name || item.sound.chain);
    const status = rowStatus(item, {
      sounds: store.sounds, effects, state: st, live: session.live, problem: this.problems[i] ?? null, moved,
    });
    const statusCell = cell(status.join(' '));
    if (this.problems[i]) statusCell.classList.add('problem');

    const actions = document.createElement('td');
    actions.className = 'slot-actions';
    /** @param {string} action @param {string} text @param {string} label @param {boolean} enabled */
    const button = (action, text, label, enabled) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.setAttribute('aria-label', label);
      b.dataset.action = action;
      b.dataset.row = String(i);
      b.disabled = !enabled;
      actions.append(b);
    };
    const which = `sound ${i + 1}, ${name}`;
    button('play', 'Play', `Play ${which}`, can.canAct && item.origin !== null);
    button('rename', 'Rename…', `Rename ${which}`, can.canEdit);
    button('up', 'Up', `Move ${which} up`, can.canEdit && i > 0);
    button('down', 'Down', `Move ${which} down`, can.canEdit && i < count - 1);
    button('duplicate', 'Duplicate', `Duplicate ${which}`, can.canEdit && count < MAX_SOUNDS);
    button('delete', 'Delete', `Delete ${which} from the list`, can.canEdit && count > 1);
    tr.append(actions);
    return tr;
  }

  /** @param {string} action @param {number} i */
  async rowAction(action, i) {
    const { store } = this;
    const items = store.draftOrList();
    const item = items[i];
    if (!item) return;
    const name = shownName(item.sound, store.effects);
    this.notice = null;
    switch (action) {
      case 'play':
        if (item.origin !== null) await this.play(item.origin);
        this.focusAfter = { row: i, action };
        this.render();
        return;
      case 'rename': {
        const answer = await askConfirm({
          title: `Rename sound ${i + 1}`,
          lines: ['Leave the name empty to show the chain’s name. The new name goes to the pedal when you write the changes.'],
          input: { label: 'Name', value: item.sound.name, problem: nameProblem },
          confirmLabel: 'Rename',
        });
        if (answer) store.edit((d) => draftOps.rename(d, i, answer.value));
        this.focusAfter = { row: i, action };
        this.render();
        return;
      }
      case 'up':
      case 'down': {
        const delta = action === 'up' ? -1 : 1;
        this.focusAfter = { row: i + delta, action };
        store.edit((d) => draftOps.move(d, i, delta));
        return;
      }
      case 'duplicate':
        this.focusAfter = { row: i + 1, action: 'rename' };
        store.edit((d) => draftOps.duplicate(d, i));
        return;
      case 'delete':
        this.focusAfter = { row: Math.min(i, items.length - 2), action: 'delete' };
        // Said aloud, since the row has gone.
        this.notice = `Removed “${name}” from the list.`;
        this.showMessage(null);
        store.edit((d) => draftOps.remove(d, i));
        return;
      default:
    }
  }

  /** @param {number} index Position on the pedal */
  async play(index) {
    const st = this.session.state;
    if (st?.edited) {
      const answer = await askConfirm({
        title: 'Lose the unsaved edits?',
        lines: [`Sound ${st.soundIndex + 1} has edits that are not saved. Playing another sound loses them, as on the pedal.`],
        confirmLabel: `Play sound ${index + 1}`,
      });
      if (!answer) return;
    }
    await this.store.select(index);
  }

  async save() {
    const st = this.session.state;
    const sounds = this.store.sounds;
    if (!st || !sounds) return;
    const current = sounds[st.soundIndex];
    const name = current ? shownName(current, this.store.effects) : '';
    const lines = [`This stores the current values in sound ${st.soundIndex + 1}, “${name}”, replacing what it had saved.`];
    if (this.store.draft) lines.push('Your changes to the list are kept, but the pedal’s list will then differ from the one they were made from, and writing them will say so.');
    const answer = await askConfirm({ title: `Save sound ${st.soundIndex + 1}?`, lines, confirmLabel: 'Save on the pedal' });
    if (answer) await this.store.save();
  }

  async add() {
    const effects = this.store.effects;
    if (!effects.length) return;
    const answer = await askConfirm({
      title: 'Add a sound',
      lines: ['The new sound plays its chain at the default settings, and goes at the end of the list. It goes to the pedal when you write the changes; to set its values, play it on the pedal, change it and save it there.'],
      choice: { label: 'Chain', options: effects.map((e) => ({ value: e.key, label: e.name || e.key })) },
      confirmLabel: 'Add',
    });
    const entry = answer && effects.find((e) => e.key === answer.value);
    if (!entry) return;
    const count = this.store.draftOrList().length;
    this.focusAfter = { row: count, action: 'rename' };
    this.store.edit((d) => draftOps.add(d, entry));
  }

  async write() {
    const { store } = this;
    const plan = await store.prepareWrite();
    if (!plan) return;
    if (plan.problems.length) {
      await askConfirm({
        title: 'The pedal would refuse this list',
        lines: ['Change or delete these sounds before writing:'],
        list: plan.problems,
        confirmLabel: 'Close',
        noConfirm: true,
      });
      return;
    }
    const lines = [];
    if (plan.listChanged) {
      lines.push('The pedal’s list has changed since you started (a sound was saved or moved on the pedal, perhaps). Writing replaces it with yours, and that change is lost. Use Discard changes and Refresh to start again from the pedal’s list instead.');
    }
    lines.push('If the pedal’s list changes while this question is open, the pedal refuses the list and nothing is written.');
    lines.push('The pedal’s whole list is replaced. Audio passes through dry while it is written, and unsaved edits to the sound playing are lost.');
    lines.push(plan.changes.length ? 'Changes:' : 'The list is the same as the pedal’s.');
    const answer = await askConfirm({
      title: 'Write the sound list to the pedal?',
      lines,
      list: plan.changes,
      confirmLabel: 'Write to pedal',
    });
    if (!answer) return;
    await store.write((sent, total) => {
      this.progress = `Writing the list to the pedal: ${Math.round((sent / total) * 100)}%`;
      this.els.status.textContent = this.progress;
    });
    this.progress = null;
    this.render();
  }

  backup() {
    const { store, conn } = this;
    if (!store.sounds) return;
    const text = makeBackup(store.sounds, conn.info ?? null, (k) => store.effects.find((e) => e.key === k)?.name ?? null);
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = backupFileName();
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.notice = `Saved ${store.sounds.length} sounds from the pedal to ${a.download}.`;
    this.render();
  }

  async restore() {
    const { els, store } = this;
    const file = els.file.files?.[0];
    els.file.value = '';
    if (!file) return;
    let backup;
    try {
      backup = parseBackup(await file.text());
    } catch (err) {
      this.showMessage(err instanceof BackupError ? err.message : `Could not read ${file.name}: ${/** @type {Error} */ (err).message}`);
      return;
    }
    if (store.dirty) {
      const answer = await askConfirm({
        title: 'Replace your changes?',
        lines: [`Your changes to the list are not yet on the pedal. Reading ${file.name} replaces them.`],
        confirmLabel: 'Read the file',
      });
      if (!answer) return;
    }
    this.showMessage(null);
    this.notice = `Read ${backup.sounds.length} sounds from ${file.name}. Check them, then write them to the pedal.`;
    store.restore(backup.sounds, file.name);
  }
}
