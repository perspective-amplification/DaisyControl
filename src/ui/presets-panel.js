// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { MAX_PRESET_NAME_LENGTH, Mode, PRESET_SLOTS, PresetStatus } from '../link/protocol.js';
import { BackupError, backupFileName, makeBackup, parseBackup, planRestore } from '../model/backup.js';
import { presetNameProblem } from '../model/presets.js';
import { askConfirm } from './dialog.js';

/** @typedef {import('../model/presets.js').PresetStore} PresetStore */
/** @typedef {import('../model/presets.js').Slot} Slot */
/** @typedef {import('../model/session.js').PedalSession} PedalSession */
/** @typedef {import('../model/connection.js').Connection} Connection */
/** @typedef {import('../model/backup.js').RestoreRow} RestoreRow */
/** @typedef {import('../link/messages.js').PresetRecord} PresetRecord */

const DRY_NOTE = 'While a slot is being written, about 0.1 s, the pedal passes the signal through dry.';

/**
 * A preset as a short phrase: “Name” (Effect), or Empty.
 * @param {PresetRecord | null} record
 * @param {(key: string) => string | null} effectName
 * @param {number} [status]
 */
export function presetPhrase(record, effectName, status) {
  if (!record || status === PresetStatus.EMPTY) return 'Empty';
  const name = record.name ? `“${record.name}”` : '(no name)';
  const effect = effectName(record.effectKey) ?? `${record.effectKey}, not on this pedal`;
  const invalid = status === PresetStatus.INVALID ? ', invalid' : '';
  return `${name} (${effect}${invalid})`;
}

/**
 * A name the pedal can store, made from any text: printable ASCII only
 * (accents dropped from letters), cut to the longest name allowed.
 * @param {string} text
 */
export function suggestName(text) {
  return text.normalize('NFD').replace(/[^\x20-\x7e]/g, '').slice(0, MAX_PRESET_NAME_LENGTH).trim();
}

/**
 * What a restore will do to each chosen slot, for the confirmation.
 * @param {RestoreRow[]} rows Chosen rows
 * @param {(key: string) => string | null} effectName
 */
export function restoreSummary(rows, effectName) {
  return rows.map((r) => {
    const now = presetPhrase(r.current?.record ?? null, effectName, r.current?.status);
    const record = r.incoming?.record ?? null;
    if (!record) return `Slot ${r.slot + 1}: empty it (now ${now}).`;
    const next = presetPhrase(record, (k) => effectName(k) ?? r.incoming?.effectName ?? null);
    return now === 'Empty' ? `Slot ${r.slot + 1}: save ${next}.` : `Slot ${r.slot + 1}: replace ${now} with ${next}.`;
  });
}

/**
 * @typedef {object} PresetsPanelElements
 * @property {HTMLElement} section
 * @property {HTMLElement} note
 * @property {HTMLElement} message
 * @property {HTMLTableSectionElement} slots tbody
 * @property {HTMLButtonElement} refresh
 * @property {HTMLButtonElement} backup
 * @property {HTMLButtonElement} restore
 * @property {HTMLInputElement} file
 * @property {HTMLElement} restoreArea
 */

/**
 * The presets section: the 16 slots with load, save, rename and delete, and
 * backup to and restore from a file. Every write is confirmed first in a
 * dialog that says what will change.
 */
export class PresetsPanel {
  /**
   * @param {PresetsPanelElements} els
   * @param {PresetStore} store
   * @param {PedalSession} session
   * @param {Connection} conn
   */
  constructor(els, store, session, conn) {
    this.els = els;
    this.store = store;
    this.session = session;
    this.conn = conn;
    /** Whether the restore view is writing. */
    this.restoring = false;
    /** Slot table rows, made once. @type {{ tr: HTMLElement, th: HTMLElement, name: HTMLElement, effect: HTMLElement, status: HTMLElement, load: HTMLButtonElement, save: HTMLButtonElement, rename: HTMLButtonElement, del: HTMLButtonElement }[] | null} */
    this.rows = null;
    const name = (/** @type {string} */ k) => store.effectName(k);
    this.effectName = name;

    els.refresh.addEventListener('click', () => { void store.readAll(); });
    els.backup.addEventListener('click', () => { void this.backup(); });
    els.restore.addEventListener('click', () => els.file.click());
    els.file.addEventListener('change', () => {
      const file = els.file.files?.[0];
      els.file.value = '';
      if (file) void this.openRestore(file);
    });

    store.on('change', () => this.render());
    store.on('message', (text) => this.showMessage(text));
    session.on('change', () => this.render());
    conn.on('state', () => this.render());
    this.render();
  }

