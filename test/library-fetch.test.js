// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LibraryLimits } from '../src/model/chain-library.js';
import {
  BUILT_IN_ID, DAISYCHAINS_INDEX, LIBRARIES_KEY, LibraryFetchError, LibraryShelf, MAX_LIBRARIES,
  chainAddress, fetchChainFile, fetchJson, indexAddress, readAddedLibraries,
} from '../src/model/library-fetch.js';

const libraryDir = fileURLToPath(new URL('../library/', import.meta.url));
const builtIn = (p) => new Uint8Array(fs.readFileSync(path.join(libraryDir, p)));

/**
 * A fake site: address → file. Each response is served as JSON unless told
 * otherwise; `redirect` sends one address's answer as if from another.
 */
function fakeSite(files, { type = 'application/json', redirect = {}, status = {} } = {}) {
  const calls = [];
  const fetchFn = async (href, init) => {
    calls.push({ href, init });
    if (href.includes('offline')) throw new TypeError('Failed to fetch');
    const body = files[href];
    const bytes = body === undefined ? new Uint8Array() : typeof body === 'string' ? new TextEncoder().encode(body) : body;
    const res = new Response(bytes, { status: status[href] ?? (body === undefined ? 404 : 200), headers: { 'content-type': type } });
    Object.defineProperty(res, 'url', { value: redirect[href] ?? href });
    return res;
  };
  return { fetchFn, calls };
}

const memoryStorage = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m };
};

test('a library address is https (or http on this computer), and a folder gets index.json', () => {
  assert.equal(indexAddress('https://example.github.io/chains').url.href, 'https://example.github.io/chains/index.json');
  assert.equal(indexAddress(' https://example.github.io/chains/ ').url.href, 'https://example.github.io/chains/index.json');
  assert.equal(indexAddress('https://example.github.io/chains/index.json#x').url.href, 'https://example.github.io/chains/index.json');
  assert.equal(indexAddress('https://example.org').url.href, 'https://example.org/index.json');
  assert.equal(indexAddress('http://localhost:8013/').url.href, 'http://localhost:8013/index.json');
  assert.equal(indexAddress('http://127.0.0.1:8013/lib.json').url.href, 'http://127.0.0.1:8013/lib.json');
  for (const [text, pattern] of [
    ['', /Enter an address/],
    ['example.org/chains', /not a web address/],
    ['http://example.org/chains', /must start with https/],
    ['http://192.168.1.5/chains', /must start with https/],
    ['ftp://example.org/index.json', /must start with https/],
    ['file:///C:/chains/index.json', /must start with https/],
    ['https://user:pw@example.org/', /user name or password/],
    [`https://example.org/${'a'.repeat(2048)}`, /longer than/],
  ]) assert.match(indexAddress(text).problem, pattern, text);
  assert.equal(chainAddress('https://example.org/chains/fly.json').url.href, 'https://example.org/chains/fly.json');
  assert.match(chainAddress('https://example.org/chains/fly').problem, /end in \.json/);
});

test('a fetch sends no credentials or referrer, and refuses another site, an error, other types and too much', async () => {
  const url = new URL('https://a.example/x.json');
  const { fetchFn, calls } = fakeSite({ [url.href]: '{}' });
  assert.deepEqual(await fetchJson(fetchFn, url, 10, 'it'), new TextEncoder().encode('{}'));
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.referrerPolicy, 'no-referrer');
  assert.equal(calls[0].init.redirect, 'follow');

  // A redirect on the same site (GitHub Pages adding a slash) is followed; to another, refused
  const same = fakeSite({ [url.href]: '{}' }, { redirect: { [url.href]: 'https://a.example/y/x.json' } });
  assert.equal((await fetchJson(same.fetchFn, url, 10, 'it')).length, 2);
  const other = fakeSite({ [url.href]: '{}' }, { redirect: { [url.href]: 'https://b.example/x.json' } });
  await assert.rejects(fetchJson(other.fetchFn, url, 10, 'it'), /sent it on to another site \(b\.example\)/);

  await assert.rejects(fetchJson(fakeSite({}).fetchFn, url, 10, 'it'), /\(HTTP 404\)/);
  await assert.rejects(fetchJson(fakeSite({}).fetchFn, new URL('https://offline.example/x.json'), 10, 'it'), /check the internet connection/);
  await assert.rejects(fetchJson(fakeSite({ [url.href]: '{}' }, { type: 'text/plain; charset=utf-8' }).fetchFn, url, 10, 'it'), /did not send it as JSON \(it sent text\/plain\)/);
  assert.equal((await fetchJson(fakeSite({ [url.href]: '{}' }, { type: 'application/json; charset=utf-8' }).fetchFn, url, 10, 'it')).length, 2);
  await assert.rejects(fetchJson(fakeSite({ [url.href]: '{"a":"0123456789"}' }).fetchFn, url, 10, 'it'), (err) => err instanceof LibraryFetchError && /more than 10 bytes/.test(err.message));
});

