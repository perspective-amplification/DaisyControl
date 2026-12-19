// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { DEFAULT_TIMEOUT_MS, PedalClient, PedalError, TimeoutError } from '../link/client.js';
import { APP_PROTOCOL_VERSION, Bootloader, LogLevel, MsgType, OLDEST_PROTOCOL_VERSION, Platform } from '../link/protocol.js';

/** @typedef {import('../link/messages.js').Message} Message */
/** @typedef {import('../transport/transport.js').Transport} Transport */

/**
 * The connection to one pedal, independent of the page: opens the transport,
 * sends HELLO and SET_LOG_LEVEL, checks the pedal is alive with PING, and
 * reports the pedal going away. It sends nothing that changes or erases
 * anything on the pedal.
 *
 * States:
 * - `disconnected`: not connected (at the start, after Disconnect, or after a
 *   failed attempt, with a message saying why)
 * - `connecting`: opening the port and waiting for INFO
 * - `connected`: INFO received
 * - `unresponsive`: connected, but the pedal has missed pings
 * - `lost`: the port went away without the user disconnecting
 *
 * @typedef {'disconnected' | 'connecting' | 'connected' | 'unresponsive' | 'lost'} ConnectionState
 */

/**
 * What a connection is made over: a transport, and anything to release with it.
 * @typedef {object} Link
 * @property {Transport} transport Not yet open
 * @property {() => void} [dispose] Called after the transport closes
 */

/**
 * A log entry for the log panel: from the pedal (LOG) or from the app itself.
 * @typedef {object} LogEntry
 * @property {'pedal' | 'app'} source
 * @property {number} level 0 error, 1 warning, 2 info, 3 debug
 * @property {number | null} time Milliseconds since the pedal started; null for the app
 * @property {number} dropped Messages the pedal lost just before this one
 * @property {string} text
 */

/**
 * Events: `state` ({ state, message }), `info` (INFO with features),
 * `log` (LogEntry), `notification` (STATE or VALUES_CHANGED).
 * @typedef {'state' | 'info' | 'log' | 'notification'} ConnectionEvent
 */

/** @type {Record<number, string>} */
const PLATFORM_NAMES = { [Platform.UNKNOWN]: 'Unknown', [Platform.STEREO]: 'Stereo', [Platform.AMP]: 'Amp' };

/** @type {Record<number, string>} */
const BOOTLOADER_NAMES = {
  [Bootloader.NONE]: 'None',
  [Bootloader.BEFORE_V6]: 'Daisy bootloader before v6',
  [Bootloader.V6_0]: 'Daisy bootloader v6.0',
  [Bootloader.V6_1_OR_LATER]: 'Daisy bootloader v6.1 or later',
};

/** @param {number} platform */
export function platformName(platform) {
  return PLATFORM_NAMES[platform] ?? `Unknown (${platform})`;
}

/** @param {number} bootloader */
export function bootloaderName(bootloader) {
  return BOOTLOADER_NAMES[bootloader] ?? `Unknown (${bootloader})`;
}

/**
 * How long to wait for INFO before sending HELLO again, as the protocol
 * document suggests (2 seconds).
 */
export const HELLO_TIMEOUT_MS = 2000;

/** How long to keep sending HELLO before giving up on a connection. */
export const HELLO_PATIENCE_MS = 10000;

/**
 * Whether the app works with the pedal's protocol version, and what to tell
 * the user: `text` if not (shown with the connection's state), `note` if it
 * works but the firmware is newer than the app knows (the firmware details
 * and the log; the owner chose no banner). A pedal the app does not work
 * with can still be updated.
 * @param {{ protocolVersion: number, features: import('../link/protocol.js').Features }} info
 * @returns {{ supported: boolean, text: string | null, note: string | null }}
 */
export function describeVersion(info) {
  const v = info.protocolVersion;
  const f = info.features;
  const only = 'Until then only the firmware details, the log and firmware update are available.';
  if (f.appTooOld) {
    return {
      supported: false,
      note: null,
      text: `This pedal's firmware needs a newer DaisyControl: it works with apps for protocol version ${f.oldestAppVersion} or later, and this app is for version ${APP_PROTOCOL_VERSION}. Use the latest version of DaisyControl (reload the page, or reopen the installed app). ${only}`,
    };
  }
  if (f.older) {
    return {
      supported: false,
      note: null,
      text: `This pedal's firmware uses protocol version ${v}, and this app needs version ${OLDEST_PROTOCOL_VERSION} or later. Update the firmware on the Settings and firmware tab. ${only}`,
    };
  }
  if (f.newer) {
    return {
      supported: true,
      text: null,
      note: `This pedal's firmware uses protocol version ${v}, newer than this app knows (version ${APP_PROTOCOL_VERSION}): everything here works, and anything added since needs the latest DaisyControl.`,
    };
  }
  return { supported: true, text: null, note: null };
}