  /** @param {string | null} text */
  showMessage(text) {
    this.els.message.textContent = text ?? '';
    this.els.message.hidden = !text;
  }

  render() {
    const { els, store, session } = this;
    const info = this.conn.info;
    els.section.hidden = !info;
    if (!info) {
      els.restoreArea.replaceChildren();
      els.restoreArea.hidden = true;
      this.showMessage(null);
    }
    let note = '';
    if (info && !store.supported) {
      note = `Presets need protocol version 4; this firmware has version ${info.protocolVersion}.`;
    } else if (store.reading) {
      note = 'Reading the presets from the pedal…';
    } else if (info && !store.live) {
      note = 'Not connected: showing the presets as last read.';
    } else if (info) {
      note = 'Changes made on the pedal itself show here after Refresh.';
    }
    els.note.textContent = note;

    const all = !!store.slots && store.slots.every(Boolean);
    const quiet = store.live && store.supported && !store.busy && !store.reading && !this.restoring;
    els.refresh.disabled = !quiet;
    els.backup.disabled = !quiet || !all;
    els.restore.disabled = !quiet || !all;
    els.refresh.hidden = els.backup.hidden = els.restore.hidden = !store.supported;
    this.renderSlots();
  }

  /**
   * Fills the slot table. The rows and buttons are made once and updated in
   * place, so keyboard focus stays put when the pedal's state changes.
   */
  renderSlots() {
    const { store, session } = this;
    const tbody = this.els.slots;
    if (!store.slots) {
      tbody.replaceChildren();
      this.rows = null;
      return;
    }
    if (!this.rows) {
      this.rows = [];
      for (let i = 0; i < PRESET_SLOTS; i++) {
        const tr = document.createElement('tr');
        const th = document.createElement('th');
        th.scope = 'row';
        const name = document.createElement('td');
        const effect = document.createElement('td');
        const status = document.createElement('td');
        const actions = document.createElement('td');
        actions.className = 'slot-actions';
        const load = this.button('Load', `Load slot ${i + 1}`, () => session.loadPreset(i));
        const save = this.button('Save here…', `Save the current effect in slot ${i + 1}`, () => this.save(i));
        const rename = this.button('Rename…', `Rename slot ${i + 1}`, () => this.rename(i));
        const del = this.button('Delete…', `Delete slot ${i + 1}`, () => this.remove(i));
        actions.append(load, save, rename, del);
        tr.append(th, name, effect, status, actions);
        tbody.append(tr);
        this.rows.push({ tr, th, name, effect, status, load, save, rename, del });
      }
    }
    const canWrite = store.canWrite && !this.restoring;
    const playing = session.state?.mode === Mode.PRESET ? session.state.presetSlot : -1;
    for (let i = 0; i < PRESET_SLOTS; i++) {
      const s = store.slots[i];
      const r = this.rows[i];
      r.tr.classList.toggle('playing', i === playing);
      r.th.textContent = i === playing ? `${i + 1} (playing)` : String(i + 1);
      if (!s) {
        r.name.textContent = '…';
        r.effect.textContent = '';
        r.status.textContent = '';
      } else if (s.status === PresetStatus.EMPTY || !s.record) {
        r.name.textContent = '';
        r.effect.textContent = '';
        r.status.textContent = 'Empty';
      } else {
        r.name.textContent = s.record.name || '(no name)';
        r.effect.textContent = store.effectName(s.record.effectKey) ?? `${s.record.effectKey} (not on this pedal)`;
        r.status.textContent = s.status === PresetStatus.VALID ? 'Valid' : 'Invalid: this firmware cannot load it';
      }
      const filled = !!s && s.status !== PresetStatus.EMPTY;
      r.load.disabled = !session.canAct || !s;
      r.save.disabled = !canWrite || !s || !session.effect || session.loadingIndex !== null;
      r.rename.disabled = !canWrite || s?.status !== PresetStatus.VALID;
      r.del.disabled = !canWrite || !filled;
    }
  }

