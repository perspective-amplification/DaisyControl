// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { PedalError, TimeoutError } from '../link/client.js';
import { getSettings } from '../link/paging.js';
import { ErrorCode, Mode, MsgType, NONE_U8, ParamKind } from '../link/protocol.js';

/** @typedef {import('../link/messages.js').Message} Message */
/** @typedef {import('../link/messages.js').ParamRecord} ParamRecord */
/** @typedef {import('./connection.js').Connection} Connection */
/** @typedef {import('./session.js').PedalSession} PedalSession */

/**
 * A setting as the page shows it: the pedal's parameter record, with a key
 * and whether the app can set it.
 * @typedef {ParamRecord & { key: string, editable: boolean }} Setting
 */

/** Expression pedal heel and toe, which must stay at least MIN_HEEL_TOE apart. */
export const SettingId = Object.freeze({ HEEL: 9, TOE: 10 });
export const MIN_HEEL_TOE = 0.2;

/**
 * Units of the settings the protocol document gives them for. The pedal's
 * records carry no units, so other settings are shown without one.
 * @type {Readonly<Record<number, string>>}
 */
export const SETTING_UNITS = Object.freeze({ 0: 'Hz', 4: 'Hz', 5: 'dB', 6: 'dB' });

/** @param {number} v */
const tidy = (v) => String(Number(v.toPrecision(6)));

/**
 * Settings from records, in the pedal's settings menu order (display row),
 * hidden ones last.
 * @param {ParamRecord[]} records
 * @returns {Setting[]}
 */
export function toSettings(records) {
  return records
    .map((r, i) => ({ r, i }))
    .sort((a, b) => a.r.displayRow - b.r.displayRow || a.i - b.i)
    .map(({ r }) => ({ ...r, key: `setting:${r.id}`, editable: r.kind <= ParamKind.INTEGER && Number.isFinite(r.value) }));
}

/** The value a setting would take: clamped, and rounded for an enum or integer. @param {Setting} s @param {number} v */
function applied(s, v) {
  const c = Math.min(s.max, Math.max(s.min, v));
  return s.kind === ParamKind.ENUM || s.kind === ParamKind.INTEGER ? Math.round(c) : c;
}

/**
 * Why setting the heel or toe to a value would be refused, or null.
 * @param {Setting[]} settings
 * @param {number} id
 * @param {number} value
 */
export function heelToeProblem(settings, id, value) {
  if (id !== SettingId.HEEL && id !== SettingId.TOE) return null;
  const heel = settings.find((s) => s.id === SettingId.HEEL);
  const toe = settings.find((s) => s.id === SettingId.TOE);
  if (!heel || !toe) return null;
  const h = id === SettingId.HEEL ? applied(heel, value) : heel.value;
  const t = id === SettingId.TOE ? applied(toe, value) : toe.value;
  if (Math.abs(t - h) >= MIN_HEEL_TOE - 1e-6) return null;
  const other = id === SettingId.HEEL ? `the toe is ${tidy(t)}` : `the heel is ${tidy(h)}`;
  return `The expression pedal’s heel and toe must be at least ${MIN_HEEL_TOE} apart, and ${other}.`;
}

/**
 * Plain-language reason a SET_SETTING failed.
 * @param {unknown} err
 * @param {number} id
 */
export function explainSettingError(err, id) {
  if (err instanceof PedalError) {
    if (err.code === ErrorCode.BAD_STATE) {
      return 'The pedal cannot change this setting now: its tuner is open, its expression pedal is being swept, or it is about to restart.';
    }
    if (err.code === ErrorCode.BAD_PAYLOAD) {
      if (id === SettingId.HEEL || id === SettingId.TOE) {
        return `The pedal refused: the expression pedal’s heel and toe must be at least ${MIN_HEEL_TOE} apart.`;
      }
      return 'The pedal did not accept that value.';
    }
    return `The pedal refused to change the setting (${err.codeName}).`;
  }
  if (err instanceof TimeoutError) return 'The pedal did not answer when asked to change the setting.';
  return `Could not change the setting: ${/** @type {Error} */ (err)?.message ?? err}`;
}

