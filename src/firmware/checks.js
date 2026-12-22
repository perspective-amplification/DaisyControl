// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Checks for firmware files, the release index and the flash write range,
 * from DaisyFX docs/firmware-update.md. No DOM or device code, so Node tests
 * it. Ported from DaisyFX tools/link-test/dfu-update.js, keeping its rules:
 *
 * - Only the application region in external flash is written, from
 *   APP_ADDRESS. Never internal flash, where the Daisy bootloader lives: the
 *   pedal's BOOT and RESET buttons cannot be reached, so a damaged bootloader
 *   could not be repaired without opening the pedal.
 * - The last sector erased must end at or before STORAGE_BASE, where the
 *   pedal keeps its sounds, settings and configurations.
 * - Only files with a DaisyFX identity record for the right platform are
 *   written.
 */

import { Bootloader, Platform } from '../link/protocol.js';

/** Start of the application region in external (QSPI) flash. */
export const APP_ADDRESS = 0x90040000;
/** Start of the area reserved for stored data (sounds, settings, configurations); never erased. */
export const STORAGE_BASE = 0x90780000;
/** The bootloader runs the application from 480 KB of SRAM. */
export const MAX_APP_SIZE = 480 * 1024;
/** The Daisy bootloader's update mode (DFU). */
export const DFU_USB = Object.freeze({ vendorId: 0x0483, productId: 0xdf11 });
/** The DaisyFX release index; the only remote address the app fetches. */
export const RELEASE_INDEX_URL = 'https://perspective-amplification.github.io/DaisyFX/firmware/index.json';

export const IDENTITY_MAGIC = 'PAFWID01';
export const IDENTITY_SIZE = 96;
/** Platform names as used in the release index. */
export const PLATFORM_KEYS = Object.freeze({ [Platform.STEREO]: 'stereo', [Platform.AMP]: 'amp' });

export class FirmwareError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'FirmwareError';
  }
}

/**
 * @typedef {object} Identity
 * @property {number} platform 1 stereo, 2 amp
 * @property {string} name Firmware name, for example DaisyFX
 * @property {string} version For example v0.4.0
 * @property {number} offset Where the record is in the file
 */

/** @param {Uint8Array} bytes */
function cString(bytes) {
  const end = bytes.indexOf(0);
  return new TextDecoder('utf-8', { fatal: false }).decode(end < 0 ? bytes : bytes.subarray(0, end));
}

/**
 * Finds the file's identity record. A valid file has exactly one.
 * @param {Uint8Array} bytes
 * @returns {Identity}
 */
export function parseIdentity(bytes) {
  const magic = new TextEncoder().encode(IDENTITY_MAGIC);
  const hits = [];
  for (let i = bytes.indexOf(magic[0]); i >= 0 && i + magic.length <= bytes.length; i = bytes.indexOf(magic[0], i + 1)) {
    let match = true;
    for (let j = 1; j < magic.length; j++) {
      if (bytes[i + j] !== magic[j]) {
        match = false;
        break;
      }
    }
    if (match) hits.push(i);
  }
  if (hits.length === 0) throw new FirmwareError('This is not a DaisyFX firmware file: it has no identity record.');
  if (hits.length > 1) throw new FirmwareError('This file has more than one identity record, so it cannot be trusted.');
  const at = hits[0];
  if (at + IDENTITY_SIZE > bytes.length) throw new FirmwareError('The file\'s identity record is cut short.');
  const rec = bytes.subarray(at, at + IDENTITY_SIZE);
  return {
    platform: rec[8],
    name: cString(rec.subarray(12, 32)),
    version: cString(rec.subarray(32, 96)),
    offset: at,
  };
}

/** @param {number} platform */
export function platformKey(platform) {
  return PLATFORM_KEYS[platform] ?? null;
}

/** @param {number} platform */
export function platformLabel(platform) {
  const key = platformKey(platform);
  return key ? `${key[0].toUpperCase()}${key.slice(1)}` : `unknown platform ${platform}`;
}

