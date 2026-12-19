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
      needed: 'Needed to control the pedal on a computer. Use Chrome or Edge.',
    },
    {
      name: 'WebUSB',
      ok: 'usb' in nav,
      needed: 'Needed to update the pedal’s firmware, and on Android to control it. Use Chrome or Edge on a computer, or Chrome on Android.',
    },
  ];
}

/**
 * The operating system, from what the browser says (User-Agent Client Hints
 * where it has them, else the user-agent string); 'unknown' if it says
 * nothing. Chrome on an Android tablet asking for desktop sites calls itself
 * Linux (found on the owner's tablet, 2026-12-19), so Linux, not ChromeOS,
 * whose main pointer is a finger counts as Android: a Linux computer's main
 * pointer is a mouse or touchpad, even with a touch screen. Used to choose
 * which help to show and how Connect reaches the pedal; Browser support's
 * Connect with can override the latter.
 * @param {{ navigator: { userAgent?: string, userAgentData?: { platform?: string } }, matchMedia?: (query: string) => { matches: boolean } }} win
 * @returns {OsFamily}
 */
export function osFamily(win) {
  const hinted = win.navigator.userAgentData?.platform;
  const text = hinted || win.navigator.userAgent || '';
  if (!text) return 'unknown';
  if (/windows/i.test(text)) return 'windows';
  if (/android/i.test(text)) return 'android';
  const ua = win.navigator.userAgent ?? '';
  const linux = /linux/i.test(text) && !/cros|chrome ?os/i.test(`${text} ${ua}`);
  if (linux && win.matchMedia?.('(pointer: coarse)').matches) return 'android';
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

/** @typedef {'serial' | 'usb'} LinkKind */

/** Where Browser support's Connect with choice is kept. */
export const LINK_KEY = 'daisycontrol-link';

/**
 * The Connect with choice kept on this device: 'serial', 'usb', or 'auto'
 * (also for anything else stored, or no storage).
 * @param {Pick<Storage, 'getItem'> | null} storage
 * @returns {'auto' | LinkKind}
 */
export function storedLinkChoice(storage) {
  let v = null;
  try { v = storage?.getItem(LINK_KEY) ?? null; } catch { /* refused */ }
  return v === 'serial' || v === 'usb' ? v : 'auto';
}

/**
 * How Connect reaches the pedal: Web Serial on a computer, WebUSB on Android,
 * whose Chrome reports Web Serial but offers it no USB serial port (found on
 * the owner's tablet 2026-12-19; DaisyFX docs/protocol.md). On Windows WebUSB
 * cannot claim the serial interface, which Windows' own driver holds, so a
 * computer keeps to Web Serial. Null if neither can be used. `choice`, from
 * Browser support's Connect with, overrides the guess where the browser has
 * what it names.
 * @param {{ secure: boolean, hasSerial: boolean, hasUsb: boolean, os: OsFamily, choice?: 'auto' | LinkKind }} env
 * @returns {LinkKind | null}
 */
export function chooseLink({ secure, hasSerial, hasUsb, os, choice = 'auto' }) {
  if (!secure) return null;
  if (choice === 'usb' && hasUsb) return 'usb';
  if (choice === 'serial' && hasSerial) return 'serial';
  if (os === 'android') return hasUsb ? 'usb' : null;
  return hasSerial ? 'serial' : null;
}

/**
 * What Browser support says about the connection Connect uses.
 * @param {LinkKind | null} link @param {'auto' | LinkKind} [choice]
 */
export function linkText(link, choice = 'auto') {
  const chosen = choice !== 'auto' && choice === link ? ', as chosen below' : '';
  if (link === 'usb') return chosen ? `WebUSB${chosen}.` : 'WebUSB (on Android, where Web Serial offers no USB port).';
  if (link === 'serial') return `Web Serial${chosen}.`;
  return 'none: this browser cannot connect to a pedal.';
}

/**
 * The note by Connect when the page cannot connect to a pedal, or null when
 * it can.
 * @param {boolean} secure @param {LinkKind | null} link @param {OsFamily} [os]
 * @returns {string | null}
 */
export function connectNote(secure, link, os = 'unknown') {
  if (!secure) return 'This page cannot connect to a pedal: it is not a secure page (HTTPS or localhost). The demo works. See Browser support at the end of the page.';
  if (link === null) {
    return os === 'android'
      ? 'This browser cannot connect to a pedal: it has no WebUSB. The demo works. See Browser support at the end of the page.'
      : 'This browser cannot connect to a pedal: it has no Web Serial. The demo works. See Browser support at the end of the page.';
  }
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
