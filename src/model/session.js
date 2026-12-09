// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { PedalError, TimeoutError } from '../link/client.js';
import { describeEffect, listEffects } from '../link/paging.js';
import { ErrorCode, Mode, MsgType, NO_EFFECT, PRESET_SLOTS } from '../link/protocol.js';
import { applyValues, buildEffect, paramKey } from './effect.js';

/** @typedef {import('./connection.js').Connection} Connection */
/** @typedef {import('./effect.js').Effect} Effect */
/** @typedef {import('../link/messages.js').Message} Message */
/** @typedef {import('../link/messages.js').EffectListEntry} EffectListEntry */
/** @typedef {import('../link/messages.js').ValueEntry} ValueEntry */

/**
 * What the pedal is doing now, kept up to date while connected: its state
 * (mode, effect, preset slot, flags), the effect list, and the current effect
 * with its values. Built on Connection; no DOM code.
 *
 * - On connecting (and reconnecting) it reads the effect list, subscribes to
 *   notifications (protocol version 3 and later) and reads the current effect.
 * - A STATE with a new effect index reads that effect's description.
 *   VALUES_CHANGED for the current effect updates its values; ones that arrive
 *   while the description is being read are applied, in order, once it is read.
 * - Edits go to node 0 only. Each parameter has at most one SET_PARAMETER in
 *   flight, sent at most every `editIntervalMs`; while one is in flight only the
 *   latest wanted value is kept. The pedal's reply is the value shown.
 * - SELECT_EFFECT, SET_BYPASS and LOAD_PRESET are sent only when asked; a
 *   refusal is explained from the pedal's mode.
 *
 * Events: `change` ({ what: 'state' | 'effects' | 'effect' | 'loading' | 'live' }),
 * `values` (string[] of changed parameter keys), `message` (string | null: a
 * refusal or problem to show the user).
 * @typedef {'change' | 'values' | 'message'} SessionEvent
 */

/** @type {Record<number, string>} */
export const MODE_NAMES = { [Mode.EFFECT]: 'Effect', [Mode.PRESET]: 'Preset', [Mode.TUNER]: 'Tuner', [Mode.SETTINGS]: 'Settings' };

/** @param {number} mode */
export function modeName(mode) {
  return MODE_NAMES[mode] ?? `Mode ${mode}`;
}

/**
 * Plain-language reason a request failed, given the pedal's mode.
 * @param {unknown} err
 * @param {number | null} mode
 * @param {string} action What was being done, for example 'change the effect'
 */
