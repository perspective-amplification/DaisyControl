// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { PedalError, TimeoutError } from '../link/client.js';
import { describeEffect, getSounds, putSounds } from '../link/paging.js';
import { ErrorCode, MAX_NAME_LENGTH, MAX_SOUNDS, Mode, MsgType, ParamKind } from '../link/protocol.js';
import { encodeSoundList, soundProblems } from '../link/records.js';
import { buildEffect, paramKey } from './effect.js';

/** @typedef {import('../link/records.js').Sound} Sound */
/** @typedef {import('../link/messages.js').EffectListEntry} EffectListEntry */
/** @typedef {import('./effect.js').Effect} Effect */
/** @typedef {import('./connection.js').Connection} Connection */
/** @typedef {import('./session.js').PedalSession} PedalSession */

/**
 * A sound in the app's draft of the list: the sound, and its position in the
 * pedal's list when the draft was made (null for one added, duplicated or
 * read from a file).
 * @typedef {object} DraftItem
 * @property {Sound} sound
 * @property {number | null} origin
 */

/**
 * Why a sound is invalid on this pedal, or null if it is valid. The document's
 * rule: invalid if the pedal does not build its chain, or its values were
 * saved with another schema version than the chain's. A sound with no values
 * fits any schema version.
 * @param {Sound} sound
 * @param {EffectListEntry[]} effects
 * @returns {string | null}
 */
export function invalidReason(sound, effects) {
  const entry = effects.find((e) => e.key === sound.chain);
  if (!entry) return `This pedal has no chain “${sound.chain}”.`;
  if (sound.values.length && entry.schemaVersion !== sound.schemaVersion) {
    return `Saved for version ${sound.schemaVersion} of ${entry.name || entry.key}; this pedal has version ${entry.schemaVersion}.`;
  }
  return null;
}

/**
 * The name to show: the sound's own, or its chain's when empty.
 * @param {Sound} sound
 * @param {EffectListEntry[]} effects
 */
export function shownName(sound, effects) {
  if (sound.name) return sound.name;
  return effects.find((e) => e.key === sound.chain)?.name || sound.chain;
}

/** @param {number} v */
const tidy = (v) => String(Number(v.toPrecision(6)));

/**
 * Why a valid sound's values would be refused by PUT_SOUNDS, checked against
 * its chain's description as the document lists: an unknown node or ID, a
 * repeated one, a derived inner parameter, or a value that is not finite,
 * outside the range, or not whole for an enum or integer. Null if they fit.
 * @param {Sound} sound
 * @param {Effect} effect
 * @returns {string | null}
 */
export function valuesProblem(sound, effect) {
  const seen = new Set();
  for (const v of sound.values) {
    const key = paramKey(v.node, v.id);
    const p = effect.params.get(key);
    const label = p ? (p.name || `parameter ${v.id}`) : '';
    if (!p) return `It has a value for node ${v.node} parameter ${v.id}, which this chain does not have.`;
    if (seen.has(key)) return `It has two values for ${label}.`;
    seen.add(key);
    if (p.derived) return `It has a value for ${label}, which the chain sets itself.`;
    if (!Number.isFinite(v.value)) return `${label} is not a number.`;
    if (v.value < Math.fround(p.min) || v.value > Math.fround(p.max)) {
      return `${label} is ${tidy(v.value)}, outside ${tidy(p.min)} to ${tidy(p.max)}.`;
    }
    if ((p.kind === ParamKind.ENUM || p.kind === ParamKind.INTEGER) && !Number.isInteger(v.value)) {
      return `${label} must be a whole number.`;
    }
  }
  return null;
}

/**
 * Problem with a sound name typed by the user, or null.
 * @param {string} name
 */
export function nameProblem(name) {
  if (name.length > MAX_NAME_LENGTH) return `At most ${MAX_NAME_LENGTH} characters.`;
  if (!/^[\x20-\x7e]*$/.test(name)) return 'Letters, digits, spaces and ASCII punctuation only, as the pedal’s display shows.';
  return null;
}

// ------------------------------------------------------------ draft editing

/** @param {DraftItem} item */
const copy = (item) => ({ origin: item.origin, sound: { ...item.sound, values: item.sound.values.map((v) => ({ ...v })) } });

