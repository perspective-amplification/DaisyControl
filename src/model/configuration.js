// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { PedalError, TimeoutError } from '../link/client.js';
import { getConfiguration, getCosts, putConfiguration } from '../link/paging.js';
import { ChainNodeKind, ConfigSource, CostTable, ErrorCode, NONE_U8 } from '../link/protocol.js';
import { DecodeError } from '../link/bytes.js';
import { decodeConfiguration } from '../link/records.js';

/** @typedef {import('../link/messages.js').Message} Message */
/** @typedef {import('../link/records.js').Configuration} Configuration */
/** @typedef {import('./connection.js').Connection} Connection */
/** @typedef {import('./session.js').PedalSession} PedalSession */

/** How many times the configuration is read again when the sound list changes while it is read. */
export const CONFIGURATION_ATTEMPTS = 3;

/** Per mille figure meaning "not measured" in COSTS. */
export const NOT_MEASURED = 0xffff;

/**
 * Where the running configuration came from (CONFIGURATION's source), in
 * plain words.
 * @param {number} source
 */
export function sourceText(source) {
  switch (source) {
    case ConfigSource.BUILT_IN: return 'The built-in configuration: none is stored.';
    case ConfigSource.STORED: return 'The stored configuration.';
    case ConfigSource.BUILT_IN_FALLBACK:
      return 'The built-in configuration, because no stored configuration could be built. The log at startup says why.';
    case ConfigSource.PREVIOUS:
      return 'The configuration stored before the newest, because the newest could not be built. The log at startup says why.';
    default: return `Unknown (source ${source}).`;
  }
}

/** Whether a source means the pedal fell back from what was stored. @param {number} source */
export const isFallback = (source) => source === ConfigSource.BUILT_IN_FALLBACK || source === ConfigSource.PREVIOUS;

/**
 * The effect type keys a configuration entry uses: its own key for a single
 * effect, or each effect node's key for a chain.
 * @param {import('../link/records.js').ConfigEntry} e
 */
export function entryTypes(e) {
  return entryEffects(e).map((x) => x.key);
}

/** @typedef {{ key: string, mono: boolean }} EntryEffect An effect, and whether it runs one channel, inside a split */

/** @param {import('../link/records.js').ConfigEntry} e @returns {EntryEffect[]} */
function entryEffects(e) {
  return e.kind === 'effect' ? [{ key: e.key, mono: false }] : chainEffects(e.chain);
}

/**
 * A chain record's effects in pre-order.
 * @param {import('../link/records.js').ChainRecord} chain @returns {EntryEffect[]}
 */
export function chainEffects(chain) {
  /** Whether each node is inside a split. @type {boolean[]} */
  const inside = [];
  /** @type {EntryEffect[]} */
  const out = [];
  chain.nodes.forEach((n, i) => {
    const parent = n.parent < i ? chain.nodes[n.parent] : undefined; // from a file or the pedal, so unchecked
    inside.push(parent !== undefined && (parent.kind === ChainNodeKind.SPLIT || inside[n.parent]));
    if (n.kind === ChainNodeKind.EFFECT) out.push({ key: n.key ?? '', mono: inside[i] });
  });
  return out;
}

/**
 * @typedef {object} TypeCost
 * @property {string} key
 * @property {number} limit Instances the pool holds; 255 none
 * @property {number} used
 * @property {number} heap
 * @property {number} external
 * @property {number} defaultCost Per mille
 * @property {number} maxCost Per mille
 * @property {number} monoDefaultCost Per mille, on one channel, as inside a split
 * @property {number} monoMaxCost Per mille, on one channel
 */

/**
 * @typedef {object} FileCheck
 * @property {Configuration | null} configuration
 * @property {string[]} problems The file is not sent while there are any
 * @property {string[]} warnings Estimates; the pedal decides
 */

/**
 * Checks a configuration file before it is sent, against what the pedal
 * reports (LIMITS and the effect type costs). These are advice: the pedal
 * checks again when it stores the configuration, and heap and CPU are known
 * only once it is built.
 * @param {Uint8Array} bytes
 * @param {{ limits: Message | null, types: TypeCost[] | null }} pedal
 * @returns {FileCheck}
 */