/**
 * @typedef {object} ParsedVersion
 * @property {number[]} release [major, minor, patch]
 * @property {number} ahead Commits after the release tag (0 for a release)
 * @property {boolean} dirty
 */

/**
 * Reads a version as DaisyFX reports it (`git describe`): `v0.4.0`, or a
 * development build such as `v0.4.0-3-g1a2b3c4-dirty`. Null if it is neither
 * (for example a bare commit hash).
 * @param {string} version
 * @returns {ParsedVersion | null}
 */
export function parseVersion(version) {
  const m = /^v(\d+)\.(\d+)\.(\d+)(?:-(\d+)-g[0-9a-f]+)?(-dirty)?$/.exec(version);
  if (!m) return null;
  return { release: [Number(m[1]), Number(m[2]), Number(m[3])], ahead: Number(m[4] ?? 0), dirty: !!m[5] };
}

/**
 * Compares two versions: negative if a is older, 0 if the same, positive if
 * newer; null if either cannot be read. A development build counts as newer
 * than the release it was built after.
 * @param {string} a @param {string} b
 */
export function compareVersions(a, b) {
  if (a === b) return 0;
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) if (pa.release[i] !== pb.release[i]) return pa.release[i] - pb.release[i];
  if (pa.ahead !== pb.ahead) return pa.ahead - pb.ahead;
  return null; // Same release and distance but different builds: not comparable
}

/**
 * The connected pedal, as INFO reports it.
 * @typedef {object} PedalIdentity
 * @property {string} firmwareName
 * @property {string} firmwareVersion
 * @property {number} platform
 * @property {number} bootloader
 */

/**
 * Checks a firmware file before it is written. Write only if there are no
 * errors; show the warnings in the confirmation.
 * @param {Uint8Array} bytes
 * @param {Identity} identity
 * @param {PedalIdentity | null} pedal The connected pedal, or null (recovery)
 * @param {number | null} [expectedPlatform] The build the user chose: for
 *   recovery, the pedal's; for a connected pedal, the build to switch it to
 *   (DaisyFX docs/firmware-update.md, "Switching builds"), or null to keep its own
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function checkFile(bytes, identity, pedal, expectedPlatform = null) {
  const errors = [];
  const warnings = [];
  if (bytes.length === 0) errors.push('The file is empty.');
  if (bytes.length > MAX_APP_SIZE) {
    errors.push(`The file is ${bytes.length} bytes; the pedal can run at most ${MAX_APP_SIZE} bytes.`);
  }
  if (!platformKey(identity.platform)) errors.push(`The file is for an unknown platform (${identity.platform}).`);
  if (pedal) {
    if (identity.name !== pedal.firmwareName) {
      errors.push(`The file is ${identity.name || 'unnamed'} firmware; the pedal runs ${pedal.firmwareName || 'unnamed firmware'}.`);
    }
    const target = expectedPlatform ?? pedal.platform;
    if (identity.platform !== target) {
      errors.push(target === pedal.platform
        ? `The file is for the ${platformLabel(identity.platform)} build; the pedal is the ${platformLabel(pedal.platform)} build. To switch the pedal to the ${platformLabel(identity.platform)} build, choose it under Build first.`
        : `The file is for the ${platformLabel(identity.platform)} build, not the ${platformLabel(target)} build you chose.`);
    } else if (target !== pedal.platform) {
      warnings.push(switchNote(pedal.platform, target));
    }
    if (pedal.bootloader === Bootloader.NONE) errors.push('The pedal reports no Daisy bootloader, so it cannot be updated from the browser.');
    const cmp = compareVersions(identity.version, pedal.firmwareVersion);
    if (cmp === 0) warnings.push(`The pedal already runs ${identity.version}.`);
    else if (cmp !== null && cmp < 0) {
      // DaisyFX's firmware update document: going back is not promised to
      // read what a newer firmware stored; nothing is erased.
      warnings.push(`${identity.version} is older than the pedal's ${pedal.firmwareVersion}. An older firmware may not read the sounds, configuration and settings a newer one stored: back up the sounds and the configuration first. Nothing stored is erased, so updating again finds them.`);
    }
    else if (cmp === null) warnings.push(`Cannot tell whether ${identity.version} is newer than the pedal's ${pedal.firmwareVersion}.`);
  } else if (expectedPlatform !== null) {
    if (identity.platform !== expectedPlatform) {
      errors.push(`The file is for the ${platformLabel(identity.platform)} build, not the ${platformLabel(expectedPlatform)} build you chose.`);
    }
  } else {
    errors.push('Choose which build the pedal is, so the file can be checked.');
  }
  return { errors, warnings };
}

/**
 * What switching builds does, for the check's warnings and the confirmation
 * (DaisyFX docs/firmware-update.md, "Switching builds").
 * @param {number} from @param {number} to
 */
