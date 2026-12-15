// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { APP_FILES } from '../src/offline/app-files.js';
import { CURRENT, NEXT, askToApply, check, install, nextText, respond } from '../src/offline/offline-cache.js';
import { versionInSource } from '../src/version.js';
import { wantsWorker } from '../src/ui/app-update.js';

/** An in-memory CacheStorage, enough for the offline cache. */
function fakeCaches() {
  /** @type {Map<string, Map<string, Response>>} */
  const store = new Map();
  const key = (r) => (typeof r === 'string' ? r : r.url);
  const cache = (m) => ({
    async match(r) { const x = m.get(key(r)); return x ? x.clone() : undefined; },
    async put(r, res) { m.set(key(r), res.clone()); },
    async keys() { return [...m.keys()].map((url) => ({ url })); },
    async delete(r) { return m.delete(key(r)); },
  });
  return {
    store,
    async open(name) { if (!store.has(name)) store.set(name, new Map()); return cache(store.get(name)); },
    async has(name) { return store.has(name); },
    async delete(name) { return store.delete(name); },
  };
}

const BASE = 'https://example.test/DaisyControl/';
const FILES = ['index.html', 'style.css', 'src/app.js'];

/** A network serving `site` (path → text); `down` makes every fetch fail. */
function network(site) {
  const net = { site, down: false, fetched: [] };
  net.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    net.fetched.push(url);
    if (net.down) throw new TypeError('Failed to fetch');
    const path = url.slice(BASE.length);
    return path in net.site ? new Response(net.site[path]) : new Response('missing', { status: 404 });
  };
  return net;
}

const nav = (url) => ({ url, method: 'GET', mode: 'navigate' });
const get = (url) => ({ url, method: 'GET', mode: 'cors' });
const text = async (p) => (p ? (await p).text() : null);

test('the app’s files are kept, served offline, and only they are answered', async () => {
  const caches = fakeCaches();
  const net = network({ 'index.html': 'page 1', 'style.css': 'css 1', 'src/app.js': 'app 1' });
  const d = { caches, fetch: net.fetch, base: BASE, files: FILES };
  await install(d);
  assert.equal(caches.store.get(CURRENT).size, 3);
  net.down = true;
  assert.equal(await text(respond(d, nav(BASE))), 'page 1', 'the app’s address is its index.html');
  assert.equal(await text(respond(d, get(`${BASE}src/app.js?x=1`))), 'app 1');
  assert.equal(respond(d, get('https://example.test/DaisyFX/firmware/index.json')), null, 'the firmware index goes to the network');
  assert.equal(respond(d, get(`${BASE}notes.txt`)), null);
  assert.equal(respond(d, { url: `${BASE}index.html`, method: 'POST', mode: 'cors' }), null);
});

test('a newer version is kept apart, offered, and applied only at the load the user asked for', async () => {
  const caches = fakeCaches();
  const net = network({ 'index.html': 'page 1', 'style.css': 'css 1', 'src/app.js': 'app 1' });
  const d = { caches, fetch: net.fetch, base: BASE, files: FILES };
  await install(d);
  assert.equal(await check(d), 'same');

  net.site['src/app.js'] = 'app 2';
  await install(d);
  assert.equal(await text(respond(d, get(`${BASE}src/app.js`))), 'app 1', 'a new worker leaves the running set alone');
  assert.equal(await check(d), 'new');
  assert.equal(await nextText(d, 'src/app.js'), 'app 2', 'the waiting copy can be read, as the worker reads its version');
  assert.equal(await nextText(d, 'style.css'), 'css 1');
  assert.equal(await nextText(d, 'nothing.js'), null);
  assert.equal(await text(respond(d, nav(BASE))), 'page 1', 'not applied without the user');
  assert.equal(await text(respond(d, get(`${BASE}src/app.js`))), 'app 1');

  assert.equal(await askToApply(d), true);
  assert.equal(await text(respond(d, get(`${BASE}src/app.js`))), 'app 1', 'not until the page loads again');
  assert.equal(await text(respond(d, nav(`${BASE}index.html`))), 'page 1');
  assert.equal(await text(respond(d, get(`${BASE}src/app.js`))), 'app 2', 'applied, all at once');
  assert.equal(caches.store.has(NEXT), false);
  assert.equal(await nextText(d, 'src/app.js'), null, 'nothing waiting');
  assert.equal(await askToApply(d), false, 'nothing left to apply');
  assert.equal(versionInSource("export const APP_VERSION = 'v1.2.3';"), 'v1.2.3');
  assert.equal(versionInSource('export const APP_VERSION = "v1.2.3";'), null);
});

test('offline, or with a file missing, nothing changes', async () => {
  const caches = fakeCaches();
  const net = network({ 'index.html': 'page 1', 'style.css': 'css 1', 'src/app.js': 'app 1' });
  const d = { caches, fetch: net.fetch, base: BASE, files: FILES };
  await install(d);
  net.down = true;
  assert.equal(await check(d), 'offline');
  net.down = false;
  delete net.site['style.css'];
  net.site['src/app.js'] = 'app 2';
  assert.equal(await check(d), 'offline', 'a half-published version is not taken');
  assert.equal(caches.store.has(NEXT), false);

  const empty = fakeCaches();
  net.down = true;
  await install({ ...d, caches: empty });
  assert.equal(empty.store.get(CURRENT).size, 0, 'an install offline keeps nothing');
});

test('the list of app files matches the repository', () => {
  const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const walk = (dir) => readdirSync(join(root, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
  const expected = [
    'index.html', 'style.css', 'manifest.webmanifest',
    ...walk('icons'), ...walk('library'), ...walk('vendor').filter((f) => /\.(js|css|woff2)$/.test(f)), ...walk('src').filter((f) => f.endsWith('.js')),
  ].sort();
  assert.deepEqual([...APP_FILES].sort(), expected);
  for (const f of APP_FILES) assert.ok(existsSync(join(root, f)), f);
});

test('the worker is registered except on localhost without ?sw', () => {
  assert.equal(wantsWorker({ hostname: 'perspective-amplification.github.io', search: '' }), true);
  assert.equal(wantsWorker({ hostname: 'localhost', search: '' }), false);
  assert.equal(wantsWorker({ hostname: '127.0.0.1', search: '?sw' }), true);
});