export function checkConfigurationFile(bytes, pedal) {
  /** @type {Configuration} */
  let cfg;
  try {
    cfg = decodeConfiguration(bytes);
  } catch (err) {
    if (!(err instanceof DecodeError) && !(err instanceof RangeError)) throw err;
    return { configuration: null, problems: [`This is not a configuration file this app can read: ${err.message}.`], warnings: [] };
  }
  const problems = [];
  const warnings = [];
  const { limits, types } = pedal;
  if (cfg.chains.length === 0) problems.push('It has no chains.');
  if (limits) {
    if (bytes.length > limits.maxConfigurationBytes) {
      problems.push(`It is ${bytes.length} bytes; the pedal stores at most ${limits.maxConfigurationBytes}.`);
    }
    if (cfg.chains.length > limits.maxChains) problems.push(`It has ${cfg.chains.length} chains; the pedal takes at most ${limits.maxChains}.`);
    if (cfg.sounds.length > limits.maxSounds) problems.push(`It has ${cfg.sounds.length} sounds; the pedal takes at most ${limits.maxSounds}.`);
    for (const e of cfg.chains) {
      if (e.kind !== 'chain') continue;
      if (e.chain.nodes.length > limits.maxNodes) {
        problems.push(`Chain ${e.key} has ${e.chain.nodes.length} nodes; the pedal takes at most ${limits.maxNodes}.`);
      }
      if (e.chain.mappings.length > limits.maxMappings) {
        problems.push(`Chain ${e.key} has ${e.chain.mappings.length} mappings; the pedal takes at most ${limits.maxMappings}.`);
      }
    }
    cfg.sounds.forEach((s, i) => {
      if (s.values.length > limits.maxValues) {
        problems.push(`Sound ${i + 1} (${s.name}) has ${s.values.length} values; the pedal takes at most ${limits.maxValues}.`);
      }
    });
  }
  if (types) {
    const byKey = new Map(types.map((t) => [t.key, t]));
    /** @type {Map<string, number>} */
    const uses = new Map();
    const unknown = new Set();
    for (const e of cfg.chains) {
      for (const k of entryTypes(e)) {
        if (!byKey.has(k)) unknown.add(k);
        uses.set(k, (uses.get(k) ?? 0) + 1);
      }
    }
    for (const k of unknown) problems.push(`This firmware has no effect ${k}.`);
    for (const [k, n] of uses) {
      const t = byKey.get(k);
      if (t && t.limit !== NONE_U8 && n > t.limit) problems.push(`It uses ${k} ${n} times; the pedal has room for ${t.limit}.`);
    }
    if (limits && !unknown.size) {
      for (const e of cfg.chains) {
        const costs = entryEffects(e).map((x) => typeCost(/** @type {TypeCost} */ (byKey.get(x.key)), x.mono));
        if (costs.some((c) => c === NOT_MEASURED)) continue;
        const total = costs.reduce((a, b) => a + b, 0);
        if (total >= limits.refuse) {
          // A chain left out makes the pedal refuse the whole configuration
          // (DaisyFX docs/protocol.md, LIMITS). Chains measured on stereo
          // came out a few percent above the sum of their parts.
          warnings.push(`${e.key} may need about ${perMille(total)} of the processor, at or over the ${perMille(limits.refuse)} at which the pedal leaves out a chain. If it does, the pedal does not use this configuration at all, and goes back to the one it had. This is an estimate from its effect types; the pedal measures the chain when it builds it, and a chain usually measures a little more than its parts.`);
        } else if (total >= limits.warn) {
          warnings.push(`${e.key} may need about ${perMille(total)} of the processor; the pedal warns at ${perMille(limits.warn)}, and at ${perMille(limits.refuse)} does not use the configuration. This is an estimate from its effect types, and a chain usually measures a little more than its parts.`);
        }
      }
    }
  }
  return { configuration: cfg, problems, warnings };
}

/**
 * The figure the pedal compares with its warn and refuse levels: the larger
 * of the cost at defaults and at maximum (protocol version 12, LIMITS), or
 * NOT_MEASURED if either is.
 * @param {{ defaultCost: number, maxCost: number }} c
 */
export function largerCost(c) {
  if (c.defaultCost === NOT_MEASURED || c.maxCost === NOT_MEASURED) return NOT_MEASURED;
  return Math.max(c.defaultCost, c.maxCost);
}

/**
 * The figure for an effect type in a chain: its mono ones inside a split.
 * @param {TypeCost} t @param {boolean} mono
 */
export const typeCost = (t, mono) => largerCost(mono ? { defaultCost: t.monoDefaultCost, maxCost: t.monoMaxCost } : t);

