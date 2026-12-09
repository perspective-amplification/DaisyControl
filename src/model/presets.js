// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { PedalError, TimeoutError, ConnectionClosedError } from '../link/client.js';
import { describeEffect } from '../link/paging.js';
import { ErrorCode, MAX_PRESET_ENTRIES, MAX_PRESET_NAME_LENGTH, ParamKind, PRESET_SLOTS, PresetStatus } from '../link/protocol.js';
import { TransportClosedError } from '../transport/transport.js';
import { buildEffect } from './effect.js';

/** @typedef {import('./connection.js').Connection} Connection */
/** @typedef {import('./session.js').PedalSession} PedalSession */
/** @typedef {import('./effect.js').Effect} Effect */
/** @typedef {import('../link/messages.js').PresetRecord} PresetRecord */

/**
 * One preset slot as the pedal reported it.
 * @typedef {object} Slot
 * @property {number} slot From 0
 * @property {number} status PresetStatus: empty, valid or invalid
 * @property {PresetRecord | null} record As stored; null when empty
 */

/** A 32-bit float as text, without float noise (0.95, not 0.949999988). @param {number} v */
const tidy = (v) => String(Number(v.toPrecision(6)));

/**
 * Why a preset name cannot be used, or null if it can. The protocol document
 * allows 0 to 23 printable ASCII characters.
 * @param {string} name
 * @returns {string | null}
 */
export function presetNameProblem(name) {
  if (name.length > MAX_PRESET_NAME_LENGTH) return `At most ${MAX_PRESET_NAME_LENGTH} characters (this is ${name.length}).`;
  const bad = [...name].find((c) => c < ' ' || c > '~');
  if (bad !== undefined) return `The pedal can only show plain letters, digits, spaces and punctuation, not “${bad}”.`;
  return null;
}

/** @param {number} status */
export function statusName(status) {
  if (status === PresetStatus.EMPTY) return 'Empty';
  if (status === PresetStatus.VALID) return 'Valid';
  if (status === PresetStatus.INVALID) return 'Invalid';
  return `Status ${status}`;
}

/**
 * Whether two records hold the same preset. Values are compared as 32-bit
 * floats, as the pedal stores them; entry order does not matter.
 * @param {PresetRecord | null} a
 * @param {PresetRecord | null} b
 */
export function recordsEqual(a, b) {
  if (!a || !b) return a === b;
  if (a.effectKey !== b.effectKey || a.schemaVersion !== b.schemaVersion || a.name !== b.name) return false;
  if (a.entries.length !== b.entries.length) return false;
  const key = (/** @type {{ node: number, id: number }} */ e) => `${e.node}:${e.id}`;
  const values = new Map(a.entries.map((e) => [key(e), Math.fround(e.value)]));
  return b.entries.every((e) => values.get(key(e)) === Math.fround(e.value));
}

/**
 * A preset record holding the effect's current values: its key and schema
 * version, the name, and every parameter of node 0 (the effect's own; the
 * pedal sets a compound's children from those).
 * @param {Effect} effect
 * @param {string} name
 * @returns {PresetRecord}
 */
export function recordFromEffect(effect, name) {
  const entries = effect.root.params.map((p) => ({ node: 0, id: p.id, value: p.value }));
  if (entries.length > MAX_PRESET_ENTRIES) {
    throw new Error(`This effect has ${entries.length} parameters; a preset can hold at most ${MAX_PRESET_ENTRIES}.`);
  }
  return { effectKey: effect.root.key, schemaVersion: effect.root.schemaVersion, name, entries };
}

/**
 * Why the pedal would refuse to store this record, judged from the effect's
 * description (protocol document, PUT_PRESET), or null if it would not.
 * @param {PresetRecord} rec
 * @param {Effect | null} effect The pedal's effect with that key, or null if it has none
 * @returns {string | null}
 */