test('the size limit holds while reading, whatever the length the site states', async () => {
  const url = new URL('https://a.example/x.json');
  let pulled = 0;
  const endless = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1024)); } });
  const res = new Response(endless, { headers: { 'content-type': 'application/json' } });
  await assert.rejects(fetchJson(async () => res, url, 4096, 'it'), /more than 4096 bytes/);
  assert.ok(pulled <= 6, 'it stopped reading');
  const stated = new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '999999' } });
  await assert.rejects(fetchJson(async () => stated, url, 4096, 'it'), /more than 4096 bytes/);
});

test('a single chain file is fetched within the chain file limit', async () => {
  const url = new URL('https://a.example/fly.json');
  const fly = builtIn('chains/fly.json');
  assert.deepEqual(await fetchChainFile(fakeSite({ [url.href]: fly }).fetchFn, url), fly);
  await assert.rejects(fetchChainFile(fakeSite({ [url.href]: new Uint8Array(LibraryLimits.chainBytes + 1) }).fetchFn, url), /more than 65536 bytes/);
});

// -------------------------------------------------------------- the shelf

/** DaisyChains' site, served from the app's copy. */
const daisyChainsSite = (over = {}) => {
  const files = { [DAISYCHAINS_INDEX]: builtIn('index.json') };
  for (const f of fs.readdirSync(path.join(libraryDir, 'chains'))) files[new URL(`chains/${f}`, DAISYCHAINS_INDEX).href] = builtIn(`chains/${f}`);
  return { ...files, ...over };
};

test('the shelf reads the app’s copy without fetching, and fetches only on refresh or an added library', async () => {
  const site = fakeSite(daisyChainsSite());
  const storage = memoryStorage();
  const shelf = new LibraryShelf({ fetch: site.fetchFn, storage, readBuiltIn: async (p) => builtIn(p) });
  assert.deepEqual(shelf.sources().map((s) => s.id), [BUILT_IN_ID]);
  const own = await shelf.load(BUILT_IN_ID);
  assert.equal(own.address, null);
  assert.equal(own.library.chains.length, 12);
  const fly = own.library.chains.find((c) => c.key === 'fly');
  assert.deepEqual(await shelf.chainBytes(BUILT_IN_ID, fly), builtIn('chains/fly.json'));
  assert.equal(site.calls.length, 0, 'nothing fetched for the app’s copy');

  const fetched = await shelf.load(BUILT_IN_ID, true);
  assert.equal(fetched.address.href, DAISYCHAINS_INDEX);
  assert.deepEqual(await shelf.chainBytes(BUILT_IN_ID, fly), builtIn('chains/fly.json'));
  assert.deepEqual(site.calls.map((c) => c.href), [DAISYCHAINS_INDEX, new URL('chains/fly.json', DAISYCHAINS_INDEX).href]);
  assert.equal(await shelf.load(BUILT_IN_ID), fetched, 'kept for the visit');
  assert.equal(site.calls.length, 2);
});

test('a refreshed chain is used only if it matches the index, and a failed refresh keeps what was read', async () => {
  const flyUrl = new URL('chains/fly.json', DAISYCHAINS_INDEX).href;
  const changed = new Uint8Array([...builtIn('chains/fly.json'), 0x20]);
  const shelf = new LibraryShelf({ fetch: fakeSite(daisyChainsSite({ [flyUrl]: changed })).fetchFn, storage: null, readBuiltIn: async (p) => builtIn(p) });
  const { library } = await shelf.load(BUILT_IN_ID, true);
  await assert.rejects(shelf.chainBytes(BUILT_IN_ID, library.chains.find((c) => c.key === 'fly')), /Fly is not added: .*not the file the library lists/);

  const offline = new LibraryShelf({ fetch: async () => { throw new TypeError('Failed to fetch'); }, storage: null, readBuiltIn: async (p) => builtIn(p) });
  const own = await offline.load(BUILT_IN_ID);
  await assert.rejects(offline.load(BUILT_IN_ID, true), /check the internet connection/);
  assert.equal(offline.loaded.get(BUILT_IN_ID), own);
});

