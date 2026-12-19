// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { MAX_APP_SIZE, platformLabel, switchNote } from '../firmware/checks.js';
import { Platform } from '../link/protocol.js';
import { versionChange } from '../model/updater.js';
import { askConfirm } from './dialog.js';

/** @typedef {import('../model/updater.js').Updater} Updater */
/** @typedef {import('../model/connection.js').Connection} Connection */

/**
 * @typedef {object} FirmwarePanelElements
 * @property {HTMLElement} update Update area, shown while connected
 * @property {HTMLSelectElement} platform The build to write: the pedal's own, or the other to switch
 * @property {HTMLButtonElement} check
 * @property {HTMLButtonElement} chooseFile
 * @property {HTMLInputElement} file
 * @property {HTMLElement} releases
 * @property {HTMLElement} chosen
 * @property {HTMLButtonElement} start
 * @property {HTMLElement} status
 * @property {HTMLProgressElement} progress
 * @property {HTMLButtonElement} select
 * @property {HTMLButtonElement} stop
 * @property {HTMLDetailsElement} driver
 * @property {HTMLDetailsElement} recovery Recovery area, shown while not connected
 * @property {HTMLSelectElement} recoveryPlatform
 * @property {HTMLButtonElement} recoveryCheck
 * @property {HTMLButtonElement} recoveryChooseFile
 * @property {HTMLElement} recoveryReleases
 * @property {HTMLElement} recoveryChosen
 * @property {HTMLButtonElement} recoveryStart
 * @property {HTMLButtonElement} recoverySelect
 * @property {HTMLButtonElement} recoveryStop
 * @property {HTMLElement} recoveryStatus
 */

/** @param {string} tag @param {string} [text] @param {string} [className] */
function make(tag, text, className) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (className) e.className = className;
  return e;
}

const KEEP_NOTE = 'Sounds, settings and the stored configuration are kept: only the firmware area of the pedal’s memory is written.';

/**
 * The firmware update and recovery areas of the Firmware section. Everything
 * that writes to the pedal is confirmed first.
 */
export class FirmwarePanel {
  /**
   * @param {FirmwarePanelElements} els
   * @param {Updater} updater
   * @param {Connection} conn
   */
  constructor(els, updater, conn) {
    this.els = els;
    this.updater = updater;
    this.conn = conn;

    els.platform.addEventListener('change', () => updater.setTargetPlatform(Number(els.platform.value) || null));
    els.check.addEventListener('click', () => { void updater.checkForUpdates(); });
    els.chooseFile.addEventListener('click', () => els.file.click());
    els.recoveryChooseFile.addEventListener('click', () => els.file.click());
    els.file.addEventListener('change', async () => {
      const f = els.file.files?.[0];
      els.file.value = '';
      if (!f) return;
      if (f.size > MAX_APP_SIZE * 2) {
        updater.clearFile(`${f.name} is ${f.size} bytes: too large to be firmware for this pedal.`);
        return;
      }
      updater.chooseLocal(f.name, new Uint8Array(await f.arrayBuffer()));
    });
    els.start.addEventListener('click', () => { void this.confirmUpdate(); });
    els.select.addEventListener('click', () => { void updater.selectDevice(); });
    els.stop.addEventListener('click', () => updater.cancel());

    els.recovery.addEventListener('toggle', () => this.syncRecovery());
    els.recoveryPlatform.addEventListener('change', () => this.syncRecovery());
    els.recoveryCheck.addEventListener('click', () => {
      const platform = Number(els.recoveryPlatform.value);
      if (platform) void updater.checkForUpdates(platform);
    });
    els.recoveryStart.addEventListener('click', () => { void this.confirmRecovery(false); });
    els.recoverySelect.addEventListener('click', () => { void this.confirmRecovery(true); });
    els.recoveryStop.addEventListener('click', () => updater.cancelRecovery());

    updater.on('change', () => this.render());
    conn.on('state', () => {
      this.syncRecovery();
      this.render();
    });
    this.render();
  }

  /** Recovery applies while its area is open and no pedal is connected. */
  syncRecovery() {
    const { els, updater, conn } = this;
    if (updater.busy) return;
    const on = els.recovery.open && !conn.isConnected;
    const platform = Number(els.recoveryPlatform.value) || null;
    if (on !== updater.recovering || (on && platform !== updater.recoveryPlatform)) {
      updater.releases = null;
      updater.setRecovery(on, platform);
    }
  }