export function switchNote(from, to) {
  return `This switches the pedal from the ${platformLabel(from)} build to the ${platformLabel(to)} build. `
    + 'Its sounds, configuration, settings and cab impulse responses are kept; each chain is measured again on the new build, and one now at or over the pedal’s limit is left out. '
    + (to === Platform.STEREO
      ? 'The stereo build ignores the amp build’s cab settings, and drops them when it next stores its settings.'
      : 'The cab settings start from their defaults unless the pedal ran the amp build before and has not stored settings since.');
}

/** @param {Uint8Array} bytes */
export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', /** @type {Uint8Array<ArrayBuffer>} */ (bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @typedef {object} ReleaseFile
 * @property {string} platform 'stereo' or 'amp'
 * @property {number} platformId
 * @property {string} url Absolute
 * @property {number} size
 * @property {string} sha256 Lower-case hex
 */

/**
 * @typedef {object} Release
 * @property {string} version
 * @property {string} date
 * @property {string | null} sourceUrl
 * @property {string | null} noticeUrl Absolute
 * @property {ReleaseFile[]} files
 */

/** @param {unknown} v */
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Reads the release index (DaisyFX docs/firmware-update.md, `index.json`).
 * File URLs are resolved against the index URL and must stay on the same
 * site. Entries that are malformed are left out.
 * @param {unknown} json
 * @param {string} indexUrl
 * @returns {Release[]} Newest first, as the index lists them
 */
export function parseIndex(json, indexUrl) {
  if (!isObject(json)) throw new FirmwareError('The release index is not readable.');
  const index = /** @type {Record<string, any>} */ (json);
  if (index.schema !== 1) throw new FirmwareError(`The release index has schema ${index.schema}; this app reads schema 1.`);
  if (!Array.isArray(index.releases)) throw new FirmwareError('The release index lists no releases.');
  const base = new URL(indexUrl);
  /** @param {unknown} rel */
  const resolve = (rel) => {
    if (typeof rel !== 'string') return null;
    try {
      const u = new URL(rel, base);
      return u.origin === base.origin ? u.href : null;
    } catch {
      return null;
    }
  };
  /** @type {Release[]} */
  const releases = [];
  for (const r of index.releases) {
    if (!isObject(r) || typeof r.version !== 'string' || !Array.isArray(r.files)) continue;
    /** @type {ReleaseFile[]} */
    const files = [];
    for (const f of r.files) {
      if (!isObject(f)) continue;
      const url = resolve(f.url);
      if (!url || !Number.isInteger(f.platform_id) || !Number.isInteger(f.size) || f.size <= 0
        || typeof f.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(f.sha256)) continue;
      files.push({
        platform: typeof f.platform === 'string' ? f.platform : String(f.platform_id),
        platformId: f.platform_id,
        url,
        size: f.size,
        sha256: f.sha256.toLowerCase(),
      });
    }
    releases.push({
      version: r.version,
      date: typeof r.date === 'string' ? r.date : '',
      sourceUrl: typeof r.source_url === 'string' && /^https:\/\//.test(r.source_url) ? r.source_url : null,
      noticeUrl: resolve(r.notice_url),
      files,
    });
  }
  return releases;
}

