// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { PedalError, TimeoutError } from '../link/client.js';
import { describeEffect, getChain, listEffects } from '../link/paging.js';
import { DecodeError } from '../link/bytes.js';
import { ErrorCode, Mode, MsgType, NO_EFFECT, PedalFunction } from '../link/protocol.js';
import { functionView } from './functions.js';
import { applyValues, buildEffect, paramKey } from './effect.js';
import { panelFrom } from './panel.js';

/** @typedef {import('./connection.js').Connection} Connection */
/** @typedef {import('./effect.js').Effect} Effect */
/** @typedef {import('../link/messages.js').Message} Message */
/** @typedef {import('../link/messages.js').EffectListEntry} EffectListEntry */
/** @typedef {import('../link/messages.js').ValueEntry} ValueEntry */
/** @typedef {import('../link/records.js').ChainRecord} ChainRecord */

/**
 * What the pedal is doing now, kept up to date while connected: its state
 * (mode, effect, sound, flags), the effect list, and the current effect with
 * its values. Built on Connection; no DOM code.
 *
 * - On connecting (and reconnecting) to a pedal the app supports, it reads the
 *   effect list, subscribes to notifications and reads the current effect.
 * - A STATE with a new effect index reads that effect's description.
 *   VALUES_CHANGED for the current effect updates its values; ones that arrive
 *   while the description is being read are applied, in order, once it is read.
 * - Edits go to any parameter that is not derived: node 0's, and a chain's
 *   free inner parameters (protocol version 9). Each has at most one SET_PARAMETER in
 *   flight, sent at most every `editIntervalMs`; while one is in flight only the
 *   latest wanted value is kept. The pedal's reply is the value shown.
 * - For an effect flagged as a chain, the chain record (GET_CHAIN) is read
 *   after its description, once per connection, so the page can show how it
 *   is built. A failure to read it leaves the effect usable.
 * - SELECT_SOUND, SET_BYPASS and SET_FUNCTION are sent only when asked; a refusal is
 *   explained from the pedal's mode.
 *
 * Events: `change` ({ what: 'state' | 'effects' | 'effect' | 'loading' | 'live' | 'chain' }),
 * `tuner` (the TUNER reading, or null as the tuner closes),
 * `values` (string[] of changed parameter keys), `message` (string | null: a
 * refusal or problem to show the user).
 * @typedef {'change' | 'values' | 'message' | 'tuner'} SessionEvent
 */

/** @type {Record<number, string>} */
export const MODE_NAMES = { [Mode.PLAYING]: 'Playing', [Mode.TUNER]: 'Tuner', [Mode.SETTINGS]: 'Settings' };

/** @param {number} mode */
export function modeName(mode) {
  return MODE_NAMES[mode] ?? `Mode ${mode}`;
}

/**
 * Plain-language reason a request failed, given the pedal's last STATE.
 * @param {unknown} err
 * @param {{ mode: number, soundMenu?: boolean } | null} state
 * @param {string} action What was being done, for example 'change the effect'
 */
export function explainRefusal(err, state, action) {
  if (err instanceof PedalError) {
    if (err.code === ErrorCode.BAD_STATE) {
      if (state?.mode === Mode.TUNER) return `The pedal is in tuner mode, so it cannot ${action} now.`;
      if (state?.mode === Mode.SETTINGS) return `The pedal is in its settings, so it cannot ${action} now.`;
      if (state?.soundMenu) return `The pedal’s sound menu is open, so it cannot ${action} now. Close it on the pedal and try again.`;
      return `The pedal cannot ${action} now.`;
    }
    if (err.code === ErrorCode.NOT_SUPPORTED) {
      if (action === 'change this parameter') return 'The pedal refused: its chain sets this parameter itself.';
      return `The pedal cannot ${action}: not supported.`;
    }
    if (err.code === ErrorCode.BAD_PAYLOAD) return `The pedal refused to ${action}: it did not accept the request.`;
    return `The pedal refused to ${action} (${err.codeName}).`;
  }
  if (err instanceof TimeoutError) return `The pedal did not answer when asked to ${action}.`;
  return `Could not ${action}: ${/** @type {Error} */ (err)?.message ?? err}`;
}

