// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import {
  FirmwareError, RELEASE_INDEX_URL, checkFile, compareVersions, parseIdentity, parseIndex, platformLabel,
  releasesFor, verifyDownload,
} from '../firmware/checks.js';
import { Bootloader } from '../link/protocol.js';
import { PedalError, TimeoutError } from '../link/client.js';

/** @typedef {import('./connection.js').Connection} Connection */
/** @typedef {import('../firmware/dfu.js').DfuPort} DfuPort */
/** @typedef {import('../firmware/checks.js').Identity} Identity */
/** @typedef {import('../firmware/checks.js').Release} Release */
/** @typedef {import('../firmware/checks.js').ReleaseFile} ReleaseFile */
/** @typedef {import('../firmware/checks.js').PedalIdentity} PedalIdentity */

/**
 * Where an update has got to.
 * - idle: nothing chosen
 * - ready: a file is chosen and checked (see `check`)
 * - entering: ENTER_BOOTLOADER sent, waiting for the serial port to go
 * - waiting: waiting for the pedal to appear in update mode
 * - select: the browser has not been allowed to use the pedal in update mode;
 *   the user must click to choose it
 * - writing: writing, with `progress`
 * - restarting: written; waiting for the pedal to reconnect and report its version
 * - done: the pedal reports the new version
 * - failed: see `message`; `driverHelp` says whether to show the Windows driver steps
 * @typedef {'idle' | 'ready' | 'entering' | 'waiting' | 'select' | 'writing' | 'restarting' | 'done' | 'failed'} UpdatePhase
 */

/**
 * @typedef {object} ChosenFile
 * @property {Uint8Array} bytes
 * @property {Identity} identity
 * @property {string} label For example "v0.4.0 release" or a file name
 * @property {'release' | 'local'} source
 */

/** How long to wait for the pedal to appear in update mode before suggesting the driver. */
const DEVICE_WAIT_MS = 10000;
/** How long to wait for the pedal to reconnect after writing. */
const RESTART_WAIT_MS = 30000;

/**
 * Firmware update, as DaisyFX docs/firmware-update.md describes it. No DOM
 * code. ENTER_BOOTLOADER and the write happen only in `update()` and
 * `recover()`, which the page calls only after the user confirms.
 *
 * In demo mode (`simulated`), the DfuPort is a simulation and nothing is sent
 * over USB.
 *
 * Events: `change` (no argument), `log` (string, for the page's log).
 */
export class Updater {
  /**
   * @param {Connection} conn
   * @param {object} options
   * @param {DfuPort} options.dfu
   * @param {(conn: Connection) => boolean} [options.simulated] Whether this connection is the demo
   * @param {DfuPort} [options.simulatedDfu]
   * @param {typeof fetch} [options.fetch]
   * @param {string} [options.indexUrl]
   * @param {number} [options.deviceWaitMs]
   * @param {number} [options.restartWaitMs]
   * @param {(version: string, platform: number) => void} [options.onSimulatedWrite] Demo: what the demo pedal reports after restarting
   * @param {string} [options.simulatedFirmwareName] Demo: the firmware the demo pedal stands in for, when checking files
   */
  constructor(conn, options) {
    this.conn = conn;
    this.realDfu = options.dfu;
    this.simulatedDfu = options.simulatedDfu ?? null;
    this.isSimulated = options.simulated ?? (() => false);
    this.fetch = options.fetch ?? ((...a) => fetch(...a));
    this.indexUrl = options.indexUrl ?? RELEASE_INDEX_URL;
    this.deviceWaitMs = options.deviceWaitMs ?? DEVICE_WAIT_MS;
    this.restartWaitMs = options.restartWaitMs ?? RESTART_WAIT_MS;
    this.onSimulatedWrite = options.onSimulatedWrite ?? (() => {});
    this.simulatedFirmwareName = options.simulatedFirmwareName ?? null;

    /** @type {UpdatePhase} */
    this.phase = 'idle';
    /** Releases with a file for the pedal's platform, newest first. @type {{ release: Release, file: ReleaseFile }[] | null} */
    this.releases = null;
    this.fetching = false;
    /** @type {ChosenFile | null} */
    this.file = null;
    /** @type {{ errors: string[], warnings: string[] } | null} */
    this.check = null;
    /** The pedal the file was checked against, kept through the restart. @type {PedalIdentity | null} */
    this.pedal = null;
    /** For recovery: the build the user says the pedal is. @type {number | null} */
    this.recoveryPlatform = null;
    /**
     * For the connected pedal: the build the user chose to switch it to, or
     * null for its own. @type {number | null}
     */
    this.targetPlatform = null;
    this.progress = { done: 0, total: 0 };
    /** @type {string | null} */
    this.message = null;
    this.driverHelp = false;
    /** @type {AbortController | null} */
    this.abort = null;
    /** Whether the running update is a recovery. */
    this.recovering = false;
    /** @type {Map<string, Set<(arg: any) => void>>} */
    this.listeners = new Map();
    /** @type {((ok: boolean) => void) | null} */
    this.selectResolver = null;

    conn.on('info', () => this.onInfo());
    conn.on('state', ({ state }) => {
      // The pedal is back after writing: does it report the new version?
      if (state === 'connected' && this.phase === 'restarting') this.confirmRestart();
      if (state === 'disconnected' && !this.busy) {
        this.releases = null;
        // The next pedal connected may be another: a switch is chosen afresh
        this.targetPlatform = null;
        if (this.file && !this.recovering) this.recheck();
      }
      this.emit('change');
    });
  }