export function recordProblem(rec, effect) {
  if (!effect) return `This pedal has no effect “${rec.effectKey}”.`;
  if (effect.root.schemaVersion !== rec.schemaVersion) {
    return `Saved for version ${rec.schemaVersion} of ${effect.root.name || rec.effectKey}; this pedal has version ${effect.root.schemaVersion}.`;
  }
  const seen = new Set();
  for (const e of rec.entries) {
    if (e.node !== 0) return `It has a value for node ${e.node}; only the effect's own parameters (node 0) can be stored.`;
    const p = effect.params.get(`0:${e.id}`);
    if (!p) return `It has a value for parameter ${e.id}, which ${effect.root.name || rec.effectKey} does not have.`;
    if (seen.has(e.id)) return `It has two values for ${p.name || `parameter ${e.id}`}.`;
    seen.add(e.id);
    if (!Number.isFinite(e.value)) return `${p.name || `Parameter ${e.id}`} is not a number.`;
    if (e.value < Math.fround(p.min) || e.value > Math.fround(p.max)) {
      return `${p.name || `Parameter ${e.id}`} is ${tidy(e.value)}, outside ${tidy(p.min)} to ${tidy(p.max)}.`;
    }
    if ((p.kind === ParamKind.ENUM || p.kind === ParamKind.INTEGER) && !Number.isInteger(e.value)) {
      return `${p.name || `Parameter ${e.id}`} must be a whole number.`;
    }
  }
  return null;
}

/**
 * Plain-language reason a preset request failed.
 * @param {unknown} err
 * @param {string} action For example 'save the preset'
 */
export function explainPresetError(err, action) {
  if (err instanceof PedalError) {
    if (err.code === ErrorCode.BAD_STATE) {
      return `The pedal cannot ${action} while its preset edit menu is open. Close the menu on the pedal and try again.`;
    }
    if (err.code === ErrorCode.STORAGE_FAILED) {
      return `The pedal could not write to its memory, so it did not ${action}. The slot keeps what it had before.`;
    }
    if (err.code === ErrorCode.BAD_PAYLOAD) return `The pedal did not accept the preset, so it did not ${action}.`;
    if (err.code === ErrorCode.UNKNOWN_TYPE || err.code === ErrorCode.NOT_SUPPORTED) {
      return `This firmware cannot ${action}.`;
    }
    return `The pedal refused to ${action} (${err.codeName}).`;
  }
  if (err instanceof TimeoutError) return `The pedal did not answer when asked to ${action}.`;
  if (err instanceof ConnectionClosedError || err instanceof TransportClosedError) {
    return `The connection closed, so the pedal may not have been asked to ${action}.`;
  }
  return `Could not ${action}: ${/** @type {Error} */ (err)?.message ?? err}`;
}

/** Whether an error means the pedal can no longer be reached. @param {unknown} err */
export function isLinkFailure(err) {
  return err instanceof TimeoutError || err instanceof ConnectionClosedError || err instanceof TransportClosedError;
}

/**
 * The pedal's preset slots, read on every connection (protocol version 4 and
 * later). Reading changes nothing on the pedal. Writes (PUT_PRESET,
 * DELETE_PRESET) are made only through the methods below, which the page calls
 * only after the user confirms; each write is followed by reading that slot
 * back, so the list shows what the pedal stored.
 *
 * The pedal does not announce changes made on the pedal itself, so the list
 * can be out of date until refreshed.
 *
 * Events: `change` (no argument), `message` (string | null).
 */
export class PresetStore {
  /**
   * @param {Connection} connection
   * @param {PedalSession} session For the effect list and the current effect
   */
  constructor(connection, session) {
    this.conn = connection;
    this.session = session;
    /** @type {(Slot | null)[] | null} Null when not read; a null slot has not been read */
    this.slots = null;
    this.reading = false;
    /** Whether a write or restore is under way. */
    this.busy = false;
    this.live = false;
    this.token = 0;
    /** @type {Map<string, Set<(arg: any) => void>>} */
    this.listeners = new Map();
    connection.on('state', ({ state }) => {
      if (state === 'connected') {
        this.live = true;
        void this.readAll();
      } else if (state === 'disconnected') {
        this.token++;
        this.live = false;
        this.slots = null;
        this.reading = false;
        this.emit('change');
      } else if (this.live) {
        this.live = false;
        this.emit('change');
      }
    });
  }