export class PedalSession {
  /**
   * @param {Connection} connection
   * @param {{ editIntervalMs?: number }} [options]
   */
  constructor(connection, options = {}) {
    this.conn = connection;
    this.editIntervalMs = options.editIntervalMs ?? 40;
    /** STATE from the pedal. @type {Message | null} */
    this.state = null;
    /** What the tuner last read, while it is open (TUNER). @type {Message | null} */
    this.tuner = null;
    /** @type {EffectListEntry[] | null} */
    this.effects = null;
    /** @type {Effect | null} */
    this.effect = null;
    /** Effect index whose description is being read, or null. @type {number | null} */
    this.loadingIndex = null;
    /**
     * Chain records read on this connection, by effect index: the record, or
     * why it could not be read.
     * @type {Map<number, { record: ChainRecord | null, problem: string | null }>}
     */
    this.chains = new Map();
    /** VALUES_CHANGED received while loading. @type {Message[]} */
    this.queued = [];
    /** Whether the data is live (connected) rather than left over. */
    this.live = false;
    this.loadToken = 0;
    /** @type {Map<string, { node: number, id: number, wanted: number | undefined, inFlight: boolean, lastSent: number, timer: ReturnType<typeof setTimeout> | null }>} */
    this.edits = new Map();
    /** @type {Map<SessionEvent, Set<(arg: any) => void>>} */
    this.listeners = new Map();

    connection.on('state', ({ state }) => this.onConnectionState(state));
    connection.on('notification', (m) => this.onNotification(m));
  }