/** A per mille figure as a percentage. @param {number} v */
export function perMille(v) {
  if (v === NOT_MEASURED) return 'not measured';
  return `${Number((v / 10).toFixed(1))}%`;
}

/** Bytes in plain words. @param {number} n */
export function bytesText(n) {
  if (n < 10 * 1024) return `${n} bytes`;
  return `${Number((n / 1024).toFixed(n < 100 * 1024 ? 1 : 0))} KB`;
}

/**
 * Plain-language reason an upload failed.
 * @param {unknown} err
 */
export function explainUploadError(err) {
  if (err instanceof PedalError) {
    if (err.code === ErrorCode.BAD_PAYLOAD) return 'The pedal refused the configuration. Its log says why. Nothing has changed.';
    if (err.code === ErrorCode.BAD_STATE) {
      return 'The pedal cannot take a configuration now: its tuner, settings or sound menu is open, or it is about to restart. Nothing has changed.';
    }
    if (err.code === ErrorCode.STORAGE_FAILED) return 'The pedal could not store the configuration. Nothing has changed.';
    if (err.code === ErrorCode.CHANGED) {
      return 'The pedal’s sounds changed while the question was open (a sound saved or moved on the pedal, perhaps), so it did not take the configuration, whose sounds would have replaced them. Nothing has changed. Upload again to be asked with the pedal’s sounds as they are now.';
    }
    return `The pedal refused the configuration (${err.codeName}).`;
  }
  if (err instanceof TimeoutError) {
    return 'The pedal did not answer while the configuration was sent. Check its log, and read the configuration again to see what it is running.';
  }
  return `Could not send the configuration: ${/** @type {Error} */ (err)?.message ?? err}`;
}

/**
 * Plain-language reason restoring the defaults failed.
 * @param {unknown} err
 */
export function explainRestoreError(err) {
  if (err instanceof PedalError) {
    if (err.code === ErrorCode.BAD_STATE) {
      return 'The pedal cannot restore its defaults now: its tuner, settings or sound menu is open, or it is about to restart. Nothing has changed.';
    }
    if (err.code === ErrorCode.STORAGE_FAILED) return 'The pedal could not write to its storage, so its defaults are not restored. Its log says more.';
    return `The pedal refused to restore its defaults (${err.codeName}).`;
  }
  if (err instanceof TimeoutError) {
    return 'The pedal did not answer when asked to restore its defaults. Check its log, and see above what it is running.';
  }
  return `Could not restore the defaults: ${/** @type {Error} */ (err)?.message ?? err}`;
}

/**
 * What the upload's confirmation says when the sounds the editor read may no
 * longer be the pedal's (protocol version 16), or null if there is nothing to
 * say. Only for a configuration with sounds, which replace the pedal's.
 * @param {number | 'lost' | null} readAt The list version the editor's sounds
 *   were read at; 'lost' if the pedal has disconnected since; null if they did
 *   not come from the pedal
 * @param {number} now The list version just read
 * @returns {string | null}
 */
export function soundsChangedText(readAt, now) {
  if (readAt === null || readAt === now) return null;
  const why = readAt === 'lost'
    ? 'The pedal has disconnected or restarted since the editor read its sounds, so this app cannot tell whether they have changed since.'
    : 'The pedal’s sounds have changed since the editor read them (a sound saved or moved on the pedal, perhaps).';
  return `${why} Replacing the configuration replaces them with the editor’s sounds, and a change made on the pedal is lost. To keep one, cancel and back up the pedal’s sounds first (Sounds, Back up to file).`;
}

/**
 * What identifies the chains a pedal is running, to tell later whether they
 * have changed: their keys, names and schema versions, and whether they are
 * the ones built into its firmware (then which version, as each may differ).
 * A chain whose values alone changed is not noticed.
 * @param {{ source: number } | null} running
 * @param {readonly { key: string, name: string, schemaVersion?: number }[] | null} effects
 * @param {string} firmware Its version
 * @returns {string | null} Null while it is not known
 */
export function pedalChainsMark(running, effects, firmware) {
  if (!running || !effects) return null;
  const builtIn = running.source === ConfigSource.BUILT_IN || running.source === ConfigSource.BUILT_IN_FALLBACK;
  return JSON.stringify([builtIn ? firmware : null, effects.map((e) => [e.key, e.name, e.schemaVersion ?? null])]);
}