/**
 * Draft operations: each returns a new list and leaves the old one alone.
 * Positions count from 0.
 */
export const draftOps = {
  /** @param {DraftItem[]} d @param {number} i @param {string} name */
  rename(d, i, name) {
    return d.map((item, j) => (j === i ? { ...item, sound: { ...item.sound, name } } : item));
  },
  /** @param {DraftItem[]} d @param {number} i @param {number} delta -1 up, 1 down */
  move(d, i, delta) {
    const j = i + delta;
    if (j < 0 || j >= d.length) return d;
    const out = [...d];
    [out[i], out[j]] = [out[j], out[i]];
    return out;
  },
  /** @param {DraftItem[]} d @param {number} i */
  duplicate(d, i) {
    if (d.length >= MAX_SOUNDS) return d;
    const twin = copy(d[i]);
    twin.origin = null;
    return [...d.slice(0, i + 1), twin, ...d.slice(i + 1)];
  },
  /** @param {DraftItem[]} d @param {number} i */
  remove(d, i) {
    if (d.length <= 1) return d;
    return d.filter((_, j) => j !== i);
  },
  /**
   * Adds a sound on a chain at the end, with no values: it plays the chain at
   * its defaults.
   * @param {DraftItem[]} d @param {EffectListEntry} entry
   */
  add(d, entry) {
    if (d.length >= MAX_SOUNDS) return d;
    return [...d, { origin: null, sound: { chain: entry.key, name: '', flags: 0, schemaVersion: entry.schemaVersion, values: [] } }];
  },
};

/** @param {Sound} a @param {Sound} b */
export function soundsEqual(a, b) {
  return a.chain === b.chain && a.name === b.name && a.flags === b.flags && a.schemaVersion === b.schemaVersion
    && a.values.length === b.values.length
    && a.values.every((v, i) => v.node === b.values[i].node && v.id === b.values[i].id && Object.is(v.value, b.values[i].value));
}

/**
 * The changes a draft makes to the pedal's list, as lines for the
 * confirmation. Positions are shown counting from 1.
 * @param {Sound[]} before The pedal's list the draft was made from
 * @param {DraftItem[]} draft
 * @param {EffectListEntry[]} effects
 * @param {string | null} [fromFile] The draft was read from this file
 * @returns {string[]}
 */
export function describeChanges(before, draft, effects, fromFile = null) {
  const name = (/** @type {Sound} */ s) => `“${shownName(s, effects)}”`;
  if (fromFile !== null && draft.every((d) => d.origin === null)) {
    return [`Replace the pedal’s ${before.length} sounds with the ${draft.length} from ${fromFile}.`];
  }
  const lines = [];
  const kept = new Set(draft.map((d) => d.origin).filter((o) => o !== null));
  before.forEach((s, i) => {
    if (!kept.has(i)) lines.push(`Delete sound ${i + 1}, ${name(s)}.`);
  });
  const moved = movedOrigins(draft);
  draft.forEach((d, i) => {
    if (d.origin === null) {
      lines.push(`Add ${name(d.sound)} at position ${i + 1}.`);
      return;
    }
    const old = before[d.origin];
    if (old && old.name !== d.sound.name) {
      lines.push(`Rename sound ${d.origin + 1} from ${name(old)} to ${name(d.sound)}.`);
    }
    if (moved.has(d.origin)) {
      lines.push(`Move ${name(d.sound)} from position ${d.origin + 1} to ${i + 1}.`);
    }
  });
  return lines;
}

/**
 * The sounds kept from the pedal's list (by their old position) that a draft
 * moved: the fewest that explain the new order, that is those outside a
 * longest run still in the old order. Sounds that only shift because others
 * were added or deleted are not moved.
 * @param {DraftItem[]} draft
 * @returns {Set<number>}
 */
export function movedOrigins(draft) {
  const kept = draft.filter((d) => d.origin !== null).map((d) => /** @type {number} */ (d.origin));
  const inPlace = longestIncreasing(kept);
  return new Set(kept.filter((o) => !inPlace.has(o)));
}

/**
 * The values of a longest increasing subsequence. Of equally long ones, the
 * one ending latest is kept, so a sound moved up is the one reported.
 * @param {number[]} a
 * @returns {Set<number>}
 */