/**
 * The pedal's settings (protocol version 11), kept up to date while
 * connected; no DOM code.
 *
 * - Read on each connection, once the session has read the effect list.
 * - Followed through SETTINGS notifications, sent as the settings change in
 *   the pedal's settings menu (version 19), reading further pages when there
 *   are more. They can come faster than the pages are read: only the latest
 *   waits.
 * - The menu can be open while the app changes settings; `menuSelection` is
 *   what is selected in it.
 * - Each change is a SET_SETTING sent only from a user's change to a setting
 *   control (AGENTS.md). Rapid changes are merged as parameter edits are; the
 *   pedal's reply is what is shown. A heel and toe that would be less than
 *   0.2 apart are refused here, before sending.
 *
 * Events: `change` ({ what: 'list' | 'enabled' }), `values` (string[] of
 * changed setting keys), `message` (string | null).
 */
export class SettingsStore {
  /**
   * @param {Connection} conn
   * @param {PedalSession} session
   * @param {{ editIntervalMs?: number }} [options]
   */
  constructor(conn, session, options = {}) {
    this.conn = conn;
    this.session = session;
    this.editIntervalMs = options.editIntervalMs ?? 40;
    /** @type {Setting[] | null} */
    this.settings = null;
    this.token = 0;
    /** @type {Map<number, { wanted: number | undefined, inFlight: boolean, lastSent: number, timer: ReturnType<typeof setTimeout> | null }>} */
    this.edits = new Map();
    /** @type {Map<string, Set<(arg: any) => void>>} */
    this.listeners = new Map();
    /** Whether a notification is being followed, and the latest to come since. */
    this.following = false;
    /** @type {Message | null} */
    this.nextNote = null;

    session.on('change', ({ what }) => {
      if (what === 'effects') {
        if (session.effects) void this.load();
        else this.clear();
      } else if (what === 'state' || what === 'live') {
        if (!session.live) this.cancelEdits();
        // Disconnected (not just lost): nothing to show.
        if (!session.live && !session.effects && !session.state) this.clear();
        else this.emit('change', { what: 'enabled' });
      }
    });
    conn.on('notification', (m) => {
      if (m.type === MsgType.SETTINGS && this.settings && session.live) void this.notified(m);
    });
  }

