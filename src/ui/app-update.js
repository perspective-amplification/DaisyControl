// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { APP_VERSION } from '../version.js';

/**
 * Registers the service worker (phase 9d) and offers a newer version of the
 * app with a Reload button, never applying it by itself. The page asks for a
 * check once when it loads, not on a timer.
 *
 * On localhost the worker is registered only with `?sw` in the address, so
 * that development sees each edit without a Reload offer.
 */

/**
 * Whether to register the worker here.
 * @param {{ hostname: string, search: string }} location
 */
export function wantsWorker(location) {
  const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname === '[::1]';
  return !local || new URLSearchParams(location.search).has('sw');
}

/**
 * The Reload offer's text, with the new version when it is known (phase 13c).
 * The version comes from the app's own newer file, but is still put on the
 * page only as text.
 * @param {unknown} version
 */
export function updateText(version) {
  const which = typeof version === 'string' && /^v\d+\.\d+\.\d+$/.test(version) && version !== APP_VERSION
    ? `DaisyControl ${version} is ready (this is ${APP_VERSION})` : 'A new version of DaisyControl is ready';
  return `${which}. Reloading the page starts it; it disconnects the pedal, and the browser asks first if an edit is not saved.`;
}

/**
 * @param {{ box: HTMLElement, text: HTMLElement, reload: HTMLButtonElement }} els
 */
export async function startAppUpdate(els) {
  const container = navigator.serviceWorker;
  if (!container || !window.isSecureContext || !wantsWorker(window.location)) return;
  let registration;
  try {
    registration = await container.register('sw.js', { type: 'module' });
  } catch (err) {
    console.warn('The app could not be made available offline:', err);
    return;
  }
  container.addEventListener('message', (e) => {
    if (e.data?.type === 'checked' && e.data.result === 'new') {
      els.text.textContent = updateText(e.data.version);
      els.box.hidden = false;
    }
    if (e.data?.type === 'apply') {
      if (e.data.ok) window.location.reload();
      else els.text.textContent = 'The new version could not be started. Reload the page to try again.';
    }
  });
  els.reload.addEventListener('click', () => {
    (container.controller ?? registration.active)?.postMessage({ type: 'apply' });
  });
  await container.ready;
  (container.controller ?? registration.active)?.postMessage({ type: 'check' });
}