  /**
   * @param {string} text @param {string} label @param {() => unknown} action
   */
  button(text, label, action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', () => { void action(); });
    return b;
  }

  /** @param {number} slot */
  current(slot) {
    const s = this.store.slots?.[slot];
    return presetPhrase(s?.record ?? null, this.effectName, s?.status);
  }

  /** @param {number} slot */
  async save(slot) {
    const effect = this.session.effect;
    if (!effect) return;
    const s = this.store.slots?.[slot];
    const effectName = effect.root.name || effect.root.key;
    const old = s?.status === PresetStatus.EMPTY ? null : s?.record;
    const answer = await askConfirm({
      title: `Save in slot ${slot + 1}`,
      lines: [
        old ? `Slot ${slot + 1} holds ${this.current(slot)}. Saving replaces it with the current ${effectName} values.`
          : `Slot ${slot + 1} is empty. It will hold the current ${effectName} values.`,
        DRY_NOTE,
      ],
      confirmLabel: old ? `Replace slot ${slot + 1}` : `Save in slot ${slot + 1}`,
      input: {
        label: 'Preset name',
        value: suggestName(old?.name || effectName),
        problem: presetNameProblem,
      },
    });
    if (answer) await this.store.saveCurrent(slot, answer.value);
  }

  /** @param {number} slot */
  async rename(slot) {
    const s = this.store.slots?.[slot];
    if (!s?.record) return;
    const answer = await askConfirm({
      title: `Rename slot ${slot + 1}`,
      lines: [`Slot ${slot + 1} holds ${this.current(slot)}. Its values stay the same.`, DRY_NOTE],
      confirmLabel: 'Rename',
      input: { label: 'New name', value: s.record.name, problem: presetNameProblem },
    });
    if (answer) await this.store.rename(slot, answer.value);
  }

  /** @param {number} slot */
  async remove(slot) {
    const answer = await askConfirm({
      title: `Delete slot ${slot + 1}`,
      lines: [`Delete ${this.current(slot)} from slot ${slot + 1}? The slot will be empty. This cannot be undone unless you have a backup.`, DRY_NOTE],
      confirmLabel: `Delete slot ${slot + 1}`,
    });
    if (answer) await this.store.remove(slot);
  }