  /** @param {'change' | 'log'} event @param {(arg: any) => void} fn */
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

  /** @param {string} text */
  log(text) {
    this.emit('log', text);
  }

  /** @param {UpdatePhase} phase @param {string | null} [message] */
  setPhase(phase, message = null) {
    this.phase = phase;
    this.message = message;
    this.emit('change');
  }

  /** Whether an update is under way (the page should lock other controls). */
  get busy() {
    return ['entering', 'waiting', 'select', 'writing', 'restarting'].includes(this.phase);
  }

  get simulated() {
    return this.isSimulated(this.conn);
  }

  get dfu() {
    return this.simulated && this.simulatedDfu ? this.simulatedDfu : this.realDfu;
  }

  /** The connected pedal, from INFO, or null. @returns {PedalIdentity | null} */
  connectedPedal() {
    const info = this.conn.isConnected ? this.conn.info : null;
    if (!info) return null;
    return {
      // The demo pedal stands in for real firmware, so real files can be tried.
      firmwareName: this.simulated && this.simulatedFirmwareName ? this.simulatedFirmwareName : info.firmwareName,
      firmwareVersion: info.firmwareVersion,
      platform: info.platform,
      bootloader: info.bootloader,
    };
  }

  /** Whether the chosen file may be written to the connected pedal now. */
  get canUpdate() {
    return this.phase === 'ready' && !!this.file && !!this.check && this.check.errors.length === 0
      && !!this.connectedPedal() && !this.recovering && (this.simulated || this.realDfu.available());
  }

  /** Whether the chosen file may be used to recover a pedal now. */
  get canRecover() {
    return this.phase === 'ready' && !!this.file && !!this.check && this.check.errors.length === 0
      && this.recovering && !this.conn.isConnected && this.realDfu.available();
  }

  onInfo() {
    if (!this.busy && this.file && !this.recovering) this.recheck();
  }

  // ------------------------------------------------------------ choosing

  /**
   * Fetches the release index (only when the user asks), for the connected
   * pedal's platform or, for recovery, the platform given.
   * @param {number | null} [platform]
   */
  async checkForUpdates(platform = null) {
    const connected = this.connectedPedal();
    const pedal = platform !== null ? { platform } : connected ? { platform: this.targetPlatform ?? connected.platform } : null;
    if (!pedal || this.busy) return;
    this.fetching = true;
    this.message = null;
    this.emit('change');
    try {
      const response = await this.fetch(this.indexUrl, { cache: 'no-cache' });
      if (!response.ok) throw new FirmwareError(`The release index could not be fetched (HTTP ${response.status}).`);
      const releases = parseIndex(await response.json(), this.indexUrl);
      this.releases = releasesFor(releases, pedal.platform);
      if (!this.releases.length) this.message = `No release has a file for the ${platformLabel(pedal.platform)} build.`;
    } catch (err) {
      this.releases = null;
      this.message = describeFetchError(err, 'the release index');
    } finally {
      this.fetching = false;
      this.emit('change');
    }
  }