/**
 * Plain-language reason for a failed connection.
 * @param {unknown} err
 */
export function explainError(err) {
  if (err instanceof TimeoutError) {
    return 'The pedal did not answer. Check that it is a Daisy pedal whose firmware speaks the DaisyFX control protocol, and try again.';
  }
  if (err instanceof PedalError) return `The pedal refused: ${err.codeName}.`;
  const e = /** @type {{ name?: string, message?: string }} */ (err ?? {});
  // WebUSB: which step failed, with the browser's own words (web-usb.js)
  if (e.name === 'UsbStepError' && e.message) return e.message;
  if (e.name === 'NetworkError' || e.name === 'InvalidStateError') {
    const said = e.message ? ` The browser said: ${e.message}` : '';
    return `Could not open the port. It may be in use by another program or browser tab.${said}`;
  }
  return e.message ? `Could not connect: ${e.message}` : 'Could not connect.';
}

export class Connection {
  /**
   * @param {object} [options]
   * @param {number} [options.heartbeatMs] Interval between pings; default 2000
   * @param {number} [options.missedPingsLimit] Missed pings before `unresponsive`; default 2
   * @param {number} [options.timeoutMs] Reply timeout; default DEFAULT_TIMEOUT_MS
   * @param {number} [options.helloTimeoutMs] Time to wait for INFO before sending HELLO again; default HELLO_TIMEOUT_MS
   * @param {number} [options.logLevel] Initial log level; default info
   */
  constructor(options = {}) {
    this.heartbeatMs = options.heartbeatMs ?? 2000;
    this.missedPingsLimit = options.missedPingsLimit ?? 2;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
    this.logLevel = options.logLevel ?? LogLevel.INFO;
    /** @type {ConnectionState} */
    this.state = 'disconnected';
    /** Explanation of the current state, if any. @type {string | null} */
    this.message = null;
    /** What the connection is over, for the page: 'serial' or 'demo'. @type {string | null} */
    this.kind = null;
    /** @type {(Message & { features: import('../link/protocol.js').Features }) | null} */
    this.info = null;
    /** @type {PedalClient | null} */
    this.client = null;
    /** @type {Link | null} */
    this.link = null;
    /** @type {(() => Link | Promise<Link>) | null} */
    this.factory = null;
    /** Increases on every open and close, so events from an old link are ignored. */
    this.generation = 0;
    /** @type {ReturnType<typeof setInterval> | null} */
    this.heartbeat = null;
    this.missed = 0;
    this.pinging = false;
    /** Message for an expected restart (ENTER_BOOTLOADER), or null. @type {string | null} */
    this.restartMessage = null;
    /** @type {Map<ConnectionEvent, Set<(arg: any) => void>>} */
    this.listeners = new Map();
  }

