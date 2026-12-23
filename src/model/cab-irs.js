// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { PedalError, TimeoutError } from '../link/client.js';
import { putCabIr } from '../link/paging.js';
import { ErrorCode, Mode, Platform } from '../link/protocol.js';
import { encodeCabIr } from '../link/records.js';

/** @typedef {import('./connection.js').Connection} Connection */
/** @typedef {import('./session.js').PedalSession} PedalSession */
/** @typedef {import('./settings.js').SettingsStore} SettingsStore */
/** @typedef {import('../link/records.js').CabIr} CabIr */
/** @typedef {{ samples: number, name: string }} CabSlot `samples` is 0 for an empty slot */

/** The Cab setting: 0 the filters, else an impulse response's slot, from 1. */
export const CAB_SETTING = 11;

/**
 * Plain-language reason a cab impulse response request failed.
 * @param {unknown} err
 * @param {string} action For example 'store the impulse response'
 */
export function explainCabError(err, action) {
  if (err instanceof PedalError) {
    if (err.code === ErrorCode.BAD_STATE) {
      return `The pedal cannot ${action} now: its tuner, settings or sound menu is open, or it is about to restart.`;
    }
    if (err.code === ErrorCode.STORAGE_FAILED) return `The pedal could not write to its memory, so it did not ${action}. The slot keeps what it had.`;
    if (err.code === ErrorCode.BAD_PAYLOAD) return `The pedal did not accept it, so it did not ${action}.`;
    return `The pedal refused to ${action} (${err.codeName}).`;
  }
  if (err instanceof TimeoutError) return `The pedal did not answer when asked to ${action}.`;
  return `Could not ${action}: ${/** @type {Error} */ (err)?.message ?? err}`;
}

/**
 * The cabinet impulse responses kept on the pedal (protocol version 23); no
 * DOM code.
 *
 * - Read on each connection, once the session has read the effect list, and
 *   again after each change. Only an app changes them.
 * - Which one plays is the pedal's Cab setting, which SettingsStore follows
 *   and sets. The stereo build keeps them but has no such setting, and the
 *   page does not offer them for it (`available`).
 * - store() and remove() change the pedal: the page calls them only after the
 *   user confirms.
 *
 * Events: `change`, `message` ({ text, kind: 'problem' | 'notice' } | null).
 */
export class CabIrStore {
  /**
   * @param {Connection} conn
   * @param {PedalSession} session
   * @param {SettingsStore} settings
   */
  constructor(conn, session, settings) {
    this.conn = conn;
    this.session = session;
    this.settings = settings;
    /** @type {CabSlot[] | null} */
    this.slots = null;
    this.maxSamples = 0;
    this.busy = false;
    this.token = 0;
    /** @type {Map<string, Set<(arg: any) => void>>} */
    this.listeners = new Map();

    session.on('change', ({ what }) => {
      if (what === 'effects') {
        if (session.effects) void this.load();
        else this.clear();
      } else if (what === 'state' || what === 'live') {
        if (!session.live && !session.effects && !session.state) this.clear();
        else this.emit('change', null);
      }
    });
    // The session does not report a loss that follows a silence
    conn.on('state', () => this.emit('change', null));
    settings.on('change', () => this.emit('change', null));
    settings.on('values', (/** @type {string[]} */ keys) => {
      if (keys.includes(`setting:${CAB_SETTING}`)) this.emit('change', null);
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

  /** @param {string | null} text @param {'problem' | 'notice'} [kind] */
  message(text, kind = 'problem') {
    this.emit('message', text === null ? null : { text, kind });
  }

  /** Whether the pedal has a cab to play them through: the amp build. */
  get hasCab() {
    return this.conn.info?.platform === Platform.AMP;
  }

  /**
   * Whether to offer them: an amp-build pedal is connected and its slots are
   * read. A pedal that is slow to answer still counts, as it can be while it
   * writes one to its memory.
   */
  get available() {
    return this.conn.isConnected && this.hasCab && this.slots !== null;
  }

  /** What the Cab setting chooses: 0 the filters, else a slot from 1; null without the setting. */
  get chosen() {
    return this.settings.get(CAB_SETTING)?.value ?? null;
  }

  /** Whether a slot can be stored or emptied now. */
  get canChange() {
    return this.session.canAct && !this.session.state?.soundMenu && !this.busy && this.slots !== null;
  }

  /** Why slots cannot be changed now, or null. */
  get note() {
    const s = this.session;
    if (!s.live) return 'Not connected: showing the impulse responses as they were.';
    if (s.state?.mode === Mode.TUNER) return 'The pedal is in tuner mode. Impulse responses can be changed when it leaves the tuner.';
    if (s.state?.mode === Mode.SETTINGS) return 'The pedal’s settings menu is open. Impulse responses can be loaded and deleted when it is closed.';
    if (s.state?.soundMenu) return 'The pedal’s sound menu is open. Impulse responses can be changed when it is closed.';
    return null;
  }

  clear() {
    this.token++;
    this.slots = null;
    this.busy = false;
    this.message(null);
    this.emit('change', null);
  }

  async load() {
    const client = this.conn.client;
    if (!client || !this.session.features?.supported) return;
    const token = ++this.token;
    try {
      const reply = await client.getCabIrs();
      if (token !== this.token) return;
      this.slots = reply.slots;
      this.maxSamples = reply.maxSamples;
      this.emit('change', null);
    } catch (err) {
      if (token !== this.token) return;
      this.message(explainCabError(err, 'list its impulse responses'));
    }
  }

  /**
   * Stores an impulse response in a slot, replacing what is there. Changes the
   * pedal: call only after the user confirms.
   * @param {number} slot From 0
   * @param {CabIr} ir
   * @returns {Promise<boolean>}
   */
  store(slot, ir) {
    return this.change((client) => putCabIr(client, slot, encodeCabIr(ir)), 'store the impulse response',
      `Stored “${ir.name}” in slot ${slot + 1}.`);
  }

  /**
   * Empties a slot. Changes the pedal: call only after the user confirms.
   * @param {number} slot From 0
   * @returns {Promise<boolean>}
   */
  remove(slot) {
    const name = this.slots?.[slot]?.name ?? '';
    return this.change((client) => client.deleteCabIr(slot), 'delete the impulse response', `Deleted “${name}” from slot ${slot + 1}.`);
  }

  /**
   * Plays the cab through a slot, or the filters for null, by the pedal's Cab
   * setting: call only when the user presses the button.
   * @param {number | null} slot From 0
   */
  use(slot) {
    this.message(null);
    this.settings.set(CAB_SETTING, slot === null ? 0 : slot + 1);
  }

  /**
   * @param {(client: import('../link/client.js').PedalClient) => Promise<unknown>} send
   * @param {string} action @param {string} done
   */
  async change(send, action, done) {
    const client = this.conn.client;
    if (!client || !this.canChange) {
      this.message(this.note ?? `The pedal cannot ${action} now.`);
      return false;
    }
    this.busy = true;
    this.message(null);
    this.emit('change', null);
    const token = this.token;
    let ok = false;
    try {
      await send(client);
      ok = true;
      if (token === this.token) this.message(done, 'notice');
    } catch (err) {
      if (token === this.token) this.message(explainCabError(err, action));
    }
    if (token === this.token) {
      // Read again either way: after a timeout the pedal may have done it
      await this.load();
      this.busy = false;
      this.emit('change', null);
    }
    return ok;
  }
}
