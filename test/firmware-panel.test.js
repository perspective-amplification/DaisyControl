// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

// The firmware update's confirmation, for a real pedal and for the demo,
// with just enough of a page for the dialog. A real pedal takes a path the
// demo does not (the Windows driver line), which once threw before the
// dialog opened.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FirmwarePanel } from '../src/ui/firmware-panel.js';
import { switchNote } from '../src/firmware/checks.js';

/** A stand-in element: records text and listeners, nothing more. */
function fakeElement() {
  /** @type {Record<string, Function[]>} */
  const listeners = {};
  const el = {
    children: /** @type {any[]} */ ([]),
    textContent: '',
    attributes: /** @type {Record<string, string>} */ ({}),
    append(...items) { el.children.push(...items); },
    setAttribute(name, value) { el.attributes[name] = value; },
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
    click() { for (const fn of listeners.click ?? []) fn({ preventDefault() {} }); },
    focus() {},
    close() {},
    remove() {},
    showModal() {},
  };
  return el;
}

/** Text of an element and everything in it. @param {any} el @returns {string} */
const allText = (el) => (typeof el === 'string' ? el : [el.textContent, ...el.children.map(allText)].join('\n'));

/**
 * Opens the update confirmation, reads it and cancels it.
 * @param {{ simulated: boolean, driverHidden: boolean, filePlatform?: number, warnings?: string[] }} opts
 */
async function openConfirmation({ simulated, driverHidden, filePlatform = 1, warnings = [] }) {
  const g = /** @type {any} */ (globalThis);
  const saved = g.document;
  /** @type {any} */
  let shown = null;
  g.document = {
    createElement() { return fakeElement(); },
    body: {
      append(dialog) {
        dialog.showModal = () => {
          shown = dialog;
          // Cancel is the first button in the dialog's button row.
          queueMicrotask(() => dialog.children.at(-1).children[0].click());
        };
      },
    },
  };
  let updated = false;
  const panel = Object.create(FirmwarePanel.prototype);
  panel.els = { driver: { hidden: driverHidden } };
  panel.conn = { info: { firmwareVersion: 'v0.7.0' } };
  panel.updater = {
    canUpdate: true,
    simulated,
    file: { identity: { name: 'DaisyFX', version: 'v0.8.0', platform: filePlatform }, label: 'v0.8.0 release' },
    connectedPedal: () => ({ firmwareName: 'DaisyFX', firmwareVersion: 'v0.7.0', platform: 1, bootloader: 2 }),
    check: { errors: [], warnings },
    update: async () => { updated = true; },
  };
  try {
    await panel.confirmUpdate();
  } finally {
    g.document = saved;
  }
  assert.ok(shown, 'the confirmation opened');
  assert.equal(updated, false, 'cancelled, so nothing was started');
  return allText(shown);
}

test('the update confirmation opens for a real pedal', async () => {
  const text = await openConfirmation({ simulated: false, driverHidden: false });
  assert.match(text, /Update the pedal’s firmware/);
  assert.match(text, /v0\.7\.0 → v0\.8\.0|v0\.7\.0.*v0\.8\.0/);
  assert.match(text, /WinUSB driver/);
});

test('the update confirmation leaves out the driver line where it does not apply', async () => {
  const text = await openConfirmation({ simulated: false, driverHidden: true });
  assert.doesNotMatch(text, /WinUSB driver/);
});

test('the update confirmation opens for the demo pedal', async () => {
  const text = await openConfirmation({ simulated: true, driverHidden: false });
  assert.match(text, /Update the demo pedal/);
  assert.doesNotMatch(text, /WinUSB driver/);
});

test('the update confirmation names a switch of build, once', async () => {
  const note = switchNote(1, 2);
  const text = await openConfirmation({ simulated: false, driverHidden: true, filePlatform: 2, warnings: [note] });
  assert.match(text, /Switch the pedal to the Amp build/);
  assert.match(text, /This switches the pedal from the Stereo build to the Amp build/);
  assert.equal(text.split('This switches the pedal').length - 1, 1, 'said once, not again in the warnings');
  assert.match(text, /Switch to Amp/);
});
