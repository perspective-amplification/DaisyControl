// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserReport, checkSupport, chooseLink, connectNote, linkText, osFamily } from '../src/ui/support.js';

/**
 * A minimal stand-in for the browser window.
 * @param {boolean} secure
 * @param {object} navigator
 */
function fakeWindow(secure, navigator) {
  return /** @type {any} */ ({ isSecureContext: secure, navigator });
}

test('reports everything available in a secure page with both APIs', () => {
  const checks = checkSupport(fakeWindow(true, { serial: {}, usb: {} }));
  assert.equal(checks.length, 3);
  assert.ok(checks.every((c) => c.ok));
});

test('reports each missing item', () => {
  const checks = checkSupport(fakeWindow(false, {}));
  assert.deepEqual(checks.map((c) => c.ok), [false, false, false]);
  for (const c of checks) assert.ok(c.needed.length > 0);
});

test('Web Serial without WebUSB', () => {
  const checks = checkSupport(fakeWindow(true, { serial: {} }));
  assert.deepEqual(checks.map((c) => [c.name, c.ok]), [
    ['Secure page (HTTPS or localhost)', true],
    ['Web Serial', true],
    ['WebUSB', false],
  ]);
});

test('the operating system, from client hints or the user-agent string', () => {
  const win = (navigator) => ({ navigator });
  const android = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  assert.equal(osFamily(win({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })), 'windows');
  assert.equal(osFamily(win({ userAgent: android })), 'android');
  assert.equal(osFamily(win({ userAgent: 'x', userAgentData: { platform: 'Windows' } })), 'windows', 'hints win');
  assert.equal(osFamily(win({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })), 'other');
  assert.equal(osFamily(win({})), 'unknown');
  assert.equal(browserReport(win({ userAgent: android })), android);
  assert.equal(browserReport(win({ userAgent: 'UA', userAgentData: { brands: [{ brand: 'Not)A;Brand', version: '8' }, { brand: 'Chromium', version: '140' }], platform: 'Android', mobile: false } })), 'UA — Chromium 140; Android');
});

test('the note by Connect says why the page cannot connect', () => {
  assert.equal(connectNote(true, 'serial'), null);
  assert.equal(connectNote(true, 'usb', 'android'), null);
  assert.match(connectNote(true, null, 'windows'), /has no Web Serial\. The demo works/);
  assert.match(connectNote(true, null, 'android'), /has no WebUSB\. The demo works/);
  assert.match(connectNote(false, 'serial'), /not a secure page/);
});

test('Connect uses Web Serial on a computer and WebUSB on Android', () => {
  const all = { secure: true, hasSerial: true, hasUsb: true };
  assert.equal(chooseLink({ ...all, os: 'windows' }), 'serial', 'Windows keeps the serial interface');
  assert.equal(chooseLink({ ...all, os: 'other' }), 'serial');
  assert.equal(chooseLink({ ...all, os: 'unknown' }), 'serial');
  // Chrome on Android reports Web Serial but offers it no USB port
  assert.equal(chooseLink({ ...all, os: 'android' }), 'usb');
  assert.equal(chooseLink({ ...all, hasUsb: false, os: 'android' }), null);
  assert.equal(chooseLink({ ...all, hasSerial: false, os: 'windows' }), null, 'no WebUSB fallback on a computer');
  assert.equal(chooseLink({ ...all, secure: false, os: 'android' }), null);
  assert.match(linkText('usb'), /^WebUSB/);
  assert.match(linkText('serial'), /^Web Serial/);
  assert.match(linkText(null), /cannot connect/);
});