  /**
   * @param {ConnectionEvent} event
   * @param {(arg: any) => void} fn
   * @returns {() => void} Removes the listener
   */
  on(event, fn) {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  /** @param {ConnectionEvent} event @param {any} arg */
  emit(event, arg) {
    for (const fn of this.listeners.get(event) ?? []) {
      try {
        fn(arg);
      } catch (err) {
        console.error(`DaisyControl: ${event} listener failed`, err);
      }
    }
  }

  /** @param {ConnectionState} state @param {string | null} [message] */
  setState(state, message = null) {
    this.state = state;
    this.message = message;
    this.emit('state', { state, message });
  }

  /** @param {number} level @param {string} text */
  appLog(level, text) {
    /** @type {LogEntry} */
    const entry = { source: 'app', level, time: null, dropped: 0, text };
    this.emit('log', entry);
  }

  get isConnected() {
    return this.state === 'connected' || this.state === 'unresponsive';
  }

  /**
   * Connects over the link the factory makes. The factory is kept, so
   * reconnect() can make a new link the same way.
   * @param {() => Link | Promise<Link>} factory
   * @param {string} kind 'serial' or 'demo'
   * @param {{ patienceMs?: number }} [options] How long to keep sending HELLO
   *   before giving up; a pedal that has just been plugged in is still
   *   starting and does not answer at first. Default HELLO_PATIENCE_MS.
   */
  async connect(factory, kind, options = {}) {
    if (this.state !== 'disconnected' && this.state !== 'lost') await this.close();
    this.factory = factory;
    this.kind = kind;
    return this.open(options.patienceMs ?? HELLO_PATIENCE_MS);
  }

  /**
   * Connects again the same way as last time, for example after the pedal came back.
   * @param {{ patienceMs?: number }} [options] As for connect()
   */
  async reconnect(options = {}) {
    if (!this.factory) throw new Error('nothing to reconnect to');
    if (this.state !== 'disconnected' && this.state !== 'lost') await this.close();
    return this.open(options.patienceMs ?? HELLO_PATIENCE_MS);
  }

  /** @param {number} patienceMs */
  async open(patienceMs) {
    const gen = ++this.generation;
    this.info = null;
    this.setState('connecting');
    try {
      const link = await /** @type {NonNullable<Connection['factory']>} */ (this.factory)();
      this.link = link;
      await link.transport.open();
      const client = new PedalClient(link.transport, { timeoutMs: this.timeoutMs });
      this.client = client;
      client.on('log', (m) => this.emit('log', {
        source: 'pedal', level: m.level, time: m.time, dropped: m.dropped, text: m.text,
      }));
      client.on('notification', (m) => this.emit('notification', m));
      client.on('pedalError', (m) => {
        this.appLog(LogLevel.WARNING, `The pedal could not read a message from the app (${m.codeName}).`);
      });
      client.on('frameError', (e) => this.appLog(LogLevel.WARNING, `Could not read a message from the pedal: ${e.message}`));
      client.on('close', ({ reason, error }) => this.handleClose(gen, reason, error));
      client.on('timeout', ({ type }) => this.onRequestTimeout(gen, type));

      await this.greet(gen, patienceMs);
      if (gen !== this.generation) return this.info;
      this.missed = 0;
      const info = /** @type {NonNullable<Connection['info']>} */ (this.info);
      const version = describeVersion(info);
      this.setState('connected', version.text);
      this.appLog(LogLevel.INFO, `Connected to ${info.firmwareName} ${info.firmwareVersion}.`);
      if (version.note) this.appLog(LogLevel.INFO, version.note);
      this.startHeartbeat(gen);
      return info;
    } catch (err) {
      if (gen === this.generation) {
        await this.close();
        this.setState('disconnected', explainError(err));
        this.appLog(LogLevel.ERROR, explainError(err));
      }
      throw err;
    }
  }

  /**
   * Sends HELLO and the chosen log level. Done on connecting, and again when
   * the pedal answers after missing pings, since it may then have treated the
   * app as gone.
   *
   * HELLO is sent again every `helloTimeoutMs` (2 s, as the protocol document
   * suggests) until `patienceMs` has passed: the serial port appears early in
   * the pedal's startup, and the pedal answers once startup has finished
   * (about 3 s seen on a stereo build of DaisyFX v0.4.0).
   * @param {number} gen
   * @param {number} [patienceMs]
   */
  async greet(gen, patienceMs = 0) {
    const client = /** @type {PedalClient} */ (this.client);
    const deadline = Date.now() + patienceMs;
    /** @type {Message & { features: import('../link/protocol.js').Features }} */
    let info;
    for (;;) {
      try {
        info = await client.hello({ timeoutMs: this.helloTimeoutMs });
        break;
      } catch (err) {
        if (gen !== this.generation) return;
        if (!(err instanceof TimeoutError) || Date.now() >= deadline) throw err;
        if (this.state === 'connecting' && !this.message) {
          this.setState('connecting', 'Waiting for the pedal to answer. It may still be starting.');
        }
      }
    }
    if (gen !== this.generation) return;
    this.info = info;
    this.emit('info', info);
    // The pedal goes back to the info level when it treats the app as gone,
    // so send the chosen level every time.
    try {
      await client.setLogLevel(this.logLevel);
    } catch (err) {
      if (err instanceof TimeoutError) throw err;
      this.appLog(LogLevel.WARNING, `Could not set the log level: ${/** @type {Error} */ (err).message}`);
    }
  }

  /** Disconnects at the user's request. */
  async disconnect() {
    const was = this.state;
    await this.close();
    this.info = null;
    this.setState('disconnected');
    if (was !== 'disconnected') this.appLog(LogLevel.INFO, 'Disconnected.');
  }

  /** Closes the link without reporting it as lost. */
  async close() {
    this.generation++;
    this.stopHeartbeat();
    const link = this.link;
    this.client = null;
    this.link = null;
    if (!link) return;
    try {
      await link.transport.close();
    } catch { /* already closed */ }
    link.dispose?.();
  }

  /**
   * @param {number} gen
   * @param {string} reason
   * @param {Error} [error]
   */
  handleClose(gen, reason, error) {
    if (gen !== this.generation) return; // closed on purpose
    this.generation++;
    this.stopHeartbeat();
    this.link?.dispose?.();
    this.client = null;
    this.link = null;
    const expected = this.restartMessage;
    this.restartMessage = null;
    if (expected) {
      // The pedal was asked to restart (ENTER_BOOTLOADER): not a failure.
      this.setState('lost', expected);
      this.appLog(LogLevel.INFO, expected);
      return;
    }
    const detail = error?.message ? `: ${error.message.replace(/\.+$/, '')}` : '';
    const message = reason === 'disconnected'
      ? 'The pedal was disconnected. It will reconnect when it is plugged back in.'
      : `The connection failed${detail}.`;
    this.setState('lost', message);
    this.appLog(LogLevel.WARNING, message);
  }

  /**
   * Says the pedal is about to restart on purpose, so the next closing of the
   * link is reported with this message rather than as a failure. Null cancels.
   * @param {string | null} message
   */
  expectRestart(message) {
    this.restartMessage = message;
  }

  /**
   * Chooses the log level and sends it if connected.
   * @param {number} level 0 error to 3 debug
   */
  async setLogLevel(level) {
    this.logLevel = level;
    if (!this.client || !this.isConnected) return;
    try {
      await this.client.setLogLevel(level);
    } catch (err) {
      this.appLog(LogLevel.WARNING, `Could not set the log level: ${/** @type {Error} */ (err).message}`);
    }
  }

  /**
   * A request got no reply in time. The protocol document says to send HELLO
   * and start again, so the connection greets the pedal again and reports
   * itself connected, which makes the session read everything again. PINGs
   * are left to the heartbeat, and HELLO to greet().
   * @param {number} gen @param {number} type
   */
  async onRequestTimeout(gen, type) {
    if (type === MsgType.PING || type === MsgType.HELLO) return;
    if (gen !== this.generation || this.state !== 'connected' || this.resyncing) return;
    this.resyncing = true;
    this.appLog(LogLevel.WARNING, 'The pedal did not answer a request in time. Greeting it again and reading everything again.');
    try {
      await this.greet(gen, this.helloTimeoutMs);
      if (gen !== this.generation) return;
      const info = /** @type {NonNullable<Connection['info']>} */ (this.info);
      this.setState('connected', describeVersion(info).text);
    } catch (err) {
      if (gen !== this.generation) return;
      this.appLog(LogLevel.WARNING, `The pedal did not answer HELLO: ${/** @type {Error} */ (err).message}`);
    } finally {
      this.resyncing = false;
    }
  }

  /** @param {number} gen */
  startHeartbeat(gen) {
    this.stopHeartbeat();
    if (this.heartbeatMs > 0) this.heartbeat = setInterval(() => this.beat(gen), this.heartbeatMs);
  }

  stopHeartbeat() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  /** One heartbeat: PING, and track missed replies. @param {number} gen */
  async beat(gen) {
    const client = this.client;
    if (this.pinging || !client || gen !== this.generation) return;
    this.pinging = true;
    try {
      await client.ping();
      if (gen !== this.generation) return;
      this.missed = 0;
      if (this.state === 'unresponsive') {
        await this.greet(gen);
        if (gen !== this.generation) return;
        const info = /** @type {NonNullable<Connection['info']>} */ (this.info);
        this.setState('connected', describeVersion(info).text);
        this.appLog(LogLevel.INFO, 'The pedal is answering again.');
      }
    } catch (err) {
      if (gen !== this.generation || !(err instanceof TimeoutError)) return;
      this.missed++;
      if (this.missed >= this.missedPingsLimit && this.state === 'connected') {
        const message = 'The pedal is not answering. It may have stopped or restarted.';
        this.setState('unresponsive', message);
        this.appLog(LogLevel.WARNING, message);
      }
    } finally {
      this.pinging = false;
    }
  }
}
