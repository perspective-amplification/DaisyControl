// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Whether the browser has what the app needs: a secure context, Web Serial
 * (control link) and WebUSB (firmware update), what the browser says it is,
 * and which operating system it runs on, for the help that applies to one.
 */

/** @typedef {'windows' | 'android' | 'other' | 'unknown'} OsFamily */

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
      needed: 'Needed to control the pedal. Use Chrome or Edge on a computer.',
    },
    {
      name: 'WebUSB',
      ok: 'usb' in nav,
      needed: 'Needed to update the pedal’s firmware. Use Chrome or Edge on a computer.',
    },
  ];
}

/**
 * The operating system, from what the browser says (User-Agent Client Hints
 * where it has them, else the user-agent string); 'unknown' if it says
 * nothing. Used only to choose which help to show.
 * @param {{ navigator: { userAgent?: string, userAgentData?: { platform?: string } } }} win
 * @returns {OsFamily}
 */
export function osFamily(win) {
  const hinted = win.navigator.userAgentData?.platform;
  const text = hinted || win.navigator.userAgent || '';
  if (!text) return 'unknown';
  if (/windows/i.test(text)) return 'windows';
  if (/android/i.test(text)) return 'android';
  return 'other';
}

/**
 * What the browser says it is, for a report of a trial on a new device:
 * the user-agent string, and the brands and mobile flag from client hints
 * where the browser gives them.
 * @param {{ navigator: { userAgent?: string, userAgentData?: { brands?: { brand: string, version: string }[], mobile?: boolean, platform?: string } } }} win
 */
export function browserReport(win) {
  const ua = win.navigator.userAgent ?? '';
  const data = win.navigator.userAgentData;
  if (!data) return ua;
  const brands = (data.brands ?? []).filter((b) => !/not.?a.?brand/i.test(b.brand)).map((b) => `${b.brand} ${b.version}`).join(', ');
  return [ua, [brands, data.platform, data.mobile ? 'mobile' : ''].filter(Boolean).join('; ')].filter(Boolean).join(' — ');
}

/**
 * The note by Connect when the page cannot connect to a pedal, or null when
 * it can.
 * @param {boolean} secure @param {boolean} hasSerial
 * @returns {string | null}
 */
export function connectNote(secure, hasSerial) {
  if (!secure) return 'This page cannot connect to a pedal: it is not a secure page (HTTPS or localhost). The demo works. See Browser support at the end of the page.';
  if (!hasSerial) return 'This browser cannot connect to a pedal: it has no Web Serial. The demo works. See Browser support at the end of the page.';
  return null;
}

/**
 * Shows the results of {@link checkSupport}.
 * @param {HTMLElement} summary
 * @param {HTMLElement} list
 * @param {SupportCheck[]} checks
 */
export function showSupport(summary, list, checks) {
  list.replaceChildren();
  for (const check of checks) {
    const item = document.createElement('li');
    item.className = check.ok ? 'ok' : 'missing';
    item.textContent = check.ok
      ? `${check.name}: available.`
      : `${check.name}: not available. ${check.needed}`;
    list.append(item);
  }
  const missing = checks.filter((c) => !c.ok).length;
  summary.textContent = missing === 0
    ? 'This browser has everything the app needs.'
    : `This browser is missing ${missing} of ${checks.length} things the app needs. The demo still works.`;
}
