// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * The service worker's cache of the app's own files (phase 9d), with no
 * service-worker globals so Node can test it: the cache storage and fetch
 * are passed in.
 *
 * The app runs from the "current" cache. On each start the page asks for a
 * check: every file is fetched again, and if any differs, the whole new set
 * is kept apart in the "next" cache and the page offers a Reload. Only when
 * the user reloads, at the next page load, does the next set replace the
 * current one, all at once, so a running page never mixes versions. Requests
 * for anything else, the firmware index and firmware files among them, are
 * not answered here and go to the network as if there were no worker.
 */

export const CURRENT = 'daisycontrol-app';
export const NEXT = 'daisycontrol-next';
/** Markers kept in the next cache: the set is complete; the user asked to apply it. */
const READY = '__daisycontrol/ready';
const APPLY = '__daisycontrol/apply';

/**
 * @typedef {object} CacheDeps
 * @property {CacheStorage} caches
 * @property {(input: RequestInfo, init?: RequestInit) => Promise<Response>} fetch
 * @property {string} base The app's address, ending in '/'
 * @property {readonly string[]} files Relative to base
 */

/** @param {CacheDeps} d */
const urls = (d) => d.files.map((f) => new URL(f, d.base).href);

/** @typedef {{ body: ArrayBuffer, init: ResponseInit }} Fetched */

/** A response to keep, made from what was fetched. @param {Fetched} f */
const keepable = (f) => new Response(f.body, f.init);

/**
 * Fetches every file from the network, bypassing the HTTP cache's freshness,
 * or null if any fails (offline, or a file missing). Each body is read as it
 * arrives: an unread body holds one of the browser's few connections to the
 * host, and enough of them stop the remaining fetches from starting.
 * @param {CacheDeps} d
 * @returns {Promise<Map<string, Fetched> | null>}
 */
async function fetchAll(d) {
  try {
    const got = await Promise.all(urls(d).map(async (u) => {
      const r = await d.fetch(u, { cache: 'no-cache' });
      const body = await r.arrayBuffer();
      return /** @type {[string, Fetched & { ok: boolean }]} */ ([u, { body, ok: r.ok, init: { status: r.status, statusText: r.statusText, headers: r.headers } }]);
    }));
    if (got.some(([, f]) => !f.ok)) return null;
    return new Map(got);
  } catch {
    return null;
  }
}

/**
 * On install: keeps the files if there is no current set yet. An existing
 * set is left alone, as a page may be running from it; a newer one arrives
 * through {@link check}.
 * @param {CacheDeps} d
 */
export async function install(d) {
  const current = await d.caches.open(CURRENT);
  if ((await current.keys()).length) return;
  const got = await fetchAll(d);
  if (!got) return;
  for (const [u, f] of got) await current.put(u, keepable(f));
}

/**
 * The answer for a request: the kept file for one of the app's files (the
 * app's address itself is its index.html), else null, meaning the request is
 * left to the network. At a page load the user asked for, the next set
 * replaces the current one first. A file the current set lacks is fetched
 * from the network and not kept.
 * @param {CacheDeps} d
 * @param {Request} request
 * @returns {Promise<Response> | null}
 */
export function respond(d, request) {
  if (request.method !== 'GET') return null;
  const url = new URL(request.url);
  url.hash = '';
  url.search = '';
  const index = new URL('index.html', d.base).href;
  const href = url.href === d.base ? index : url.href;
  if (!urls(d).includes(href)) return null;
  return (async () => {
    if (request.mode === 'navigate' && href === index) await applyIfAsked(d);
    const kept = await (await d.caches.open(CURRENT)).match(href);
    return kept ?? d.fetch(request);
  })();
}

/**
 * The text of a file in the next set, kept apart and not yet applied, such as
 * the newer `src/version.js`; null if there is none.
 * @param {CacheDeps} d @param {string} file Relative to base
 * @returns {Promise<string | null>}
 */
export async function nextText(d, file) {
  if (!(await d.caches.has(NEXT))) return null;
  const kept = await (await d.caches.open(NEXT)).match(new URL(file, d.base).href);
  return kept ? kept.text() : null;
}

/**
 * Whether a newer version is on the network: 'new' (kept apart, ready to be
 * applied), 'same', or 'offline' (it could not be checked).
 * @param {CacheDeps} d
 * @returns {Promise<'new' | 'same' | 'offline'>}
 */
export async function check(d) {
  const got = await fetchAll(d);
  if (!got) return 'offline';
  const current = await d.caches.open(CURRENT);
  let differs = false;
  for (const [u, f] of got) {
    const kept = await current.match(u);
    if (!kept || !sameBytes(await kept.arrayBuffer(), f.body)) differs = true;
  }
  if (!differs) {
    await d.caches.delete(NEXT);
    return 'same';
  }
  await d.caches.delete(NEXT);
  const next = await d.caches.open(NEXT);
  for (const [u, f] of got) await next.put(u, keepable(f));
  await next.put(new URL(READY, d.base).href, new Response('ready'));
  return 'new';
}

/**
 * The user chose to reload into the new version: it is applied at the next
 * page load (if the user stays, for example to keep unsaved edits, it is
 * applied at the load after that).
 * @param {CacheDeps} d
 */
export async function askToApply(d) {
  if (!(await d.caches.has(NEXT))) return false;
  const next = await d.caches.open(NEXT);
  if (!(await next.match(new URL(READY, d.base).href))) return false;
  await next.put(new URL(APPLY, d.base).href, new Response('apply'));
  return true;
}

/** @param {CacheDeps} d */
async function applyIfAsked(d) {
  if (!(await d.caches.has(NEXT))) return;
  const next = await d.caches.open(NEXT);
  if (!(await next.match(new URL(APPLY, d.base).href)) || !(await next.match(new URL(READY, d.base).href))) return;
  const current = await d.caches.open(CURRENT);
  for (const u of urls(d)) {
    const r = await next.match(u);
    if (r) await current.put(u, r);
  }
  // Files no longer in the app are dropped.
  const keep = new Set(urls(d));
  for (const k of await current.keys()) if (!keep.has(k.url)) await current.delete(k);
  await d.caches.delete(NEXT);
}

/** @param {ArrayBuffer} a @param {ArrayBuffer} b */
function sameBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}