  /**
   * @param {SessionEvent} event
   * @param {(arg: any) => void} fn
   */
  on(event, fn) {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  /** @param {SessionEvent} event @param {any} arg */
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

  get features() {
    return this.conn.info?.features ?? null;
  }

  /**
   * The pedal's knobs, encoders, footswitches and display rows, from INFO,
   * or null when not connected or the pedal did not give them.
   * @returns {import('./panel.js').Panel | null}
   */
  get panel() {
    const p = this.conn.info?.panel;
    return p ? panelFrom(p) : null;
  }

  /** Whether parameters can be edited now: playing a valid sound, with the sound menu closed. */
  get canEdit() {
    return this.canAct && !this.state?.soundMenu && !this.state?.invalidSound && !!this.effect && this.loadingIndex === null;
  }

  /** Whether effect and bypass actions are allowed in the pedal's mode. */
  get canAct() {
    return this.live && !!this.features?.supported && this.state?.mode === Mode.PLAYING;
  }

  /** @param {string} state */
  onConnectionState(state) {
    if (state === 'connected') {
      const wasLive = this.live;
      this.live = true;
      if (!wasLive) this.changed('live');
      void this.load();
    } else if (state === 'disconnected') {
      this.reset();
    } else if (this.live) {
      // Lost, unresponsive or connecting: keep showing the last data, but not as live.
      this.live = false;
      this.cancelEdits();
      this.changed('live');
    }
  }

  reset() {
    this.loadToken++;
    this.cancelEdits();
    this.live = false;
    this.state = null;
    this.setTuner(null);
    this.effects = null;
    this.effect = null;
    this.loadingIndex = null;
    this.queued = [];
    this.chains.clear();
    this.changed('live');
    this.changed('effect');
  }

  /** Reads everything again: effect list, state and current effect. */
  async load() {
    const client = this.conn.client;
    const features = this.features;
    const token = ++this.loadToken;
    this.message(null);
    this.chains.clear();
    if (!client || !features?.supported) {
      this.state = null;
      this.effects = null;
      this.effect = null;
      this.changed('effects');
      this.changed('effect');
      return;
    }
    try {
      const effects = await listEffects(client);
      if (token !== this.loadToken) return;
      this.effects = effects;
      this.changed('effects');
      // Subscribing replies with STATE.
      const state = await client.subscribe(true);
      if (token !== this.loadToken) return;
      this.applyState(state, true);
    } catch (err) {
      if (token !== this.loadToken) return;
      this.message(`Could not read the pedal's effects: ${/** @type {Error} */ (err).message}`);
    }
  }

  /**
   * @param {Message} state STATE, from a reply or a notification
   * @param {boolean} [forceLoad] Read the effect even if the index is unchanged
   */
  applyState(state, forceLoad = false) {
    const before = this.state;
    // A refusal is about where the pedal was; once it moves on, it is stale.
    if (before && (before.mode !== state.mode || before.soundIndex !== state.soundIndex)) this.message(null);
    this.state = state;
    if (state.mode !== Mode.TUNER) this.setTuner(null);
    this.changed('state');
    const target = state.effectIndex;
    const current = this.loadingIndex ?? this.effect?.index ?? NO_EFFECT;
    if (forceLoad || target !== current) void this.loadEffect(target);
  }

  /** @param {Message | null} reading */
  setTuner(reading) {
    if (this.tuner === reading) return;
    this.tuner = reading;
    this.emit('tuner', reading);
  }

  /** @param {number} index */
  async loadEffect(index) {
    const token = ++this.loadToken;
    this.cancelEdits();
    this.queued = [];
    if (index === NO_EFFECT) {
      this.loadingIndex = null;
      this.effect = null;
      this.changed('effect');
      return;
    }
    const client = this.conn.client;
    if (!client) return;
    this.loadingIndex = index;
    this.changed('loading');
    try {
      const effect = buildEffect(index, await describeEffect(client, index));
      if (token !== this.loadToken) return;
      for (const m of this.queued) if (m.effectIndex === index) applyValues(effect, m.entries);
      this.queued = [];
      this.effect = effect;
      this.loadingIndex = null;
      this.changed('effect');
      void this.loadChain(index, token);
    } catch (err) {
      if (token !== this.loadToken) return;
      this.loadingIndex = null;
      this.effect = null;
      this.changed('effect');
      this.message(`Could not read effect ${index + 1} from the pedal: ${/** @type {Error} */ (err).message}`);
    }
  }

  /** The chain record of the current effect, if it is a chain and has been read. */
  get chain() {
    return this.effect ? this.chains.get(this.effect.index) ?? null : null;
  }

  /**
   * Reads the chain record of an effect flagged as a chain, once per
   * connection. Emits `change` with `chain` when done.
   * @param {number} index
   * @param {number} token The load it belongs to
   */
  async loadChain(index, token) {
    const entry = this.effects?.find((e) => e.index === index);
    const client = this.conn.client;
    if (!entry?.chain || !client || this.chains.has(index)) return;
    try {
      const record = await getChain(client, index);
      if (token !== this.loadToken) return;
      this.chains.set(index, { record, problem: null });
    } catch (err) {
      if (token !== this.loadToken) return;
      const problem = err instanceof DecodeError
        ? `This app cannot read how the chain is built: ${err.message}.`
        : `Could not read how the chain is built: ${/** @type {Error} */ (err).message}`;
      this.chains.set(index, { record: null, problem });
    }
    this.changed('chain');
  }

  /** @param {Message} m */
  onNotification(m) {
    if (!this.live) return;
    if (m.type === MsgType.STATE) {
      this.applyState(m);
    } else if (m.type === MsgType.TUNER) {
      if (this.state?.mode === Mode.TUNER) this.setTuner(m);
    } else if (m.type === MsgType.VALUES_CHANGED) {
      if (this.loadingIndex !== null && m.effectIndex === this.loadingIndex) {
        this.queued.push(m);
      } else if (this.effect && m.effectIndex === this.effect.index) {
        const keys = applyValues(this.effect, m.entries);
        if (keys.length) this.emit('values', keys);
      }
    }
  }

  // ------------------------------------------------------------ editing

  /**
   * Asks the pedal to set a parameter that is not derived. Rapid calls (a
   * slider being dragged) are merged: only the latest value is sent once the
   * previous one is answered.
   * @param {number} node
   * @param {number} id
   * @param {number} value
   */
  setParameter(node, id, value) {
    if (!this.canEdit || !this.effect) return;
    const key = paramKey(node, id);
    if (!this.effect.params.get(key)?.editable) return;
    let e = this.edits.get(key);
    if (!e) this.edits.set(key, (e = { node, id, wanted: undefined, inFlight: false, lastSent: 0, timer: null }));
    e.wanted = value;
    this.pump(key);
  }

  /** Whether an edit of this parameter is waiting for the pedal. @param {string} key */
  isPending(key) {
    const e = this.edits.get(key);
    return !!e && (e.inFlight || e.wanted !== undefined);
  }

  /** @param {string} key */
  pump(key) {
    const e = this.edits.get(key);
    const effect = this.effect;
    const client = this.conn.client;
    if (!e || e.inFlight || e.wanted === undefined || !effect || !client) return;
    const wait = e.lastSent + this.editIntervalMs - Date.now();
    if (wait > 0) {
      if (!e.timer) e.timer = setTimeout(() => { e.timer = null; this.pump(key); }, wait);
      return;
    }
    const value = e.wanted;
    e.wanted = undefined;
    e.inFlight = true;
    e.lastSent = Date.now();
    const token = this.loadToken;
    client.setParameter(effect.index, e.node, e.id, value)
      .then((reply) => {
        if (token !== this.loadToken || this.effect !== effect) return;
        const keys = applyValues(effect, reply.entries ?? []);
        // Even if unchanged, the page should show the pedal's value again.
        this.emit('values', keys.includes(key) ? keys : [...keys, key]);
      })
      .catch(async (err) => {
        if (token !== this.loadToken) return;
        await this.stateAfterRefusal(err);
        this.message(explainRefusal(err, this.state ?? null, 'change this parameter'));
        this.emit('values', [key]);
      })
      .finally(() => {
        e.inFlight = false;
        if (this.edits.get(key) !== e) return;
        if (e.wanted !== undefined) this.pump(key);
        else this.edits.delete(key);
      });
  }

  cancelEdits() {
    for (const e of this.edits.values()) if (e.timer) clearTimeout(e.timer);
    this.edits.clear();
  }

  // ------------------------------------------------------------ actions

  /**
   * Sends a request that replies with STATE, and applies the reply.
   * @param {(client: import('../link/client.js').PedalClient) => Promise<Message>} send
   * @param {string} action For messages
   * @param {boolean} [allowed] Whether it is worth sending now
   */
  async act(send, action, allowed = this.canAct) {
    const client = this.conn.client;
    if (!client || !allowed) return false;
    this.message(null);
    try {
      this.applyState(await send(client));
      return true;
    } catch (err) {
      await this.stateAfterRefusal(err);
      this.message(explainRefusal(err, this.state ?? null, action));
      return false;
    }
  }

  /**
   * After a BAD_STATE, reads STATE so the reason can be named: the refusal
   * can arrive before the STATE notification that says the sound menu
   * opened. Errors reading it are ignored.
   * @param {unknown} err
   */
  async stateAfterRefusal(err) {
    const client = this.conn.client;
    if (!client || !(err instanceof PedalError) || err.code !== ErrorCode.BAD_STATE) return;
    try {
      this.applyState(await client.getState());
    } catch {
      // The message then says less
    }
  }

  /**
   * Plays a sound (SELECT_SOUND). Unsaved edits to the current sound are lost.
   * @param {number} index Position in the list, from 0
   */
  selectSound(index) {
    const count = this.state?.soundCount ?? 0;
    if (!Number.isInteger(index) || index < 0 || index >= count) return Promise.resolve(false);
    return this.act((c) => c.selectSound(index), 'change the sound');
  }

  /** @param {boolean} bypassed */
  setBypass(bypassed) {
    return this.act((c) => c.setBypass(bypassed), bypassed ? 'bypass the effect' : 'turn the effect on');
  }

  /**
   * What one of the pedal's functions is doing and can do now.
   * @param {number} fn A PedalFunction
   */
  functionView(fn) {
    const view = functionView(this.state, fn);
    return { ...view, allowed: view.allowed && this.live && !!this.features?.supported };
  }

  /**
   * Turns the tuner, metronome or expression volume on or off, as its
   * footswitch hold does. Only the tuner can be changed in the tuner.
   * @param {number} fn A PedalFunction @param {boolean} on
   */
  setFunction(fn, on) {
    const what = fn === PedalFunction.TUNER ? (on ? 'open the tuner' : 'leave the tuner')
      : `turn ${fn === PedalFunction.METRONOME ? 'the metronome' : 'expression volume'} ${on ? 'on' : 'off'}`;
    return this.act((c) => c.setFunction(fn, on), what, this.functionView(fn).allowed);
  }

  /** Reads everything again. */
  refresh() {
    return this.load();
  }
}