  render() {
    const { els, updater, conn } = this;
    const connected = conn.isConnected && !!conn.info;
    const usbOk = updater.simulated || updater.realDfu.available();
    // The update area stays visible through the restart, while it is in use.
    const updating = !updater.recovering && (updater.busy || updater.phase === 'done' || updater.phase === 'failed');
    els.update.hidden = !(connected || updating);
    els.recovery.hidden = connected || updating || !updater.realDfu.available();

    const recovering = updater.recovering;
    const releasesEl = recovering ? els.recoveryReleases : els.releases;
    const chosenEl = recovering ? els.recoveryChosen : els.chosen;
    (recovering ? els.releases : els.recoveryReleases).replaceChildren();
    (recovering ? els.chosen : els.recoveryChosen).replaceChildren();
    this.renderReleases(releasesEl);
    this.renderChosen(chosenEl);

    const busy = updater.busy;
    this.renderPlatform(connected);
    els.check.disabled = busy || updater.fetching || !connected;
    els.chooseFile.disabled = busy || updater.fetching || !usbOk;
    els.recoveryChooseFile.disabled = busy || updater.fetching;
    els.recoveryCheck.disabled = busy || updater.fetching || !Number(els.recoveryPlatform.value);
    els.recoveryPlatform.disabled = busy;
    els.start.disabled = !updater.canUpdate;
    els.start.textContent = updater.simulated ? 'Update the demo pedal…' : 'Update pedal…';
    if (!usbOk && connected) {
      els.status.textContent = 'This browser has no WebUSB, so it cannot update firmware. Use Chrome or Edge on a computer.';
    }

    // Status, progress and the waiting buttons, in whichever area is in use.
    const status = recovering ? els.recoveryStatus : els.status;
    (recovering ? els.status : els.recoveryStatus).textContent = '';
    const text = updater.fetching ? 'Fetching from the DaisyFX release site…' : (updater.message ?? '');
    if (usbOk || !connected || recovering) status.textContent = text;
    status.classList.toggle('problem', updater.phase === 'failed');
    status.classList.toggle('message', !!text);
    const writing = updater.phase === 'writing';
    els.progress.hidden = !writing;
    if (writing) {
      els.progress.max = updater.progress.total || 1;
      els.progress.value = updater.progress.done;
      els.progress.textContent = `${Math.round((100 * updater.progress.done) / (updater.progress.total || 1))}%`;
      // Move the bar next to the area in use.
      status.after(els.progress);
    }
    els.select.hidden = recovering || updater.phase !== 'select';
    els.stop.hidden = recovering || !(updater.phase === 'select' || updater.phase === 'waiting');
    els.recoveryStart.disabled = !updater.canRecover;
    els.recoverySelect.disabled = !updater.canRecover;
    els.recoveryStop.hidden = !(recovering && updater.phase === 'waiting');
    if (updater.driverHelp && !els.driver.hidden) els.driver.open = true;
  }

  /**
   * The Build choice: the pedal's own build is marked, and shown unless the
   * user chose the other.
   * @param {boolean} connected
   */
  renderPlatform(connected) {
    const { els, updater } = this;
    const own = connected ? updater.connectedPedal()?.platform ?? null : null;
    for (const option of els.platform.options) {
      const value = Number(option.value);
      option.textContent = value === own ? `${platformLabel(value)} (this pedal)` : platformLabel(value);
    }
    const shown = updater.targetPlatform ?? own;
    if (shown !== null) els.platform.value = String(shown);
    els.platform.disabled = updater.busy || updater.fetching || !connected;
  }

  /** @param {HTMLElement} box */
  renderReleases(box) {
    const { updater } = this;
    box.replaceChildren();
    if (!updater.releases?.length) return;
    const list = make('ul', undefined, 'releases');
    for (const choice of updater.releases) {
      const li = make('li');
      li.append(make('strong', choice.release.version));
      if (choice.release.date) li.append(` (${choice.release.date})`);
      li.append(' ');
      const use = /** @type {HTMLButtonElement} */ (make('button', 'Use this release'));
      use.type = 'button';
      use.setAttribute('aria-label', `Use release ${choice.release.version}`);
      use.disabled = updater.busy || updater.fetching;
      use.addEventListener('click', () => { void updater.chooseRelease(choice); });
      li.append(use);
      if (choice.release.sourceUrl) {
        const a = /** @type {HTMLAnchorElement} */ (make('a', 'source'));
        a.href = choice.release.sourceUrl;
        a.rel = 'noopener';
        a.target = '_blank';
        li.append(' ', a);
      }
      if (choice.release.noticeUrl) {
        const a = /** @type {HTMLAnchorElement} */ (make('a', 'licences'));
        a.href = choice.release.noticeUrl;
        a.rel = 'noopener';
        a.target = '_blank';
        li.append(' · ', a);
      }
      list.append(li);
    }
    const target = updater.targetPlatform;
    box.append(make('p', target === null ? 'Releases for this build, newest first:' : `Releases for the ${platformLabel(target)} build, newest first:`), list);
  }