function longestIncreasing(a) {
  const len = a.map(() => 1);
  const prev = a.map(() => -1);
  let best = -1;
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < i; j++) {
      // On a tie, the later predecessor: the sound moved up is the one left out.
      if (a[j] < a[i] && len[j] + 1 >= len[i]) {
        len[i] = len[j] + 1;
        prev[i] = j;
      }
    }
    if (best < 0 || len[i] >= len[best]) best = i;
  }
  const out = new Set();
  for (let i = best; i >= 0; i = prev[i]) out.add(a[i]);
  return out;
}

/**
 * Plain-language reason a sound request failed.
 * @param {unknown} err
 * @param {{ mode: number, soundMenu?: boolean } | null} state The pedal's last STATE
 * @param {string} action For example 'save the sound'
 */
export function explainSoundError(err, state, action) {
  if (err instanceof PedalError) {
    if (err.code === ErrorCode.BAD_STATE) {
      if (state?.mode === Mode.TUNER) return `The pedal is in tuner mode, so it cannot ${action} now.`;
      if (state?.mode === Mode.SETTINGS) return `The pedal is in its settings, so it cannot ${action} now.`;
      if (state?.soundMenu) return `The pedal’s sound menu is open, so it cannot ${action} now. Close it on the pedal and try again.`;
      return `The pedal cannot ${action} now. The sound may be invalid.`;
    }
    if (err.code === ErrorCode.CHANGED) {
      return `The pedal’s sounds changed after they were read (a sound saved or moved on the pedal, perhaps), so it did not ${action}. Its list has been read again; your changes are kept. Write again to replace it, or discard your changes.`;
    }
    if (err.code === ErrorCode.STORAGE_FAILED) {
      return `The pedal could not write to its memory, so it did not ${action}. It keeps what it had before.`;
    }
    if (err.code === ErrorCode.BAD_PAYLOAD) return `The pedal did not accept the list, so it did not ${action}.`;
    return `The pedal refused to ${action} (${err.codeName}).`;
  }
  if (err instanceof TimeoutError) return `The pedal did not answer when asked to ${action}.`;
  return `Could not ${action}: ${/** @type {Error} */ (err)?.message ?? err}`;
}

// ------------------------------------------------------------ the store

/**
 * The pedal's sound list and the app's draft of changes to it. Built on the
 * session (for the state and the effect list); no DOM code.
 *
 * - Reads the list when the session has read the effect list (each
 *   connection), when STATE's sound count differs from the list, on refresh()
 *   and after a save or write. A sound moved or saved on the pedal keeps the
 *   count and sends no notification, so the list can be out of date.
 * - The draft is local until write(). save() and write() change the pedal:
 *   the page calls them only after the user confirms.
 *
 * Events: `change` ({ what: 'list' | 'draft' | 'busy' }), `message` (string | null).
 */