export function explainRefusal(err, mode, action) {
  if (err instanceof PedalError) {
    if (err.code === ErrorCode.BAD_STATE) {
      if (mode === Mode.TUNER) return `The pedal is in tuner mode, so it cannot ${action} now.`;
      if (mode === Mode.SETTINGS) return `The pedal is in its settings, so it cannot ${action} now.`;
      if (mode === Mode.PRESET && action === 'change this parameter') {
        return 'The pedal is in preset mode. Parameters can be changed in effect mode.';
      }
      return `The pedal cannot ${action} in its current mode (for example while its preset edit menu is open).`;
    }
    if (err.code === ErrorCode.NOT_SUPPORTED) return `The pedal cannot ${action}: not supported.`;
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
    /** @type {EffectListEntry[] | null} */
    this.effects = null;
    /** @type {Effect | null} */
    this.effect = null;
    /** Effect index whose description is being read, or null. @type {number | null} */
    this.loadingIndex = null;
    /** VALUES_CHANGED received while loading. @type {Message[]} */
    this.queued = [];
    /** Whether the data is live (connected) rather than left over. */
    this.live = false;
    this.loadToken = 0;
    /** @type {Map<string, { wanted: number | undefined, inFlight: boolean, lastSent: number, timer: ReturnType<typeof setTimeout> | null }>} */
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

  /** Whether parameters can be edited now. */
  get canEdit() {
    return this.live && !!this.features?.editing && this.state?.mode === Mode.EFFECT
      && !!this.effect && this.loadingIndex === null;
  }

  /** Whether effect, bypass and preset actions are allowed in the pedal's mode. */
  get canAct() {
    const mode = this.state?.mode;
    return this.live && !!this.features?.editing && (mode === Mode.EFFECT || mode === Mode.PRESET);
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
    this.effects = null;
    this.effect = null;
    this.loadingIndex = null;
    this.queued = [];
    this.changed('live');
    this.changed('effect');
  }

  /** Reads everything again: effect list, state and current effect. */
  async load() {
    const client = this.conn.client;
    const features = this.features;
    const token = ++this.loadToken;
    this.message(null);
    if (!client || !features?.effects) {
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
      // Subscribing replies with STATE; on version 2 there is no SUBSCRIBE.
      const state = features.editing ? await client.subscribe(true) : await client.getState();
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
    this.state = state;
    this.changed('state');
    const target = state.effectIndex;
    const current = this.loadingIndex ?? this.effect?.index ?? NO_EFFECT;
    if (forceLoad || target !== current) void this.loadEffect(target);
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
    } catch (err) {
      if (token !== this.loadToken) return;
      this.loadingIndex = null;
      this.effect = null;
      this.changed('effect');
      this.message(`Could not read effect ${index + 1} from the pedal: ${/** @type {Error} */ (err).message}`);
    }
  }

  /** @param {Message} m */
  onNotification(m) {
    if (!this.live) return;
    if (m.type === MsgType.STATE) {
      this.applyState(m);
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
   * Asks the pedal to set a parameter of node 0. Rapid calls (a slider being
   * dragged) are merged: only the latest value is sent once the previous one
   * is answered.
   * @param {number} id
   * @param {number} value
   */
  setParameter(id, value) {
    if (!this.canEdit || !this.effect) return;
    const key = paramKey(0, id);
    if (!this.effect.params.get(key)?.editable) return;
    let e = this.edits.get(key);
    if (!e) this.edits.set(key, (e = { wanted: undefined, inFlight: false, lastSent: 0, timer: null }));
    e.wanted = value;
    this.pump(id);
  }

  /** Whether an edit of this parameter is waiting for the pedal. @param {string} key */
  isPending(key) {
    const e = this.edits.get(key);
    return !!e && (e.inFlight || e.wanted !== undefined);
  }

  /** @param {number} id */
  pump(id) {
    const key = paramKey(0, id);
    const e = this.edits.get(key);
    const effect = this.effect;
    const client = this.conn.client;
    if (!e || e.inFlight || e.wanted === undefined || !effect || !client) return;
    const wait = e.lastSent + this.editIntervalMs - Date.now();
    if (wait > 0) {
      if (!e.timer) e.timer = setTimeout(() => { e.timer = null; this.pump(id); }, wait);
      return;
    }
    const value = e.wanted;
    e.wanted = undefined;
    e.inFlight = true;
    e.lastSent = Date.now();
    const token = this.loadToken;
    client.setParameter(effect.index, 0, id, value)
      .then((reply) => {
        if (token !== this.loadToken || this.effect !== effect) return;
        const keys = applyValues(effect, reply.entries ?? []);
        // Even if unchanged, the page should show the pedal's value again.
        this.emit('values', keys.includes(key) ? keys : [...keys, key]);
      })
      .catch((err) => {
        if (token !== this.loadToken) return;
        this.message(explainRefusal(err, this.state?.mode ?? null, 'change this parameter'));
        this.emit('values', [key]);
      })
      .finally(() => {
        e.inFlight = false;
        if (this.edits.get(key) !== e) return;
        if (e.wanted !== undefined) this.pump(id);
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
   */
  async act(send, action) {
    const client = this.conn.client;
    if (!client || !this.canAct) return false;
    this.message(null);
    try {
      this.applyState(await send(client));
      return true;
    } catch (err) {
      this.message(explainRefusal(err, this.state?.mode ?? null, action));
      return false;
    }
  }

  /** @param {number} index */
  selectEffect(index) {
    return this.act((c) => c.selectEffect(index), 'change the effect');
  }

  /** @param {boolean} bypassed */
  setBypass(bypassed) {
    return this.act((c) => c.setBypass(bypassed), bypassed ? 'bypass the effect' : 'turn the effect on');
  }

  /** @param {number} slot From 0 */
  loadPreset(slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= PRESET_SLOTS) return Promise.resolve(false);
    return this.act((c) => c.loadPreset(slot), 'load the preset');
  }

  /** Reads everything again; for pedals without notifications (protocol version 2). */
  refresh() {
    return this.load();
  }
}
