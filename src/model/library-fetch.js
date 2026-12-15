// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Fetching chain libraries and chain files from other sites, and the shelf of
 * libraries the configuration editor's Add chain from library offers: the
 * base set kept with the app, its current version on DaisyChains' site, and
 * libraries the user has added by address, remembered on the device.
 *
 * As AGENTS.md says, the app fetches these only when the user acts, only as
 * JSON, over https (or http on this computer, to try a library before
 * publishing it), without cookies or credentials, and not from a site a
 * redirect leads to. Sizes are limited while reading, and what arrives goes
 * through the same checks as a file the user opens. No DOM here; the fetch
 * function and storage are passed in, so Node can test it.
 */

import { LibraryLimits, chainFileProblem, readIndex } from './chain-library.js';

/** @typedef {import('./chain-library.js').Library} Library */
/** @typedef {import('./chain-library.js').LibraryChain} LibraryChain */
/** @typedef {(input: string, init?: RequestInit) => Promise<Response>} FetchFn */

/** DaisyChains' published index: Perspective Amplification's library. */
export const DAISYCHAINS_INDEX = 'https://perspective-amplification.github.io/DaisyChains/index.json';

/** Where the added libraries are remembered. */
export const LIBRARIES_KEY = 'daisycontrol.libraries';

/** The most libraries that can be added (chosen, not measured). */
export const MAX_LIBRARIES = 20;

/** The longest address accepted (chosen, not measured). */
export const MAX_ADDRESS_LENGTH = 2048;

/** The shelf's id for the library kept with the app. */
export const BUILT_IN_ID = 'built-in';

/** The hosts plain http is accepted for: this computer. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/** A fetch refused or failed, with a message for the user. */
export class LibraryFetchError extends Error {}

/**
 * An address typed by the user, if it is one the app may fetch from.
 * @param {string} text
 * @returns {{ url: URL, problem: null } | { url: null, problem: string }}
 */
function parseAddress(text) {
  const t = text.trim();
  if (!t) return { url: null, problem: 'Enter an address.' };
  if (t.length > MAX_ADDRESS_LENGTH) return { url: null, problem: `The address is longer than ${MAX_ADDRESS_LENGTH} characters.` };
  let url;
  try {
    url = new URL(t);
  } catch {
    return { url: null, problem: 'That is not a web address: it should start with https://.' };
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    return { url: null, problem: 'The address must start with https:// (http:// only for localhost or 127.0.0.1, this computer).' };
  }
  if (url.username || url.password) return { url: null, problem: 'The address must not hold a user name or password.' };
  url.hash = '';
  return { url, problem: null };
}

/**
 * A library's address: its index.json, or the folder that holds it (which
 * gets index.json added).
 * @param {string} text
 * @returns {{ url: URL, problem: null } | { url: null, problem: string }}
 */
export function indexAddress(text) {
  const r = parseAddress(text);
  if (!r.url) return r;
  const { url } = r;
  if (!/\.json$/i.test(url.pathname)) url.pathname = `${url.pathname.replace(/\/?$/, '/')}index.json`;
  return { url, problem: null };
}

/**
 * A single chain file's address, for Add chain from address.
 * @param {string} text
 * @returns {{ url: URL, problem: null } | { url: null, problem: string }}
 */
export function chainAddress(text) {
  const r = parseAddress(text);
  if (!r.url) return r;
  if (!/\.json$/i.test(r.url.pathname)) return { url: null, problem: 'That is not a chain file’s address: it should end in .json.' };
  return r;
}

/**
 * Fetches a JSON file from an address checked above, with the rules
 * AGENTS.md gives, and reads at most `limit` bytes of it.
 * @param {FetchFn} fetchFn
 * @param {URL} url
 * @param {number} limit
 * @param {string} what For messages: "the library index"
 * @returns {Promise<Uint8Array>}
 */