  /** @param {'change' | 'message'} event @param {(arg: any) => void} fn */
  on(event, fn) {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  /** @param {string} event @param {any} [arg] */
  emit(event, arg) {
    for (const fn of this.listeners.get(event) ?? []) {
      try {
        fn(arg);
      } catch (err) {
        console.error(`DaisyControl: ${event} listener failed`, err);
      }
    }
  }

  get supported() {
    return !!this.conn.info?.features.presets;
  }

  /** Whether slots can be written now. */
  get canWrite() {
    return this.live && this.supported && !this.busy && !this.reading;
  }

  /** The name of the pedal's effect with this key, or null. @param {string} key */
  effectName(key) {
    return this.session.effects?.find((e) => e.key === key)?.name ?? null;
  }

  /** Reads every slot again. Changes nothing on the pedal. */
  async readAll() {
    const token = ++this.token;
    if (!this.supported || !this.conn.client) {
      this.slots = null;
      this.emit('change');
      return false;
    }
    this.reading = true;
    this.slots = new Array(PRESET_SLOTS).fill(null);
    this.emit('change');
    try {
      for (let slot = 0; slot < PRESET_SLOTS; slot++) {
        const s = await this.fetchSlot(slot);
        if (token !== this.token) return false;
        this.slots[slot] = s;
        this.emit('change');
      }
      return true;
    } catch (err) {
      if (token !== this.token) return false;
      this.emit('message', `Could not read the presets: ${explainPresetError(err, 'read the presets')}`);
      return false;
    } finally {
      if (token === this.token) {
        this.reading = false;
        this.emit('change');
      }
    }
  }

  /** @param {number} slot @returns {Promise<Slot>} */
  async fetchSlot(slot) {
    const client = this.conn.client;
    if (!client) throw new ConnectionClosedError();
    const m = await client.getPreset(slot);
    if (m.slot !== slot) throw new Error(`asked for slot ${slot + 1}, the pedal answered for slot ${m.slot + 1}`);
    return { slot, status: m.status, record: m.record ?? null };
  }

  /** Reads one slot back after a write, and shows it. @param {number} slot */
  async rereadSlot(slot) {
    try {
      const s = await this.fetchSlot(slot);
      if (this.slots) this.slots[slot] = s;
      this.emit('change');
      return s;
    } catch {
      if (this.slots) this.slots[slot] = null;
      this.emit('change');
      return null;
    }
  }

  /**
   * Runs one write, then reads the slot back.
   * @param {number} slot
   * @param {(client: import('../link/client.js').PedalClient) => Promise<unknown>} write
   * @param {string} action
   * @returns {Promise<boolean>}
   */
  async write(slot, write, action) {
    const client = this.conn.client;
    if (!client || !this.canWrite || !Number.isInteger(slot) || slot < 0 || slot >= PRESET_SLOTS) return false;
    this.busy = true;
    this.emit('message', null);
    this.emit('change');
    try {
      await write(client);
      return true;
    } catch (err) {
      this.emit('message', explainPresetError(err, action));
      return false;
    } finally {
      await this.rereadSlot(slot);
      this.busy = false;
      this.emit('change');
    }
  }

  /**
   * Saves the current effect's values in a slot. Call only after the user
   * confirms.
   * @param {number} slot @param {string} name
   */
  saveCurrent(slot, name) {
    const effect = this.session.effect;
    const problem = presetNameProblem(name);
    if (problem) return this.fail(problem);
    if (!effect) return this.fail('There is no effect to save.');
    let record;
    try {
      record = recordFromEffect(effect, name);
    } catch (err) {
      return this.fail(/** @type {Error} */ (err).message);
    }
    return this.write(slot, (c) => c.putPreset(slot, record), 'save the preset');
  }

  /**
   * Renames a valid preset: reads it again and writes it back with the new
   * name (the protocol has no rename). Call only after the user confirms.
   * @param {number} slot @param {string} name
   */
  rename(slot, name) {
    const problem = presetNameProblem(name);
    if (problem) return this.fail(problem);
    return this.write(slot, async (c) => {
      const s = await this.fetchSlot(slot);
      if (s.status !== PresetStatus.VALID || !s.record) {
        throw new Error('the slot no longer holds a valid preset');
      }
      await c.putPreset(slot, { ...s.record, name });
    }, 'rename the preset');
  }

  /** Empties a slot. Call only after the user confirms. @param {number} slot */
  remove(slot) {
    return this.write(slot, (c) => c.deletePreset(slot), 'delete the preset');
  }

  /** @param {string} text */
  async fail(text) {
    this.emit('message', text);
    return false;
  }

  /**
   * A function that gives the pedal's effect with a key, read once per key.
   * @returns {(key: string) => Promise<Effect | null>}
   */
  effectReader() {
    /** @type {Map<string, Promise<Effect | null>>} */
    const cache = new Map();
    return (key) => {
      let p = cache.get(key);
      if (!p) {
        p = (async () => {
          const entry = this.session.effects?.find((e) => e.key === key);
          const client = this.conn.client;
          if (!entry) return null;
          if (!client) throw new ConnectionClosedError();
          return buildEffect(entry.index, await describeEffect(client, entry.index));
        })();
        cache.set(key, p);
      }
      return p;
    };
  }

  /**
   * Writes the chosen slots of a restore, one at a time. Refusals are
   * recorded and the rest carry on; a lost connection or a pedal that stops
   * answering ends the restore. Call only after the user confirms.
   * @param {{ slot: number, record: PresetRecord | null }[]} writes Null record empties the slot
   * @param {(slot: number, result: RestoreResult) => void} [onProgress]
   * @returns {Promise<Map<number, RestoreResult>>}
   */
  async restore(writes, onProgress) {
    /** @type {Map<number, RestoreResult>} */
    const results = new Map();
    const client = this.conn.client;
    if (!client || !this.canWrite) {
      for (const w of writes) results.set(w.slot, { outcome: 'not written', text: 'Not connected.' });
      return results;
    }
    this.busy = true;
    this.emit('message', null);
    this.emit('change');
    let stopped = /** @type {string | null} */ (null);
    try {
      for (const w of writes) {
        if (stopped) {
          results.set(w.slot, { outcome: 'not written', text: stopped });
          onProgress?.(w.slot, /** @type {RestoreResult} */ (results.get(w.slot)));
          continue;
        }
        const action = w.record ? 'save the preset' : 'empty the slot';
        onProgress?.(w.slot, { outcome: 'writing', text: 'Writing…' });
        /** @type {RestoreResult} */
        let result;
        try {
          if (w.record) await client.putPreset(w.slot, w.record);
          else await client.deletePreset(w.slot);
          result = { outcome: 'written', text: w.record ? 'Restored.' : 'Emptied.' };
        } catch (err) {
          if (isLinkFailure(err)) {
            stopped = 'Not written: the restore stopped when the pedal could no longer be reached.';
            result = { outcome: 'unknown', text: `Unknown: ${explainPresetError(err, action)}` };
          } else {
            result = { outcome: 'refused', text: explainPresetError(err, action) };
          }
        }
        results.set(w.slot, result);
        onProgress?.(w.slot, result);
        if (!stopped) await this.rereadSlot(w.slot);
      }
    } finally {
      this.busy = false;
      this.emit('change');
    }
    return results;
  }
}

/**
 * @typedef {object} RestoreResult
 * @property {'writing' | 'written' | 'refused' | 'unknown' | 'not written'} outcome
 * @property {string} text
 */
