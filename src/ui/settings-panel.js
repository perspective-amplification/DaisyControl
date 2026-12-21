// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { NEXT_FREE_ROW, NONE_U8 } from '../link/protocol.js';
import { SETTING_UNITS } from '../model/settings.js';
import { paramRow } from './param-row.js';

/** @typedef {import('../model/settings.js').SettingsStore} SettingsStore */
/** @typedef {import('../model/settings.js').Setting} Setting */

/**
 * @typedef {object} SettingsPanelElements
 * @property {HTMLElement} section
 * @property {HTMLElement} note
 * @property {HTMLElement} message
 * @property {HTMLElement} list
 */

/**
 * Where a setting is: its short name on the pedal, if different, and its row
 * in the settings menu. A knob is in the short name already ("K1 Met Vol").
 * @param {Setting} s
 * @returns {string}
 */
export function settingMeta(s) {
  const out = [];
  if (s.displayName && s.displayName !== s.name) out.push(`“${s.displayName}”`);
  if (s.displayRow === NONE_U8) out.push('Not in the settings menu');
  else if (s.displayRow !== NEXT_FREE_ROW) out.push(`Settings menu row ${s.displayRow + 1}`);
  return out.join(' · ');
}

/**
 * The Settings section: the pedal's settings as its records describe them.
 * Each change is sent when the user changes a control, without a
 * confirmation (AGENTS.md); Reset sets the default.
 */
export class SettingsPanel {
  /**
   * @param {SettingsPanelElements} els
   * @param {SettingsStore} store
   */
  constructor(els, store) {
    this.els = els;
    this.store = store;
    /** @type {Map<string, { setting: Setting, row: HTMLElement, marker: HTMLElement, update: () => void, setEnabled: (on: boolean) => void }>} */
    this.rows = new Map();

    store.on('change', ({ what }) => {
      if (what === 'list') this.build();
      this.updateEnabled();
    });
    store.on('values', (keys) => {
      for (const k of keys) this.rows.get(k)?.update();
    });
    store.on('message', (text) => {
      els.message.textContent = text ?? '';
      els.message.hidden = !text;
    });
    this.build();
  }

  build() {
    const { els, store } = this;
    this.rows.clear();
    const settings = store.settings;
    els.section.hidden = !settings;
    if (!settings) {
      els.list.replaceChildren();
      els.message.hidden = true;
      return;
    }
    els.list.replaceChildren(...settings.map((s) => {
      const r = paramRow(s, {
        id: `setting-${s.id}`,
        set: (value) => store.set(s.id, value),
        isPending: (key) => store.isPending(key),
        unit: SETTING_UNITS[s.id],
      });
      const meta = settingMeta(s);
      if (meta) {
        const m = document.createElement('span');
        m.className = 'param-meta';
        m.textContent = meta;
        r.head.append(m);
      }
      // What is selected in the pedal's settings menu, as it moves
      const marker = document.createElement('span');
      marker.className = 'param-meta';
      marker.hidden = true;
      r.head.append(marker);
      this.rows.set(s.key, { ...r, setting: s, marker });
      return r.row;
    }));
    this.updateEnabled();
  }

  updateEnabled() {
    const { els, store } = this;
    const note = store.settings ? store.note : null;
    els.note.textContent = note ?? '';
    els.note.hidden = !note;
    const on = store.canEdit;
    const selection = store.menuSelection;
    for (const r of this.rows.values()) {
      r.setEnabled(on);
      const selected = selection !== null && r.setting.displayRow === selection.row;
      r.row.classList.toggle('selected', selected);
      r.marker.hidden = !selected;
      r.marker.textContent = selected ? (selection.editing ? 'Being changed on the pedal' : 'Selected on the pedal') : '';
    }
  }
}