export async function fetchJson(fetchFn, url, limit, what) {
  let res;
  try {
    res = await fetchFn(url.href, { credentials: 'omit', cache: 'no-cache', redirect: 'follow', referrerPolicy: 'no-referrer' });
  } catch {
    throw new LibraryFetchError(`Could not fetch ${what} from ${url.host}: check the internet connection and the address. The site must also let other sites read its files, as GitHub Pages does.`);
  }
  if (res.url && new URL(res.url).origin !== url.origin) {
    throw new LibraryFetchError(`${url.host} sent ${what} on to another site (${new URL(res.url).host}), which the app does not follow.`);
  }
  if (!res.ok) throw new LibraryFetchError(`Could not fetch ${what} from ${url.host} (HTTP ${res.status}).`);
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') {
    throw new LibraryFetchError(`${url.host} did not send ${what} as JSON (it sent ${type || 'no type'}). Libraries and chain files must be published on a site, such as GitHub Pages, not as raw files.`);
  }
  const tooBig = () => new LibraryFetchError(`${what} from ${url.host} is more than ${limit} bytes, the most it may be.`);
  if (Number(res.headers.get('content-length')) > limit) throw tooBig();
  if (!res.body) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > limit) throw tooBig();
    return bytes;
  }
  const reader = res.body.getReader();
  /** @type {Uint8Array[]} */
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      void reader.cancel().catch(() => {});
      throw tooBig();
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { bytes.set(p, at); at += p.length; }
  return bytes;
}

/**
 * @typedef {object} LoadedLibrary
 * @property {Library} library
 * @property {string[]} problems Entries left out, and why
 * @property {URL | null} address Where it was fetched from; null for the app's own copy
 */

/**
 * Fetches and reads a library's index.
 * @param {FetchFn} fetchFn @param {URL} url
 * @returns {Promise<LoadedLibrary>}
 */
export async function fetchLibrary(fetchFn, url) {
  const bytes = await fetchJson(fetchFn, url, LibraryLimits.indexBytes, 'the library index');
  const { library, problems } = readIndex(bytes);
  if (!library) throw new LibraryFetchError(`The library at ${url.host} cannot be read. ${problems.join(' ')}`);
  return { library, problems, address: url };
}

/**
 * Fetches one chain of a fetched library, used only if it matches the
 * index's SHA-256. Its file is beside the index (readIndex allows only
 * chains/<key>.json), so on the same site.
 * @param {FetchFn} fetchFn @param {URL} index @param {LibraryChain} chain
 */
export async function fetchLibraryChain(fetchFn, index, chain) {
  const url = new URL(chain.file, index);
  if (url.origin !== index.origin) throw new LibraryFetchError(`${chain.name} is not on the library’s site.`);
  const bytes = await fetchJson(fetchFn, url, LibraryLimits.chainBytes, `${chain.name}’s file`);
  const problem = await chainFileProblem(chain, bytes);
  if (problem) throw new LibraryFetchError(`${chain.name} is not added: ${problem}`);
  return bytes;
}

/**
 * Fetches a single chain file by its address (Add chain from address).
 * There is no index to give its hash: it goes through the same compile and
 * checks as a file opened from disk.
 * @param {FetchFn} fetchFn @param {URL} url
 */
export function fetchChainFile(fetchFn, url) {
  return fetchJson(fetchFn, url, LibraryLimits.chainBytes, 'the chain file');
}

// ------------------------------------------------------------ added libraries

/** @typedef {{ address: string, name: string }} AddedLibrary */

/**
 * The added libraries remembered on the device, checked as anything stored
 * is: a bad entry is dropped.
 * @param {Pick<Storage, 'getItem'>} storage
 * @returns {AddedLibrary[]}
 */