  /** @param {HTMLElement} box */
  renderChosen(box) {
    const { updater } = this;
    box.replaceChildren();
    const file = updater.file;
    if (!file || !updater.check) return;
    const id = file.identity;
    box.append(make('p', `Chosen: ${file.label}, ${id.name || 'unnamed firmware'} ${id.version || '(no version)'} for the ${platformLabel(id.platform)} build, ${file.bytes.length} bytes.`));
    if (updater.check.errors.length) {
      const ul = make('ul', undefined, 'check-errors');
      for (const e of updater.check.errors) ul.append(make('li', e));
      box.append(make('p', 'This file cannot be written:', 'problem-text'), ul);
    }
    if (updater.check.warnings.length) {
      const ul = make('ul', undefined, 'check-warnings');
      for (const w of updater.check.warnings) ul.append(make('li', w));
      box.append(ul);
    }
  }

  async confirmUpdate() {
    const { els, updater, conn } = this;
    const file = updater.file;
    const pedal = updater.connectedPedal();
    if (!updater.canUpdate || !file || !pedal) return;
    const simulated = updater.simulated;
    const switching = file.identity.platform !== pedal.platform;
    const answer = await askConfirm({
      title: switching
        ? `Switch the ${simulated ? 'demo pedal' : 'pedal'} to the ${platformLabel(file.identity.platform)} build`
        : simulated ? 'Update the demo pedal' : 'Update the pedal’s firmware',
      lines: [
        `${pedal.firmwareName} ${versionChange(conn.info?.firmwareVersion ?? pedal.firmwareVersion, file.identity.version)}, ${platformLabel(file.identity.platform)} build, from ${file.label}.`,
        ...(switching ? [switchNote(pedal.platform, file.identity.platform)] : []),
        simulated
          ? 'Demo: nothing is sent to a real pedal. The steps of an update are simulated.'
          : 'The pedal stops processing audio and restarts into update mode, then the new firmware is written and started. Do not unplug the pedal or close this page until the update is confirmed.',
        KEEP_NOTE,
        // The driver help is hidden where it does not apply (not Windows).
        ...(simulated || els.driver.hidden ? [] : ['On Windows, update mode needs the WinUSB driver: see “Windows driver” below if this is the first update from this computer.']),
      ],
      // The demo note and the switch are already said above.
      list: updater.check?.warnings.filter((w) => !w.startsWith('Demo:') && !w.startsWith('This switches the pedal')),
      confirmLabel: simulated ? 'Simulate the update' : switching ? `Switch to ${platformLabel(file.identity.platform)}` : 'Update pedal',
    });
    if (answer) await updater.update();
  }

  /** @param {boolean} select Choose the device in the browser rather than wait for it */
  async confirmRecovery(select) {
    const { updater } = this;
    const file = updater.file;
    if (!updater.canRecover || !file) return;
    const answer = await askConfirm({
      title: 'Recover a pedal',
      lines: [
        `Write ${file.identity.name} ${file.identity.version} for the ${platformLabel(file.identity.platform)} build, from ${file.label}, to the first pedal that appears in update mode.`,
        'This cannot ask the pedal which build it is: make sure the file is for this pedal.',
        select
          ? 'Next, the browser lists devices in update mode: choose “DFU in FS Mode”.'
          : 'After you confirm: with all power already removed (USB and supply), plug the USB cable back in.',
        KEEP_NOTE,
      ],
      confirmLabel: select ? 'Choose the pedal and write' : 'Wait for the pedal and write',
    });
    if (answer) await updater.recover({ select });
  }
}

/** Platforms for the recovery choice. */
export const RECOVERY_PLATFORMS = [
  { value: Platform.STEREO, label: platformLabel(Platform.STEREO) },
  { value: Platform.AMP, label: platformLabel(Platform.AMP) },
];