  /**
   * Downloads a release's file for the platform and checks its size and hash.
   * @param {{ release: Release, file: ReleaseFile }} choice
   */
  async chooseRelease(choice) {
    if (this.busy) return;
    this.fetching = true;
    this.message = null;
    this.emit('change');
    try {
      const response = await this.fetch(choice.file.url, { cache: 'no-cache' });
      if (!response.ok) throw new FirmwareError(`The firmware could not be downloaded (HTTP ${response.status}).`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      await verifyDownload(bytes, choice.file);
      this.setFile(bytes, `${choice.release.version} release`, 'release');
    } catch (err) {
      this.clearFile(describeFetchError(err, 'the firmware'));
    } finally {
      this.fetching = false;
      this.emit('change');
    }
  }

  /**
   * A file the user chose from disk.
   * @param {string} name @param {Uint8Array} bytes
   */
  chooseLocal(name, bytes) {
    if (this.busy) return;
    this.setFile(bytes, name, 'local');
  }

  /**
   * @param {Uint8Array} bytes @param {string} label @param {'release' | 'local'} source
   */
  setFile(bytes, label, source) {
    let identity;
    try {
      identity = parseIdentity(bytes);
    } catch (err) {
      this.clearFile(/** @type {Error} */ (err).message);
      return;
    }
    this.file = { bytes, identity, label, source };
    this.recheck();
  }

  /** @param {string | null} message */
  clearFile(message) {
    this.file = null;
    this.check = null;
    this.setPhase('idle', message);
  }

  /** Checks the chosen file again, against the pedal now connected or the recovery platform. */
  recheck() {
    if (!this.file) return;
    const pedal = this.recovering ? null : this.connectedPedal();
    this.pedal = pedal;
    this.check = checkFile(this.file.bytes, this.file.identity, pedal, this.recovering ? this.recoveryPlatform : this.targetPlatform);
    if (pedal?.bootloader === Bootloader.BEFORE_V6 && this.check.errors.length === 0) {
      this.check.warnings.push('The pedal\'s Daisy bootloader is older than v6 and stays in update mode only briefly, so the browser must already be allowed to use it in update mode.');
    }
    if (this.simulated && !this.recovering) {
      this.check.warnings.unshift('Demo: nothing is sent to a real pedal; the update is simulated.');
    }
    this.setPhase('ready', null);
  }

  /**
   * The build to write to the connected pedal: its own (null, or its
   * platform), or the other, to switch it. Only the user's choice sets this.
   * @param {number | null} platform
   */
  setTargetPlatform(platform) {
    if (this.busy) return;
    const own = this.connectedPedal()?.platform ?? null;
    const target = platform === own ? null : platform;
    if (target === this.targetPlatform) return;
    this.targetPlatform = target;
    this.releases = null;
    if (this.file) this.recheck();
    else this.emit('change');
  }

  /**
   * Switches between updating the connected pedal and recovering one.
   * @param {boolean} on @param {number | null} [platform]
   */
  setRecovery(on, platform = null) {
    if (this.busy) return;
    this.recovering = on;
    this.recoveryPlatform = on ? platform : null;
    if (this.file) this.recheck();
    else this.emit('change');
  }

  // ------------------------------------------------------------ updating

  /**
   * Updates the connected pedal. Call only after the user confirms.
   * @returns {Promise<boolean>} Whether the file was written
   */
  async update() {
    if (!this.canUpdate || !this.file) return false;
    const client = this.conn.client;
    if (!client) return false;
    const dfu = this.dfu;
    const file = this.file;
    this.driverHelp = false;
    this.abort = new AbortController();
    this.setPhase('entering', 'Asking the pedal to restart into update mode…');
    this.log(`Updating to ${file.identity.version} (${file.label}).`);
    try {
      this.conn.expectRestart('The pedal restarted into update mode.');
      try {
        await client.enterBootloader();
      } catch (err) {
        this.conn.expectRestart(null);
        throw err;
      }
      const device = await this.findDevice(dfu, this.abort.signal);
      if (!device) return false;
      await this.writeTo(dfu, device, file);
      this.setPhase('restarting', 'Written. Waiting for the pedal to restart with the new firmware…');
      if (this.simulated) {
        this.onSimulatedWrite(file.identity.version, file.identity.platform);
        void this.conn.reconnect();
      }
      this.waitForRestart();
      return true;
    } catch (err) {
      if (/** @type {Error} */ (err)?.name !== 'AbortError') this.fail(err);
      return false;
    } finally {
      this.abort = null;
    }
  }

  /**
   * Waits for the pedal in update mode: one the browser is already allowed to
   * use, or else asks the user to choose it (which needs a click).
   * @param {DfuPort} dfu @param {AbortSignal} signal
   * @returns {Promise<USBDevice | null>}
   */
  async findDevice(dfu, signal) {
    this.setPhase('waiting', 'Waiting for the pedal to appear in update mode…');
    const allowed = await dfu.findAllowed();
    if (allowed) return allowed;
    // Never allowed before: the user must choose it in the browser's chooser.
    // Meanwhile, keep watching in case it turns up anyway.
    const timer = setTimeout(() => {
      if (this.phase === 'select' || this.phase === 'waiting') {
        this.driverHelp = true;
        this.emit('change');
      }
    }, this.deviceWaitMs);
    // Stops the watching below once either way has found the pedal.
    const watch = new AbortController();
    const stop = () => watch.abort();
    signal.addEventListener('abort', stop);
    try {
      /** @type {Promise<USBDevice | null>} */
      const chosen = new Promise((resolve) => { this.selectResolver = resolve; });
      this.setPhase('select', 'Choose the pedal in update mode: click “Select pedal in update mode”, then choose “DFU in FS Mode” in the browser’s list.');
      const found = dfu.waitForAllowed(watch.signal);
      found.catch(() => {});
      return await Promise.race([found, chosen]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      watch.abort();
      this.selectResolver = null;
    }
  }

  /**
   * The user clicked “Select pedal in update mode”: opens the browser's
   * chooser. Must be called from the click itself.
   */
  async selectDevice() {
    if (this.phase !== 'select' && this.phase !== 'waiting') return;
    try {
      const device = await this.dfu.request();
      this.selectResolver?.(device);
    } catch (err) {
      // NotFoundError: the chooser was closed, or listed nothing.
      if (/** @type {Error} */ (err).name === 'NotFoundError') {
        this.driverHelp = true;
        this.message = 'No pedal in update mode was chosen. If the list was empty, see the Windows driver steps below, then try again.';
        this.emit('change');
      } else {
        this.selectResolver?.(null);
        this.fail(err);
      }
    }
  }

  /** Stops waiting for the pedal. Nothing has been written at this point. */
  cancel() {
    if (this.phase !== 'waiting' && this.phase !== 'select') return;
    this.abort?.abort();
    this.selectResolver?.(null);
    this.setPhase('failed', 'Stopped before writing. Nothing was written. Remove all power from the pedal (USB and supply) and plug it back in to restart it.');
  }

  /**
   * @param {DfuPort} dfu @param {USBDevice} device @param {ChosenFile} file
   */
  async writeTo(dfu, device, file) {
    this.progress = { done: 0, total: file.bytes.length };
    this.setPhase('writing', 'Writing the firmware. Do not unplug the pedal.');
    await dfu.write(device, file.bytes, {
      log: (text) => this.log(text),
      progress: (done, total) => {
        this.progress = { done, total };
        this.emit('change');
      },
    });
    this.log(`Firmware ${file.identity.version} written.`);
  }

  waitForRestart() {
    const timer = setTimeout(() => {
      if (this.phase !== 'restarting') return;
      this.setPhase('failed', 'The firmware was written, but the pedal has not reconnected. Connect to it to check its version. If it does not start, use Recover a pedal.');
    }, this.restartWaitMs);
    const off = this.on('change', () => {
      if (this.phase !== 'restarting') {
        clearTimeout(timer);
        off();
      }
    });
    // Confirmed when the next connection is made (see the constructor), not
    // by this one: the old link may not have closed yet.
  }

  /** The pedal reconnected after writing: does it report the new version? */
  confirmRestart() {
    const info = this.conn.info;
    const file = this.file;
    if (!info || !file) return;
    const want = file.identity;
    if (info.firmwareVersion === want.version && info.platform === want.platform
        && (this.simulated || info.firmwareName === want.name)) {
      const switched = this.pedal && this.pedal.platform !== want.platform;
      const build = switched ? ` on the ${platformLabel(want.platform)} build` : '';
      this.log(`Update confirmed: the pedal reports ${info.firmwareName} ${info.firmwareVersion}${build}.`);
      this.setPhase('done', `Update confirmed: the pedal now runs ${info.firmwareVersion}${build}.`);
    } else {
      this.setPhase('failed', `The pedal restarted but reports ${info.firmwareName} ${info.firmwareVersion} for the ${platformLabel(info.platform)} build, not ${want.name} ${want.version} for the ${platformLabel(want.platform)} build.`);
    }
  }

  /**
   * Recovery: waits for a pedal in update mode (the bootloader's window after
   * power-up) and writes the file. Call only after the user confirms.
   * `select` opens the browser's chooser instead, for a pedal that is already
   * waiting in update mode; it must be called from a click.
   * @param {{ select?: boolean }} [options]
   */
  async recover(options = {}) {
    if (!this.canRecover || !this.file) return false;
    const dfu = this.realDfu;
    const file = this.file;
    this.driverHelp = false;
    this.abort = new AbortController();
    this.log(`Recovering with ${file.identity.version} (${file.label}).`);
    try {
      let device;
      if (options.select) {
        this.setPhase('waiting', 'Choose the pedal in update mode in the browser’s list.');
        device = await dfu.request();
      } else {
        this.setPhase('waiting', 'Waiting for the pedal: plug the USB cable back in now.');
        device = await dfu.waitForAllowed(this.abort.signal);
      }
      await this.writeTo(dfu, device, file);
      this.setPhase('done', 'Written. The pedal starts the new firmware; switch its supply back on, then connect to it.');
      return true;
    } catch (err) {
      if (/** @type {Error} */ (err).name === 'AbortError') return false;
      if (/** @type {Error} */ (err).name === 'NotFoundError') {
        this.driverHelp = true;
        this.setPhase('ready', 'No pedal in update mode was chosen. If the list was empty, see the Windows driver steps.');
        return false;
      }
      this.fail(err);
      return false;
    } finally {
      this.abort = null;
    }
  }

  /** Stops a recovery that is waiting for the pedal. */
  cancelRecovery() {
    if (!this.recovering || this.phase !== 'waiting') return;
    this.abort?.abort();
    this.setPhase('ready', 'Stopped waiting. Nothing was written.');
  }

  /** @param {unknown} err */
  fail(err) {
    const e = /** @type {Error & { driver?: boolean }} */ (err);
    if (e?.driver) this.driverHelp = true;
    let text;
    if (err instanceof PedalError) {
      text = err.codeName === 'NOT_SUPPORTED'
        ? 'The pedal has no Daisy bootloader, so it cannot be updated from the browser. Nothing was written.'
        : `The pedal refused to enter update mode (${err.codeName}). Nothing was written.`;
    } else if (err instanceof TimeoutError) {
      text = 'The pedal did not answer when asked to enter update mode. Nothing was written.';
    } else if (this.phase === 'writing') {
      text = `Writing failed: ${e?.message ?? err}. The pedal may have no working firmware now: use Recover a pedal to write it again.`;
    } else {
      text = `${e?.message ?? err}`;
    }
    this.log(text);
    this.setPhase('failed', text);
  }

  /** After done or failed: back to the chosen file. */
  reset() {
    if (this.busy) return;
    this.driverHelp = false;
    if (this.file) this.recheck();
    else this.setPhase('idle', null);
  }
}

/** @param {unknown} err @param {string} what */
function describeFetchError(err, what) {
  if (err instanceof FirmwareError) return err.message;
  if (err instanceof TypeError) return `Could not fetch ${what}: check the internet connection. Without one, a firmware file already on this device can still be written with Choose a .bin file.`;
  return `Could not fetch ${what}: ${/** @type {Error} */ (err)?.message ?? err}`;
}

/** Versions, for the confirmation: "v0.3.0 → v0.4.0 (newer)". @param {string} from @param {string} to */
export function versionChange(from, to) {
  const cmp = compareVersions(to, from);
  const how = cmp === null ? 'cannot tell which is newer' : cmp > 0 ? 'newer' : cmp < 0 ? 'older' : 'the same version';
  return `${from} → ${to} (${how})`;
}
