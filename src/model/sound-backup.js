// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { APP_NAME, APP_VERSION } from '../version.js';
import { MAX_SOUNDS, MAX_SOUND_VALUES } from '../link/protocol.js';
import { soundProblems } from '../link/records.js';
import { platformName } from './connection.js';

/** @typedef {import('../link/records.js').Sound} Sound */

/**
 * The sound backup file: JSON, described in docs/design/sound-backup.md.
 */
export const BACKUP_FORMAT = 'daisycontrol-sounds';
export const BACKUP_VERSION = 1;

export class BackupError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'BackupError';
  }
}

/**
 * Makes the backup file's contents.
 * @param {Sound[]} sounds As read from the pedal
 * @param {{ firmwareName: string, firmwareVersion: string, platform: number, protocolVersion: number } | null} info
 * @param {(key: string) => string | null} chainName
 * @param {Date} [now]
 * @returns {string}
 */
export function makeBackup(sounds, info, chainName, now = new Date()) {
  const file = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created: now.toISOString(),
    // The app that wrote the file, for information only (phase 13c)
    app: { name: APP_NAME, version: APP_VERSION },
    pedal: info ? {
      firmwareName: info.firmwareName,
      firmwareVersion: info.firmwareVersion,
      platform: platformName(info.platform),
      protocolVersion: info.protocolVersion,
    } : null,
    sounds: sounds.map((s) => ({
      chain: s.chain,
      chainName: chainName(s.chain),
      name: s.name,
      flags: s.flags,
      schemaVersion: s.schemaVersion,
      // Values exactly as the pedal holds them (32-bit floats), so a restore
      // writes back what was backed up.
      values: s.values.map((v) => ({ node: v.node, id: v.id, value: v.value })),
    })),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** A file name for a backup made now. @param {Date} [now] */
export function backupFileName(now = new Date()) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `daisycontrol-sounds-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** @param {unknown} v @param {number} max */
const isWhole = (v, max) => Number.isInteger(v) && /** @type {number} */ (v) >= 0 && /** @type {number} */ (v) <= max;

/**
 * Reads a backup file. Anything wrong with it throws BackupError with a plain
 * message, naming the sound if it is one sound: the list is written whole,
 * so a file is used whole or not at all. Fields the app does not know are
 * ignored.
 * @param {string} text
 * @returns {{ created: string | null, pedal: Record<string, unknown> | null, sounds: Sound[] }}
 */
export function parseBackup(text) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw new BackupError('This is not a DaisyControl sound backup: it is not a JSON file.');
  }
  if (!isObject(file) || file.format !== BACKUP_FORMAT) {
    if (isObject(file) && file.format === 'daisycontrol-presets') {
      throw new BackupError('This is a preset backup from an older DaisyControl. Pedals now have sounds in place of presets, and preset backups cannot be restored.');
    }
    throw new BackupError('This is not a DaisyControl sound backup.');
  }
  if (!Number.isInteger(file.version) || file.version < 1) throw new BackupError('The backup file has no valid version.');
  if (file.version > BACKUP_VERSION) {
    throw new BackupError(`This backup was made by a newer DaisyControl (file version ${file.version}); this one reads version ${BACKUP_VERSION}.`);
  }
  if (!Array.isArray(file.sounds)) throw new BackupError('The backup file has no list of sounds.');
  if (file.sounds.length < 1 || file.sounds.length > MAX_SOUNDS) {
    throw new BackupError(`The backup file has ${file.sounds.length} sounds; a pedal holds 1 to ${MAX_SOUNDS}.`);
  }
  const sounds = file.sounds.map((/** @type {unknown} */ raw, /** @type {number} */ i) => readSound(raw, i + 1));
  return {
    created: typeof file.created === 'string' ? file.created : null,
    pedal: isObject(file.pedal) ? file.pedal : null,
    sounds,
  };
}

/**
 * @param {unknown} raw
 * @param {number} n Position from 1, for messages
 * @returns {Sound}
 */
function readSound(raw, n) {
  const bad = (/** @type {string} */ why) => new BackupError(`Sound ${n} in the file cannot be used: ${why}`);
  if (!isObject(raw)) throw bad('it is not a sound.');
  if (typeof raw.chain !== 'string' || typeof raw.name !== 'string' || !isWhole(raw.schemaVersion, 0xffff)) {
    throw bad('it is missing its chain, name or schema version.');
  }
  if (!isWhole(raw.flags ?? 0, 0xff)) throw bad('its flags are not a byte.');
  if (!Array.isArray(raw.values) || raw.values.length > MAX_SOUND_VALUES) {
    throw bad(`its list of values is missing or longer than ${MAX_SOUND_VALUES}.`);
  }
  const values = raw.values.map((/** @type {unknown} */ v) => {
    if (!isObject(v) || !isWhole(v.node, 0xff) || !isWhole(v.id, 0xff) || typeof v.value !== 'number') {
      throw bad('one of its values is malformed.');
    }
    return { node: v.node, id: v.id, value: Math.fround(v.value) };
  });
  /** @type {Sound} */
  const sound = { chain: raw.chain, name: raw.name, flags: raw.flags ?? 0, schemaVersion: raw.schemaVersion, values };
  const problems = soundProblems(sound);
  if (problems.length) throw bad(`${problems.join('; ')}.`);
  return sound;
}