export function readAddedLibraries(storage) {
  let raw;
  try {
    raw = JSON.parse(storage.getItem(LIBRARIES_KEY) ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  /** @type {AddedLibrary[]} */
  const out = [];
  for (const e of raw) {
    if (out.length >= MAX_LIBRARIES) break;
    if (!e || typeof e !== 'object' || typeof e.address !== 'string') continue;
    const { url } = indexAddress(e.address);
    if (!url || url.href !== e.address || url.href === DAISYCHAINS_INDEX || out.some((o) => o.address === url.href)) continue;
    const name = typeof e.name === 'string' && e.name.length <= 60 && !/[\u0000-\u001f\u007f-\u009f]/.test(e.name) ? e.name : '';
    out.push({ address: url.href, name });
  }
  return out;
}

/** @param {Pick<Storage, 'setItem'>} storage @param {AddedLibrary[]} list */
function writeAddedLibraries(storage, list) {
  try {
    storage.setItem(LIBRARIES_KEY, JSON.stringify(list));
  } catch {
    // Storage full or refused: the libraries are then kept for this visit only.
  }
}

/**
 * @typedef {object} LibrarySource One library on the shelf
 * @property {string} id BUILT_IN_ID, or the library's index address
 * @property {string} name Its name, or its site until it has been read
 * @property {string | null} address
 */

/**
 * The libraries Add chain from library offers, and what has been read of
 * them during this visit. Nothing is fetched except by load() with an added
 * library or with refresh, which the dialog calls only when the user acts.
 */
export class LibraryShelf {
  /**
   * @param {{ fetch: FetchFn, storage: Pick<Storage, 'getItem' | 'setItem'> | null, readBuiltIn: (path: string) => Promise<Uint8Array> }} deps
   *   readBuiltIn reads a file of the app's own copy (library/), by its path in the library
   */
  constructor(deps) {
    this.deps = deps;
    /** @type {AddedLibrary[]} */
    this.added = deps.storage ? readAddedLibraries(deps.storage) : [];
    /** @type {Map<string, LoadedLibrary>} */
    this.loaded = new Map();
    /** The library shown last, shown first next time. */
    this.lastId = BUILT_IN_ID;
  }

  /** @returns {LibrarySource[]} */
  sources() {
    const builtIn = this.loaded.get(BUILT_IN_ID);
    return [
      { id: BUILT_IN_ID, name: builtIn?.library.name ?? 'Perspective Amplification chains', address: null },
      ...this.added.map((a) => ({ id: a.address, name: this.loaded.get(a.address)?.library.name ?? (a.name || new URL(a.address).host), address: a.address })),
    ];
  }

  /**
   * Reads a library: the app's copy, or with refresh DaisyChains' site for
   * the built-in one; an added one is fetched the first time, or with refresh.
   * @param {string} id @param {boolean} [refresh]
   * @returns {Promise<LoadedLibrary>}
   */
  async load(id, refresh = false) {
    const have = this.loaded.get(id);
    if (have && !refresh) return have;
    /** @type {LoadedLibrary} */
    let got;
    if (id === BUILT_IN_ID) {
      if (refresh) {
        got = await fetchLibrary(this.deps.fetch, new URL(DAISYCHAINS_INDEX));
      } else {
        const { library, problems } = readIndex(await this.deps.readBuiltIn('index.json'));
        if (!library) throw new LibraryFetchError(`The chain library kept with the app cannot be read. ${problems.join(' ')}`);
        got = { library, problems, address: null };
      }
    } else {
      const entry = this.added.find((a) => a.address === id);
      if (!entry) throw new LibraryFetchError('That library has been removed.');
      got = await fetchLibrary(this.deps.fetch, new URL(id));
      if (entry.name !== got.library.name) {
        entry.name = got.library.name;
        this.save();
      }
    }
    this.loaded.set(id, got);
    return got;
  }

  /**
   * A chain's file from a library already loaded, checked against its hash.
   * @param {string} id @param {LibraryChain} chain
   * @returns {Promise<Uint8Array>}
   */
  async chainBytes(id, chain) {
    const lib = this.loaded.get(id);
    if (!lib) throw new LibraryFetchError('That library has not been read.');
    if (lib.address) return fetchLibraryChain(this.deps.fetch, lib.address, chain);
    const bytes = await this.deps.readBuiltIn(chain.file);
    const problem = await chainFileProblem(chain, bytes);
    if (problem) throw new LibraryFetchError(`${chain.name} is not added: ${problem}`);
    return bytes;
  }

  /**
   * Adds a library by its address, without fetching it yet.
   * @param {string} text
   * @returns {{ id: string, problem: null } | { id: null, problem: string }}
   */
  add(text) {
    const problem = this.addProblem(text);
    if (problem) return { id: null, problem };
    const url = /** @type {URL} */ (indexAddress(text).url);
    this.added.push({ address: url.href, name: '' });
    this.save();
    return { id: url.href, problem: null };
  }

  /** Why an address cannot be added, or null. @param {string} text */
  addProblem(text) {
    const { url, problem } = indexAddress(text);
    if (!url) return problem;
    if (url.href === DAISYCHAINS_INDEX) return 'That is Perspective Amplification’s library, already on the list: use Refresh to fetch its latest chains.';
    if (this.added.some((a) => a.address === url.href)) return 'That library is already on the list.';
    if (this.added.length >= MAX_LIBRARIES) return `At most ${MAX_LIBRARIES} libraries can be added: remove one first.`;
    return null;
  }

  /** @param {string} id */
  remove(id) {
    this.added = this.added.filter((a) => a.address !== id);
    this.loaded.delete(id);
    if (this.lastId === id) this.lastId = BUILT_IN_ID;
    this.save();
  }

  save() {
    if (this.deps.storage) writeAddedLibraries(this.deps.storage, this.added);
  }
}
