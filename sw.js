// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

// The service worker (phase 9d): keeps the app's own files so it opens
// without a network; see src/offline/offline-cache.js. Registered as a module
// by src/ui/app-update.js.

import { APP_FILES } from './src/offline/app-files.js';
import { askToApply, check, install, respond } from './src/offline/offline-cache.js';

const sw = /** @type {any} */ (self);

/** @type {import('./src/offline/offline-cache.js').CacheDeps} */
const deps = {
  caches: sw.caches,
  fetch: (input, init) => fetch(input, init),
  base: new URL('./', sw.registration.scope).href,
  files: APP_FILES,
};

sw.addEventListener('install', (/** @type {any} */ e) => {
  e.waitUntil(install(deps));
  sw.skipWaiting();
});

sw.addEventListener('activate', (/** @type {any} */ e) => {
  e.waitUntil(sw.clients.claim());
});

sw.addEventListener('fetch', (/** @type {any} */ e) => {
  const answer = respond(deps, e.request);
  if (answer) e.respondWith(answer);
});

sw.addEventListener('message', (/** @type {any} */ e) => {
  const kind = e.data?.type;
  const reply = (/** @type {object} */ m) => e.source?.postMessage(m);
  if (kind === 'check') e.waitUntil(check(deps).then((result) => reply({ type: 'checked', result })));
  if (kind === 'apply') e.waitUntil(askToApply(deps).then((ok) => reply({ type: 'apply', ok })));
});