  /** @param {string} event @param {(arg: any) => void} fn */
  on(event, fn) {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  /** @param {string} event @param {any} arg */
  emit(event, arg) {
    for (const fn of this.listeners.get(event) ?? []) {
      try {
        fn(arg);
      } catch (err) {
        console.error(`DaisyControl: ${event} listener failed`, err);
      }
    }
  }

  /** @param {string | null} text */
  message(text) {
    this.emit('message', text);
  }

  /** Whether settings can be changed now: connected, and playing or in the settings menu (not in the tuner). */
  get canEdit() {
    const s = this.session;
    return s.live && !!s.features?.supported && !!this.settings
      && (s.state?.mode === Mode.PLAYING || s.state?.mode === Mode.SETTINGS);
  }

  /**
   * The row selected in the pedal's settings menu, and whether it is being
   * edited there (E2, or a sweep of the expression pedal); null when the menu
   * is not open. Settings that share the row are selected together.
   * @returns {{ row: number, editing: boolean } | null}
   */
  get menuSelection() {
    const s = this.session;
    const state = s.live ? s.state : null;
    if (!state || state.mode !== Mode.SETTINGS || state.selectedRow === undefined || state.selectedRow === null || state.selectedRow === NONE_U8) return null;
    return { row: state.selectedRow, editing: !!state.editing };
  }

  /** Why settings cannot be changed now, or what to know when they are; or null. */
  get note() {
    const s = this.session;
    if (!s.live) return 'Not connected: showing the settings as they were.';
    if (s.state?.mode === Mode.SETTINGS) return 'The pedal’s settings menu is open. Changes show both here and on the pedal, which stores them when the menu is closed.';
    if (s.state?.mode === Mode.TUNER) return 'The pedal is in tuner mode. Settings can be changed here again when it leaves the tuner.';
    return null;
  }

  clear() {
    this.token++;
    this.nextNote = null;
    this.cancelEdits();
    this.settings = null;
    this.emit('change', { what: 'list' });
  }

  /** Reads every setting. */
  async load() {
    const client = this.conn.client;
    if (!client || !this.session.features?.supported) return;
    const token = ++this.token;
    try {
      const records = await getSettings(client);
      if (token !== this.token) return;
      this.settings = toSettings(records);
      this.emit('change', { what: 'list' });
    } catch (err) {
      if (token !== this.token) return;
      this.message(`Could not read the pedal’s settings: ${/** @type {Error} */ (err).message}`);
    }
  }

  /**
   * Follows a notification, or the latest one that came meanwhile.
   * @param {Message} note
   */
  async notified(note) {
    this.nextNote = note;
    if (this.following) return;
    this.following = true;
    try {
      while (this.nextNote) {
        const m = this.nextNote;
        this.nextNote = null;
        await this.follow(m);
      }
    } finally {
      this.following = false;
    }
  }

  /**
   * Applies a SETTINGS from start 0 (a notification or a reply), reading the
   * rest if there are more pages.
   * @param {Message} first
   */
  async follow(first) {
    const client = this.conn.client;
    if (!client) return;
    const token = this.token;
    try {
      const records = first.count < first.total ? await getSettings(client, first) : first.records;
      if (token !== this.token) return;
      this.apply(records);
    } catch (err) {
      if (token !== this.token) return;
      this.message(`Could not read the pedal’s settings: ${/** @type {Error} */ (err).message}`);
    }
  }

  /**
   * Takes new records: values update in place, unless the list itself changed.
   * @param {ParamRecord[]} records
   */
  apply(records) {
    const next = toSettings(records);
    const old = this.settings;
    const same = old && old.length === next.length && old.every((s, i) => s.id === next[i].id && s.kind === next[i].kind);
    if (!old || !same) {
      this.settings = next;
      this.emit('change', { what: 'list' });
      return;
    }
    const changed = [];
    for (const n of next) {
      const s = /** @type {Setting} */ (old.find((x) => x.id === n.id));
      if (!Object.is(s.value, n.value)) {
        s.value = n.value;
        changed.push(s.key);
      }
    }
    if (changed.length) this.emit('values', changed);
  }

  /** @param {number} id */
  get(id) {
    return this.settings?.find((s) => s.id === id) ?? null;
  }

  /**
   * Asks the pedal to change a setting. Rapid calls are merged: only the
   * latest value is sent once the previous one is answered.
   * @param {number} id
   * @param {number} value
   */
  set(id, value) {
    const s = this.get(id);
    if (!this.canEdit || !s?.editable || !Number.isFinite(value)) return;
    const problem = heelToeProblem(/** @type {Setting[]} */ (this.settings), id, value);
    if (problem) {
      this.message(problem);
      this.emit('values', [s.key]); // show the pedal's value again
      return;
    }
    this.message(null);
    let e = this.edits.get(id);
    if (!e) this.edits.set(id, (e = { wanted: undefined, inFlight: false, lastSent: 0, timer: null }));
    e.wanted = value;
    this.pump(id);
  }

  /** Whether a change of this setting is waiting for the pedal. @param {string} key */
  isPending(key) {
    const id = Number(key.slice('setting:'.length));
    const e = this.edits.get(id);
    return !!e && (e.inFlight || e.wanted !== undefined);
  }

  /** @param {number} id */
  pump(id) {
    const e = this.edits.get(id);
    const client = this.conn.client;
    if (!e || e.inFlight || e.wanted === undefined || !client) return;
    const wait = e.lastSent + this.editIntervalMs - Date.now();
    if (wait > 0) {
      if (!e.timer) e.timer = setTimeout(() => { e.timer = null; this.pump(id); }, wait);
      return;
    }
    const value = e.wanted;
    e.wanted = undefined;
    e.inFlight = true;
    e.lastSent = Date.now();
    const token = this.token;
    const key = `setting:${id}`;
    client.setSetting(id, value)
      .then((reply) => (token === this.token ? this.follow(reply) : undefined))
      .catch((err) => {
        if (token !== this.token) return;
        this.message(explainSettingError(err, id));
      })
      .finally(() => {
        e.inFlight = false;
        if (token === this.token) this.emit('values', [key]);
        if (this.edits.get(id) !== e) return;
        if (e.wanted !== undefined) this.pump(id);
        else this.edits.delete(id);
      });
  }

  cancelEdits() {
    for (const e of this.edits.values()) if (e.timer) clearTimeout(e.timer);
    this.edits.clear();
  }
}