/**
 * Whether the pedal still runs the chains the open configuration came from.
 * They change without the editor's doing: the defaults restored from another
 * page, another pedal connected, or its firmware updated. The pedal is looked
 * at once each time its configuration is read, by the identity of `running`.
 */
export class PedalChainsWatch {
  /** The pedal's chains when the configuration was read or sent; null if it was neither. @type {string | null} */
  #mark = null;
  /** @type {string | null} */
  #now = null;
  /** The last `running` looked at. @type {object | null} */
  #seen = null;
  /** Sent, and the pedal not back yet. */
  #sent = false;

  /** The open configuration is not the pedal's: a new one, or from a file. */
  forget() {
    this.#mark = null;
    this.#sent = false;
  }

  /** The open configuration was just read from the pedal. @param {object | null} running @param {string | null} mark */
  opened(running, mark) {
    this.#mark = this.#now = mark;
    this.#seen = running;
    this.#sent = false;
  }

  /** The pedal took the open configuration, and restarts. @param {object | null} running */
  sent(running) {
    this.#seen = running;
    this.#sent = true;
  }

  /** @param {object | null} running @param {string | null} mark */
  look(running, mark) {
    if (!running || mark === null || running === this.#seen) return;
    this.#seen = running;
    this.#now = mark;
    if (this.#sent) this.#mark = mark;
    this.#sent = false;
  }

  get changed() {
    return !this.#sent && this.#mark !== null && this.#now !== this.#mark;
  }
}

/** Said while the open configuration is no longer the pedal's. */
export const OUTDATED_TEXT = 'This is not what the pedal is running now. Its chains have changed since this configuration was read from it or uploaded: its defaults were restored, it was given another configuration or firmware, or this is another pedal. Uploading this one replaces the chains it has now.';

/** A file name for a configuration read from the pedal. @param {string} name @param {Date} [now] */
export function configurationFileName(name, now = new Date()) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const safe = name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'configuration';
  return `${safe}-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.bin`;
}

/**
 * The pedal's configuration (protocol version 11): where the running one came
 * from, its limits and costs, reading it to a file and replacing it. No DOM
 * code.
 *
 * - On each connection it reads the first page of the configuration (for its
 *   source and size), LIMITS and both COSTS tables.
 * - `read()` reads the whole record, again if the sound list changed meanwhile,
 *   and says which sound list version its sounds come from.
 * - `listVersion()` reads the sound list's version now, to read just before a
 *   confirmation (protocol version 16).
 * - `restoreDefaults()` deletes the stored sounds and configuration
 *   (RESTORE_DEFAULTS), and waits for the restart as `upload()` does.
 * - `upload()` replaces the configuration (PUT_CONFIGURATION), naming the
 *   sound list version its sounds replace. It changes the pedal: call it only
 *   after the user confirms. The pedal then restarts; this waits for the
 *   connection to come back and reports the source.
 *
 * Events: `change`, `message` ({ text, kind: 'problem' | 'notice' } | null).
 */
export class ConfigurationStore {
  /**
   * @param {Connection} conn
   * @param {PedalSession} session
   * @param {{ simulated?: (conn: Connection) => boolean, restartWaitMs?: number }} [options]
   *   simulated: whether to reconnect after the restart here (the demo pedal);
   *   a real pedal's port coming back is reconnected by the page
   */
  constructor(conn, session, options = {}) {
    this.conn = conn;
    this.session = session;
    this.simulated = options.simulated ?? (() => false);
    this.restartWaitMs = options.restartWaitMs ?? 30000;
    /** @type {{ source: number, total: number } | null} */
    this.running = null;
    /** @type {Message | null} */
    this.limits = null;
    /** @type {TypeCost[] | null} */
    this.types = null;
    /** @type {Message[] | null} Chain costs, in effect index order */
    this.chainCosts = null;
    /** @type {'idle' | 'reading' | 'uploading' | 'restarting'} */
    this.phase = 'idle';
    /** @type {string | null} */
    this.progress = null;
    /** Name of the configuration sent, while waiting for the pedal to build it. @type {string | null} */
    this.awaiting = null;
    /** Waiting for the restart after restoring the defaults, not an upload. */
    this.restoring = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this.restartTimer = null;
    this.token = 0;
    /** @type {Map<string, Set<(arg: any) => void>>} */
    this.listeners = new Map();

    session.on('change', ({ what }) => {
      if (what === 'effects') {
        if (session.effects) void this.load();
        else this.clearPedal();
      } else if (what === 'state' || what === 'live') {
        // Disconnected (not just lost): nothing to show.
        if (!session.live && !session.effects && !session.state) this.clearPedal();
        else this.emit('change');
      }
    });
    conn.on('state', ({ state }) => {
      if (state === 'lost' && this.phase === 'restarting' && this.simulated(conn)) {
        void conn.reconnect().catch(() => { /* reported by the connection */ });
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

  /** @param {string | null} text @param {'problem' | 'notice'} [kind] */
  message(text, kind = 'problem') {
    this.emit('message', text ? { text, kind } : null);
  }

  /** Whether the configuration can be read now. */
  get canRead() {
    return this.session.live && !!this.session.features?.supported && this.phase === 'idle';
  }

  /** Whether a configuration can be sent now: connected and playing, with the sound menu closed. */
  get canUpload() {
    return this.session.canAct && !this.session.state?.soundMenu && this.phase === 'idle';
  }

  /** Forgets what was read from the pedal (on disconnecting), unless waiting for it to restart. */
  clearPedal() {
    if (this.phase === 'restarting') return;
    this.token++;
    this.running = null;
    this.limits = null;
    this.types = null;
    this.chainCosts = null;
    this.phase = 'idle';
    this.progress = null;
    this.emit('change');
  }

  /** Reads the source, limits and costs, and reports an upload's outcome. */
  async load() {
    const client = this.conn.client;
    if (!client || !this.session.features?.supported) return;
    const token = ++this.token;
    try {
      const first = await client.getConfigurationPage(0);
      if (token !== this.token) return;
      this.running = { source: first.source, total: first.total };
      this.reportRestart();
      this.emit('change');
      await this.loadCosts(token);
    } catch (err) {
      if (token !== this.token) return;
      this.reportRestart();
      this.message(`Could not read the pedal’s configuration: ${/** @type {Error} */ (err).message}`);
      this.emit('change');
    }
  }

  /** Reads LIMITS and both COSTS tables. @param {number} [token] */
  async loadCosts(token = this.token) {
    const client = this.conn.client;
    if (!client) return;
    const limits = await client.getLimits();
    const types = /** @type {TypeCost[]} */ (/** @type {unknown} */ (await getCosts(client, CostTable.EFFECT_TYPES)));
    const chains = await getCosts(client, CostTable.CHAINS);
    if (token !== this.token) return;
    this.limits = limits;
    this.types = types;
    this.chainCosts = chains;
    this.emit('change');
  }

  /** Reads LIMITS and the costs again (the Refresh button). */
  async refreshCosts() {
    if (!this.canRead) return;
    try {
      await this.loadCosts();
    } catch (err) {
      this.message(`Could not read the pedal’s limits: ${/** @type {Error} */ (err).message}`);
    }
  }

  /** After an upload, says what the pedal built once it is back. */
  reportRestart() {
    if (this.phase !== 'restarting') return;
    const name = this.awaiting;
    const restoring = this.restoring;
    this.phase = 'idle';
    this.progress = null;
    this.awaiting = null;
    this.restoring = false;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const source = this.running?.source;
    if (restoring && source === ConfigSource.BUILT_IN) {
      this.message('The pedal restarted with the chains and sounds built into its firmware.', 'notice');
    } else if (restoring && source !== undefined) {
      this.message('The pedal restarted, but is still running a stored configuration. Its log at startup may say why.');
    } else if (source === ConfigSource.STORED) {
      this.message(`The pedal restarted and is running the configuration “${name}”.`, 'notice');
    } else if (source === undefined) {
      this.message('The pedal restarted, but this app could not read which configuration it is running.');
    } else {
      const running = source === ConfigSource.PREVIOUS ? 'the configuration stored before it'
        : source === ConfigSource.BUILT_IN_FALLBACK || source === ConfigSource.BUILT_IN ? 'the built-in configuration'
          : `a configuration this app does not know (source ${source})`;
      this.message(`The pedal restarted, but could not build “${name}”, so it is running ${running}. Its log at startup says why.`);
    }
  }

  /**
   * Reads the whole running configuration. The record holds the current sound
   * list, so if the list changes while it is read (its list version moves),
   * it is read again, up to CONFIGURATION_ATTEMPTS times. `listVersion` is the
   * sound list version the record's sounds come from.
   * @returns {Promise<{ bytes: Uint8Array, configuration: Configuration, source: number, listVersion: number } | null>}
   */
  async read() {
    const client = this.conn.client;
    if (!client || !this.canRead) return null;
    const token = this.token;
    this.phase = 'reading';
    this.message(null);
    this.emit('change');
    try {
      for (let attempt = 1; ; attempt++) {
        const before = (await client.getSoundsPage(0)).listVersion;
        const got = await getConfiguration(client);
        const after = (await client.getSoundsPage(0)).listVersion;
        if (before === after) {
          if (token === this.token) this.running = { source: got.source, total: got.bytes.length };
          return { ...got, listVersion: after };
        }
        if (attempt >= CONFIGURATION_ATTEMPTS) throw new Error('the sound list kept changing while it was read');
      }
    } catch (err) {
      if (token === this.token) this.message(`Could not read the pedal’s configuration: ${/** @type {Error} */ (err).message}`);
      return null;
    } finally {
      if (token === this.token && this.phase === 'reading') this.phase = 'idle';
      this.emit('change');
    }
  }

  /**
   * The pedal's sound list version now, read just before a confirmation so
   * that the pedal refuses the upload if the list changes while the question
   * is open. Null, with a message, if it cannot be read.
   * @returns {Promise<number | null>}
   */
  async listVersion() {
    const client = this.conn.client;
    if (!client) return null;
    try {
      return (await client.getSoundsPage(0)).listVersion;
    } catch (err) {
      this.message(`Could not read the pedal’s sound list: ${/** @type {Error} */ (err).message}. Nothing has been sent.`);
      return null;
    }
  }

  /**
   * Replaces the pedal's configuration. Changes the pedal: call only after
   * the user confirms. Resolves once the record is stored (the pedal then
   * restarts); the outcome of the restart arrives as a message. If the
   * configuration has sounds and the pedal's sound list is no longer at
   * `listVersion`, the pedal refuses it (CHANGED) and nothing changes.
   * @param {Uint8Array} bytes
   * @param {string} name The configuration's name, to report
   * @param {number} listVersion The sound list version its sounds replace, from `listVersion()`
   * @returns {Promise<boolean>} Whether the pedal stored it
   */
  async upload(bytes, name, listVersion) {
    const client = this.conn.client;
    if (!client || !this.canUpload) return false;
    this.phase = 'uploading';
    this.progress = 'Sending the configuration: 0%';
    this.message(null);
    this.emit('change');
    this.conn.expectRestart('The pedal is restarting to build the new configuration.');
    try {
      await putConfiguration(client, bytes, listVersion, (sent, total) => {
        this.progress = `Sending the configuration: ${Math.round((sent / total) * 100)}%`;
        this.emit('change');
      });
    } catch (err) {
      this.conn.expectRestart(null);
      this.phase = 'idle';
      this.progress = null;
      this.message(explainUploadError(err));
      this.emit('change');
      return false;
    }
    this.awaiting = name;
    this.waitForRestart('Stored. Waiting for the pedal to restart and build it…',
      'The pedal stored the configuration but has not reconnected. Connect to it to see what it is running.');
    return true;
  }

  /**
   * Deletes the pedal's stored sounds and configuration, so it restarts with
   * the ones built into its firmware. Changes the pedal: call only after the
   * user confirms. The outcome of the restart arrives as a message.
   * @returns {Promise<boolean>} Whether the pedal accepted it
   */
  async restoreDefaults() {
    const client = this.conn.client;
    if (!client || !this.canUpload) return false;
    this.phase = 'uploading';
    this.progress = 'Restoring the defaults…';
    this.message(null);
    this.emit('change');
    this.conn.expectRestart('The pedal is restarting with its defaults.');
    try {
      await client.restoreDefaults();
    } catch (err) {
      this.conn.expectRestart(null);
      this.phase = 'idle';
      this.progress = null;
      this.message(explainRestoreError(err));
      this.emit('change');
      return false;
    }
    this.restoring = true;
    this.waitForRestart('Defaults restored. Waiting for the pedal to restart…',
      'The pedal restored its defaults but has not reconnected. Connect to it to see what it is running.');
    return true;
  }

  /**
   * The pedal is about to restart: waits for it to come back, which
   * reportRestart() reports, or says that it has not.
   * @param {string} progress @param {string} gone
   */
  waitForRestart(progress, gone) {
    this.phase = 'restarting';
    this.progress = progress;
    this.restartTimer = setTimeout(() => {
      if (this.phase !== 'restarting') return;
      this.phase = 'idle';
      this.progress = null;
      this.awaiting = null;
      this.restoring = false;
      this.restartTimer = null;
      this.message(gone);
      this.emit('change');
    }, this.restartWaitMs);
    this.emit('change');
  }
}

/**
 * Where a CPU figure stands against the pedal's thresholds.
 * @param {number} v Per mille
 * @param {Message} limits
 * @returns {'ok' | 'warn' | 'refuse' | 'unmeasured'}
 */
export function cpuLevel(v, limits) {
  if (v === NOT_MEASURED) return 'unmeasured';
  if (v >= limits.refuse) return 'refuse';
  if (v >= limits.warn) return 'warn';
  return 'ok';
}

/**
 * What the keep level adds to the limits text (version 18): the refuse level
 * is for the first startup after an upload. Empty for a pedal without it.
 * @param {Message} limits
 */
function keepText(limits) {
  if (limits.keep === null || limits.keep === undefined) return '';
  return ` That is when it first builds an upload. On later startups it keeps a configuration it has accepted, and leaves a chain out only at ${perMille(limits.keep)}, as a chain's measurement varies a little from one startup to the next.`;
}

/**
 * Lines summarising LIMITS.
 * @param {Message} limits
 * @returns {string[]}
 */
export function limitsLines(limits) {
  const spare = limits.heapFree - limits.heapReserve;
  return [
    `Heap free: ${bytesText(limits.heapFree)}, of which ${spare > 0 ? bytesText(spare) : 'none'} is above the ${bytesText(limits.heapReserve)} the pedal keeps in reserve.`,
    `Processor: each chain runs on its own. The pedal compares the larger of a chain's two figures with its levels: it warns about a chain at ${perMille(limits.warn)} of an audio block (${limits.blockMicros} µs) and leaves one out at ${perMille(limits.refuse)}, in which case it does not use that configuration and goes back to the one it had.${keepText(limits)}`,
    `A configuration holds at most ${limits.maxChains} chains and ${limits.maxSounds} sounds, in at most ${bytesText(limits.maxConfigurationBytes)}; a chain at most ${limits.maxNodes} nodes and ${limits.maxMappings} mappings; a sound at most ${limits.maxValues} values.`,
  ];
}

/**
 * Rows for the chains' costs, named from the effect list.
 * @param {Message[]} costs Table 1, in effect index order
 * @param {{ index: number, name: string, key: string }[]} effects
 * @param {Message} limits
 */
export function chainCostRows(costs, effects, limits) {
  return costs.map((c, i) => {
    const e = effects.find((x) => x.index === i);
    const measured = cpuLevel(largerCost(c), limits);
    const level = measured === 'unmeasured' ? 'ok' : measured;
    // Version 18: a running chain over refuse was kept on a later startup
    const kept = level === 'refuse' && limits.keep !== null && limits.keep !== undefined && largerCost(c) < limits.keep;
    return {
      name: e ? (e.name || e.key) : `Effect ${i + 1}`,
      defaultCost: perMille(c.defaultCost),
      maxCost: perMille(c.maxCost),
      heap: bytesText(c.heap),
      external: bytesText(c.external),
      level,
      note: kept ? `Over the ${perMille(limits.refuse)} the pedal checks an upload against, and kept as the configuration was accepted; uploading it again would leave it out`
        : level === 'refuse' ? 'At or over the level at which the pedal leaves a chain out'
        : level === 'warn' ? 'At or over the level at which the pedal warns' : '',
    };
  });
}

/**
 * Rows for the effect types: how many the running configuration uses
 * against what their pools hold, and what one costs, in stereo and on one
 * side of a split.
 * @param {TypeCost[]} types
 */
export function typeCostRows(types) {
  return types.map((t) => ({
    key: t.key,
    use: t.limit === NONE_U8 ? `${t.used}` : `${t.used} of ${t.limit}`,
    defaultCost: perMille(t.defaultCost),
    maxCost: perMille(t.maxCost),
    monoCost: perMille(typeCost(t, true)),
    heap: bytesText(t.heap),
    external: bytesText(t.external),
    full: t.limit !== NONE_U8 && t.used >= t.limit,
  }));
}