  /** Reads every slot again, then saves them to a file. */
  async backup() {
    const { store } = this;
    if (!(await store.readAll()) || !store.slots) return;
    let text;
    try {
      text = makeBackup(/** @type {Slot[]} */ (store.slots), this.conn.info, this.effectName);
    } catch (err) {
      this.showMessage(`Could not make the backup: ${/** @type {Error} */ (err).message}`);
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = backupFileName();
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.showMessage(null);
  }

  /** @param {File} file */
  async openRestore(file) {
    const { store, els } = this;
    this.showMessage(null);
    let backup;
    try {
      if (file.size > 1_000_000) throw new BackupError('This file is too large to be a preset backup.');
      backup = parseBackup(await file.text());
    } catch (err) {
      this.showMessage(err instanceof BackupError ? err.message : `Could not read the file: ${/** @type {Error} */ (err).message}`);
      return;
    }
    if (!(await store.readAll()) || !store.slots) return;
    let rows;
    try {
      rows = await planRestore(backup, store.slots, store.effectReader());
    } catch (err) {
      this.showMessage(`Could not check the backup against the pedal: ${/** @type {Error} */ (err).message}`);
      return;
    }
    this.renderRestore(file.name, backup, rows);
    els.restoreArea.hidden = false;
    els.restoreArea.querySelector('h3')?.focus();
  }

  /**
   * @param {string} fileName
   * @param {ReturnType<typeof parseBackup>} backup
   * @param {RestoreRow[]} rows
   */
  renderRestore(fileName, backup, rows) {
    const area = this.els.restoreArea;
    area.replaceChildren();
    const h = document.createElement('h3');
    h.tabIndex = -1;
    h.textContent = `Restore from ${fileName}`;
    area.append(h);
    const about = document.createElement('p');
    const pedal = backup.pedal;
    const parts = [];
    if (backup.created) parts.push(`Made ${backup.created.replace('T', ' ').replace(/\.\d+Z$|Z$/, ' UTC')}`);
    if (pedal && typeof pedal.firmwareName === 'string') {
      parts.push(`from ${pedal.firmwareName} ${typeof pedal.firmwareVersion === 'string' ? pedal.firmwareVersion : ''}`.trim());
    }
    about.textContent = `${parts.join(', ')}. Choose the slots to restore. Slots that are the same, or that this pedal cannot take, cannot be chosen.`.replace(/^\. /, '');
    area.append(about);

    const table = document.createElement('table');
    const head = document.createElement('thead');
    head.innerHTML = '<tr><th scope="col">Restore</th><th scope="col">Slot</th><th scope="col">On the pedal</th><th scope="col">In the file</th><th scope="col">Result</th></tr>';
    table.append(head);
    const body = document.createElement('tbody');
    /** @type {Map<number, { box: HTMLInputElement, result: HTMLElement }>} */
    const cells = new Map();
    for (const r of rows) {
      const tr = document.createElement('tr');
      const boxTd = document.createElement('td');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = r.selected;
      box.disabled = !r.selectable;
      box.setAttribute('aria-label', `Restore slot ${r.slot + 1}`);
      boxTd.append(box);
      const slotTd = document.createElement('th');
      slotTd.scope = 'row';
      slotTd.textContent = String(r.slot + 1);
      const nowTd = document.createElement('td');
      nowTd.textContent = presetPhrase(r.current?.record ?? null, this.effectName, r.current?.status);
      const fileTd = document.createElement('td');
      fileTd.textContent = r.incoming
        ? presetPhrase(r.incoming.record, (k) => this.effectName(k) ?? r.incoming?.effectName ?? null)
        : '—';
      const result = document.createElement('td');
      result.textContent = r.problem ?? (r.same ? 'Same as the pedal' : '');
      if (r.problem) result.className = 'cannot';
      tr.append(boxTd, slotTd, nowTd, fileTd, result);
      body.append(tr);
      cells.set(r.slot, { box, result });
    }
    table.append(body);
    area.append(table);

    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    const buttons = document.createElement('div');
    buttons.className = 'buttons';
    const go = document.createElement('button');
    go.type = 'button';
    go.textContent = 'Restore chosen slots…';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close';
    buttons.append(go, close);
    area.append(buttons, status);

    const chosen = () => rows.filter((r) => cells.get(r.slot)?.box.checked);
    const update = () => {
      const n = chosen().length;
      go.disabled = n === 0 || this.restoring || !this.store.canWrite;
      go.textContent = n ? `Restore ${n} slot${n === 1 ? '' : 's'}…` : 'Restore chosen slots…';
    };
    for (const { box } of cells.values()) box.addEventListener('change', update);
    update();

    close.addEventListener('click', () => {
      area.replaceChildren();
      area.hidden = true;
      this.els.restore.focus();
    });
    go.addEventListener('click', async () => {
      const picked = chosen();
      if (!picked.length) return;
      const answer = await askConfirm({
        title: `Restore ${picked.length} slot${picked.length === 1 ? '' : 's'}`,
        lines: ['These slots on the pedal will be changed:', DRY_NOTE],
        list: restoreSummary(picked, this.effectName),
        confirmLabel: 'Restore',
      });
      if (!answer) return;
      this.restoring = true;
      for (const { box } of cells.values()) box.disabled = true;
      close.disabled = true;
      update();
      this.render();
      const results = await this.store.restore(
        picked.map((r) => ({ slot: r.slot, record: r.incoming?.record ?? null })),
        (slot, r) => {
          const c = cells.get(slot);
          if (c) {
            c.result.textContent = r.text;
            c.result.className = r.outcome === 'written' ? 'done' : r.outcome === 'writing' ? '' : 'cannot';
          }
          status.textContent = r.outcome === 'writing' ? `Writing slot ${slot + 1}…` : '';
        },
      );
      this.restoring = false;
      close.disabled = false;
      const counts = { written: 0, other: 0 };
      for (const r of results.values()) {
        if (r.outcome === 'written') counts.written++;
        else counts.other++;
      }
      status.textContent = counts.other
        ? `Restored ${counts.written} of ${results.size} slots. See the result of each slot above.`
        : `Restored ${counts.written} slot${counts.written === 1 ? '' : 's'}.`;
      // Done: to restore again, open the file again, so the preview is fresh.
      go.hidden = true;
      this.render();
    });
  }
}