/**
 * Releases that have a file for a platform, with that file.
 * @param {Release[]} releases
 * @param {number} platform
 * @returns {{ release: Release, file: ReleaseFile }[]}
 */
export function releasesFor(releases, platform) {
  const out = [];
  for (const release of releases) {
    const file = release.files.find((f) => f.platformId === platform);
    if (file) out.push({ release, file });
  }
  return out;
}

/**
 * Checks a downloaded file against the index.
 * @param {Uint8Array} bytes
 * @param {ReleaseFile} file
 */
export async function verifyDownload(bytes, file) {
  if (bytes.length !== file.size) {
    throw new FirmwareError(`The download is ${bytes.length} bytes; the release index says ${file.size}.`);
  }
  if ((await sha256Hex(bytes)) !== file.sha256) {
    throw new FirmwareError('The download failed its SHA-256 check, so it is not the published file.');
  }
}

/**
 * @typedef {object} MemorySegment
 * @property {number} start
 * @property {number} end
 * @property {number} sectorSize
 * @property {boolean} writable
 * @property {boolean} erasable
 */

/** @param {number} a */
const hex = (a) => `0x${a.toString(16)}`;

/**
 * Checks that writing `length` bytes from APP_ADDRESS stays inside writable,
 * erasable segments of the device's memory map, and that the last sector
 * erased ends at or before STORAGE_BASE. Throws FirmwareError if not.
 * @param {{ segments: MemorySegment[] }} map
 * @param {number} length
 */
export function checkWriteRange(map, length) {
  if (!Number.isInteger(length) || length <= 0 || length > MAX_APP_SIZE) {
    throw new FirmwareError(`Refusing to write ${length} bytes: the size must be 1 to ${MAX_APP_SIZE}.`);
  }
  const segmentAt = (/** @type {number} */ addr) => map.segments.find((s) => s.start <= addr && addr < s.end) ?? null;
  const end = APP_ADDRESS + length;
  let addr = APP_ADDRESS;
  while (addr < end) {
    const seg = segmentAt(addr);
    if (!seg) throw new FirmwareError(`${hex(addr)} is outside the pedal's memory map; refusing to write.`);
    if (!seg.writable || !seg.erasable) throw new FirmwareError(`${hex(addr)} is not writable; refusing to write.`);
    if (!(seg.sectorSize > 0) || seg.end <= addr) throw new FirmwareError('The pedal\'s memory map is malformed; refusing to write.');
    addr = seg.end;
  }
  const last = /** @type {MemorySegment} */ (segmentAt(end - 1));
  const lastSectorEnd = last.start + (Math.floor((end - 1 - last.start) / last.sectorSize) + 1) * last.sectorSize;
  if (lastSectorEnd > STORAGE_BASE) {
    throw new FirmwareError('Writing this file would erase the preset and settings storage; refusing.');
  }
}

/**
 * Of the device's DFU interfaces, the one whose memory map covers the
 * application region. Never one for internal flash only.
 * @template T
 * @param {{ name: string | null, map: { segments: MemorySegment[] } | null, item: T }[]} interfaces
 * @returns {{ name: string, map: { segments: MemorySegment[] }, item: T }}
 */
export function chooseInterface(interfaces) {
  for (const i of interfaces) {
    if (i.name && i.map?.segments.some((s) => s.start <= APP_ADDRESS && APP_ADDRESS < s.end)) {
      return /** @type {any} */ (i);
    }
  }
  const names = interfaces.map((i) => i.name ?? '(unnamed)').join('; ');
  throw new FirmwareError(`The pedal in update mode offers no memory region at ${hex(APP_ADDRESS)}. Its regions: ${names || 'none'}.`);
}