export class SoundStore {
  /**
   * @param {Connection} conn
   * @param {PedalSession} session
   */
  constructor(conn, session) {
    this.conn = conn;
    this.session = session;
    /** @type {Sound[] | null} */
    this.sounds = null;
    /** @type {number | null} */
    this.listVersion = null;
    /** @type {DraftItem[] | null} */
    this.draft = null;
    /** List version the draft was made from. @type {number | null} */
    this.draftBase = null;
    /** List version read just before the last confirmation: what a write replaces. @type {number | null} */
    this.writeBase = null;
    /** File the draft was read from, if any. @type {string | null} */
    this.draftFile = null;
    /** What is happening, for the page: null, 'reading', 'saving' or 'writing'. @type {string | null} */
    this.busy = null;
    /** Descriptions read on this connection, by chain key. @type {Map<string, Effect | null>} */
    this.descriptions = new Map();
    this.token = 0;
    /** @type {Map<string, Set<(arg: any) => void>>} */
    this.listeners = new Map();

    // A list version read before the pedal went away says nothing about the
    // list after it (protocol version 16: it starts somewhere new at each
    // start-up), so forget them; a draft is then shown as made from a list
    // that may have changed.
    conn.on('state', ({ state }) => {
      if (state === 'disconnected' || state === 'lost' || state === 'connecting') {
        this.writeBase = null;
        this.draftBase = null;
      }
    });

    session.on('change', ({ what }) => {
      if (what === 'effects') {
        this.descriptions.clear();
        if (session.effects) void this.load();
        else this.clear();
      } else if (what === 'state') {
        const st = session.state;
        if (st && this.sounds && !this.busy && st.soundCount !== this.sounds.length) void this.load();
      } else if (what === 'live') {
        if (!session.state && !session.effects) this.clear();
        this.changed('list');
      }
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

  /** @param {string} what */
  changed(what) {
    this.emit('change', { what });
  }

  /** @param {string | null} text */
  message(text) {
    this.emit('message', text);
  }

  get effects() {
    return this.session.effects ?? [];
  }

  /** Whether the pedal takes sound requests now: playing, with the sound menu closed. */
  get canAct() {
    return this.session.canAct && !this.session.state?.soundMenu && !this.busy;
  }

  clear() {
    this.token++;
    this.sounds = null;
    this.listVersion = null;
    this.draft = null;
    this.draftBase = null;
    this.draftFile = null;
    this.busy = null;
    this.descriptions.clear();
    this.changed('list');
    this.changed('draft');
  }

  /** @param {string | null} busy */
  setBusy(busy) {
    this.busy = busy;
    this.changed('busy');
  }

  /**
   * Whether a request that changes the sounds can be sent now; if not, says
   * why (the pedal's mode or sound menu may have changed while the page asked
   * for confirmation).
   * @param {number} type The request, for the message
   * @param {string} action For example 'save the sound'
   */
  ready(type, action) {
    if (this.canAct) return true;
    if (this.busy || !this.session.live) return false;
    this.message(explainSoundError(new PedalError(ErrorCode.BAD_STATE, type), this.session.state ?? null, action));
    return false;
  }

  /** Reads the list from the pedal. */
  async load() {
    const client = this.conn.client;
    if (!client || !this.session.features?.supported) return;
    const token = ++this.token;
    this.setBusy('reading');
    try {
      const list = await getSounds(client);
      if (token !== this.token) return;
      this.sounds = list.sounds;
      this.listVersion = list.listVersion;
      this.changed('list');
    } catch (err) {
      if (token !== this.token) return;
      this.message(`Could not read the pedal’s sounds: ${/** @type {Error} */ (err).message}`);
    } finally {
      if (token === this.token) this.setBusy(null);
    }
  }

  refresh() {
    return this.load();
  }

  /**
   * The description of a chain the pedal builds, read once per connection.
   * @param {string} key
   * @returns {Promise<Effect | null>}
   */
  async describe(key) {
    if (this.descriptions.has(key)) return /** @type {Effect | null} */ (this.descriptions.get(key));
    const entry = this.effects.find((e) => e.key === key);
    const client = this.conn.client;
    if (!entry || !client) return null;
    const effect = buildEffect(entry.index, await describeEffect(client, entry.index));
    this.descriptions.set(key, effect);
    return effect;
  }

  // -------------------------------------------------------- selecting and saving

  /**
   * Plays a sound (SELECT_SOUND). Unsaved edits to the current sound are
   * lost, as on the pedal: the page asks first.
   * @param {number} index Position in the pedal's list, from 0
   */
  select(index) {
    return this.session.selectSound(index);
  }

  /**
   * Stores the current values in the current sound (SAVE_SOUND). Changes the
   * pedal: call only after the user confirms.
   */
  async save() {
    const client = this.conn.client;
    if (!client || !this.ready(MsgType.SAVE_SOUND, 'save the sound')) return false;
    this.message(null);
    this.setBusy('saving');
    try {
      await client.saveSound();
      return true;
    } catch (err) {
      await this.session.stateAfterRefusal(err);
      this.message(explainSoundError(err, this.session.state ?? null, 'save the sound'));
      return false;
    } finally {
      this.setBusy(null);
      await this.load();
    }
  }

  // -------------------------------------------------------- the draft

  /** The draft, made from the pedal's list if there is none yet. */
  draftOrList() {
    if (this.draft) return this.draft;
    return (this.sounds ?? []).map((sound, origin) => copy({ sound, origin }));
  }

  /**
   * Applies a draft operation.
   * @param {(d: DraftItem[]) => DraftItem[]} op
   */
  edit(op) {
    if (!this.sounds) return;
    const base = this.draftOrList();
    const next = op(base);
    if (next === base) return;
    if (!this.draft) {
      this.draftBase = this.listVersion;
      this.draftFile = null;
    }
    this.draft = next;
    this.changed('draft');
  }

  /**
   * Replaces the draft with sounds read from a backup file.
   * @param {Sound[]} sounds
   * @param {string} fileName
   */
  restore(sounds, fileName) {
    if (!this.sounds) return;
    this.draft = sounds.map((sound) => copy({ sound, origin: null }));
    this.draftBase = this.listVersion;
    this.draftFile = fileName;
    this.changed('draft');
  }

  discard() {
    this.draft = null;
    this.draftBase = null;
    this.draftFile = null;
    this.changed('draft');
  }

  /** Whether the draft differs from the list. */
  get dirty() {
    if (!this.draft || !this.sounds) return false;
    if (this.draft.length !== this.sounds.length) return true;
    return this.draft.some((d, i) => d.origin !== i || !soundsEqual(d.sound, /** @type {Sound[]} */ (this.sounds)[i]));
  }

  /**
   * Checks every sound of a list: malformed ones, and valid ones whose values
   * the pedal would refuse. Invalid sounds are kept, as the pedal keeps them.
   * @param {Sound[]} sounds
   * @returns {Promise<{ list: string | null, sounds: (string | null)[] }>}
   */
  async check(sounds) {
    const list = sounds.length < 1 || sounds.length > MAX_SOUNDS
      ? `A list holds 1 to ${MAX_SOUNDS} sounds.` : null;
    const out = [];
    for (const s of sounds) {
      const malformed = soundProblems(s);
      if (malformed.length) {
        out.push(`Malformed: ${malformed.join('; ')}.`);
      } else if (invalidReason(s, this.effects)) {
        out.push(null);
      } else {
        const effect = await this.describe(s.chain);
        out.push(effect ? valuesProblem(s, effect) : null);
      }
    }
    return { list, sounds: out };
  }

  /**
   * Everything the page needs to ask before writing: the changes, any
   * problems, and whether the pedal's list changed since the draft was made
   * (read again now).
   * @returns {Promise<{ changes: string[], problems: string[], listChanged: boolean } | null>}
   */
  async prepareWrite() {
    const client = this.conn.client;
    if (!client || !this.draft || !this.sounds) return null;
    const draft = this.draft;
    const before = this.sounds;
    this.message(null);
    this.setBusy('reading');
    try {
      const checked = await this.check(draft.map((d) => d.sound));
      const problems = [];
      if (checked.list) problems.push(checked.list);
      checked.sounds.forEach((p, i) => { if (p) problems.push(`Sound ${i + 1}, “${shownName(draft[i].sound, this.effects)}”: ${p}`); });
      const now = await getSounds(client);
      this.writeBase = now.listVersion;
      return {
        changes: describeChanges(before, draft, this.effects, this.draftFile),
        problems,
        listChanged: now.listVersion !== this.draftBase,
      };
    } catch (err) {
      this.message(`Could not check the list: ${/** @type {Error} */ (err).message}`);
      return null;
    } finally {
      this.setBusy(null);
    }
  }

  /**
   * Writes the draft to the pedal (PUT_SOUNDS) and reads the list back.
   * Changes the pedal: call only after the user confirms.
   * @param {(sent: number, total: number) => void} [onProgress]
   */
  async write(onProgress) {
    const client = this.conn.client;
    if (!client || !this.draft || this.writeBase === null || !this.ready(MsgType.PUT_SOUNDS, 'replace the sound list')) return false;
    const record = encodeSoundList(this.draft.map((d) => d.sound));
    const base = this.writeBase;
    this.writeBase = null;
    this.message(null);
    this.setBusy('writing');
    let ok = false;
    try {
      await putSounds(client, record, base, onProgress);
      ok = true;
      this.discard();
    } catch (err) {
      await this.session.stateAfterRefusal(err);
      this.message(explainSoundError(err, this.session.state ?? null, 'replace the sound list'));
    } finally {
      this.setBusy(null);
    }
    await this.load();
    return ok;
  }
}
