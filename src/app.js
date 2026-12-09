// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Entry point. For now it only reports whether the browser has what the app
 * needs: a secure context, Web Serial (control link) and WebUSB (firmware update).
 */

/**
 * @typedef {object} SupportCheck
 * @property {string} name   What is checked, as shown to the user
 * @property {boolean} ok
 * @property {string} needed What it is used for, and what to do if missing
 */

/**
 * @param {Window & typeof globalThis} win
 * @returns {SupportCheck[]}
 */
export function checkSupport(win) {
  const nav = /** @type {Navigator & { serial?: unknown, usb?: unknown }} */ (win.navigator);
  return [
    {
      name: 'Secure page (HTTPS or localhost)',
      ok: win.isSecureContext === true,
      needed: 'Browsers only allow USB and serial access from a secure page. Open the app from its https:// address or from http://localhost, not from a file.',
    },
    {
      name: 'Web Serial',
      ok: 'serial' in nav,
      needed: 'Needed to control the pedal. Use Chrome or Edge on a desktop computer.',
    },
    {
      name: 'WebUSB',
      ok: 'usb' in nav,
      needed: 'Needed to update the pedal’s firmware. Use Chrome or Edge on a desktop computer.',
    },
  ];
}

/**
 * Shows the results of {@link checkSupport} in the page.
 * @param {Document} doc
 * @param {SupportCheck[]} checks
 */
function showSupport(doc, checks) {
  const list = doc.getElementById('support-list');
  const summary = doc.getElementById('support-summary');
  if (!list || !summary) return;

  list.replaceChildren();
  for (const check of checks) {
    const item = doc.createElement('li');
    item.className = check.ok ? 'ok' : 'missing';
    item.textContent = check.ok
      ? `${check.name}: available.`
      : `${check.name}: not available. ${check.needed}`;
    list.append(item);
  }

  const missing = checks.filter((c) => !c.ok).length;
  summary.textContent = missing === 0
    ? 'This browser has everything the app needs.'
    : `This browser is missing ${missing} of ${checks.length} things the app needs.`;
}

if (typeof document !== 'undefined') {
  showSupport(document, checkSupport(window));
}