test('libraries are added by address, remembered, named once read, and removed', async () => {
  const mine = 'https://me.example/chains/index.json';
  const index = JSON.stringify({ format: 1, name: 'My chains', description: '', chains: [] });
  const site = fakeSite({ [mine]: index });
  const storage = memoryStorage();
  const shelf = new LibraryShelf({ fetch: site.fetchFn, storage, readBuiltIn: async (p) => builtIn(p) });
  assert.match(shelf.addProblem('https://perspective-amplification.github.io/DaisyChains/'), /already on the list: use Refresh/);
  const r = shelf.add('https://me.example/chains');
  assert.equal(r.id, mine);
  assert.equal(site.calls.length, 0, 'adding fetches nothing by itself');
  assert.match(shelf.addProblem('https://me.example/chains/'), /already on the list/);
  assert.equal(shelf.sources()[1].name, 'me.example');
  assert.deepEqual(JSON.parse(storage.m.get(LIBRARIES_KEY)), [{ address: mine, name: '' }]);
  await shelf.load(mine);
  assert.equal(shelf.sources()[1].name, 'My chains');
  assert.deepEqual(JSON.parse(storage.m.get(LIBRARIES_KEY)), [{ address: mine, name: 'My chains' }]);

  const again = new LibraryShelf({ fetch: site.fetchFn, storage, readBuiltIn: async (p) => builtIn(p) });
  assert.deepEqual(again.sources().map((s) => s.name), ['Perspective Amplification chains', 'My chains']);
  again.remove(mine);
  assert.deepEqual(JSON.parse(storage.m.get(LIBRARIES_KEY)), []);
  await assert.rejects(again.load(mine), /removed/);

  const unreadable = fakeSite({ [mine]: '{"format":2,"name":"x","description":"","chains":[]}' });
  const s3 = new LibraryShelf({ fetch: unreadable.fetchFn, storage: null, readBuiltIn: async (p) => builtIn(p) });
  s3.add(mine);
  await assert.rejects(s3.load(mine), /cannot be read\. .*update DaisyControl/);
});

test('remembered libraries are checked as anything stored is', () => {
  const good = 'https://me.example/index.json';
  const list = readAddedLibraries(memoryStorage({
    [LIBRARIES_KEY]: JSON.stringify([
      { address: good, name: 'Mine' },
      { address: good, name: 'Twice' },
      { address: 'http://evil.example/index.json', name: 'x' },
      { address: 'https://me.example/folder', name: 'not normalised' },
      { address: DAISYCHAINS_INDEX, name: 'built in' },
      { address: 'https://bell.example/index.json', name: 'a\u0007' },
      'nonsense', null,
    ]),
  }));
  assert.deepEqual(list, [{ address: good, name: 'Mine' }, { address: 'https://bell.example/index.json', name: '' }]);
  assert.deepEqual(readAddedLibraries(memoryStorage({ [LIBRARIES_KEY]: '{oops' })), []);
  assert.deepEqual(readAddedLibraries(memoryStorage({ [LIBRARIES_KEY]: '{}' })), []);
  const many = Array.from({ length: MAX_LIBRARIES + 5 }, (_, i) => ({ address: `https://l${i}.example/index.json`, name: '' }));
  assert.equal(readAddedLibraries(memoryStorage({ [LIBRARIES_KEY]: JSON.stringify(many) })).length, MAX_LIBRARIES);
  const shelf = new LibraryShelf({ fetch: async () => { throw new Error('no'); }, storage: memoryStorage({ [LIBRARIES_KEY]: JSON.stringify(many) }), readBuiltIn: async (p) => builtIn(p) });
  assert.match(shelf.addProblem('https://another.example/'), /At most 20 libraries/);
});
