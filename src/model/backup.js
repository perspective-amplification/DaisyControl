// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { presetRecordProblems } from '../link/messages.js';
import { MAX_PRESET_ENTRIES, PRESET_SLOTS, PresetStatus } from '../link/protocol.js';
import { platformName } from './connection.js';
import { recordProblem, recordsEqual } from './presets.js';

/** @typedef {import('../link/messages.js').PresetRecord} PresetRecord */
/** @typedef {import('./presets.js').Slot} Slot */
/** @typedef {import('./effect.js').Effect} Effect */

/**
 * The preset backup file: JSON, described in docs/design/preset-backup.md.
 * Slots are numbered from 1 in the file, as the app shows them.
 */
export const BACKUP_FORMAT = 'daisycontrol-presets';
export const BACKUP_VERSION = 1;

const STATUS_TEXT = { [PresetStatus.EMPTY]: 'empty', [PresetStatus.VALID]: 'valid', [PresetStatus.INVALID]: 'invalid' };

export class BackupError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'BackupError';
  }
}

/**
 * One slot of a backup file, as read.
 * @typedef {object} BackupSlot
 * @property {number} slot From 0
 * @property {PresetRecord | null} record Null when empty
 * @property {string | null} effectName As written in the file, for information
 */

/**
 * Makes the backup file's contents.
 * @param {Slot[]} slots All 16, as read from the pedal
 * @param {{ firmwareName: string, firmwareVersion: string, platform: number, protocolVersion: number } | null} info
 * @param {(key: string) => string | null} effectName
 * @param {Date} [now]
 * @returns {string}
 */
export function makeBackup(slots, info, effectName, now = new Date()) {
  if (slots.length !== PRESET_SLOTS || slots.some((s) => !s)) throw new BackupError('Not every slot has been read.');
  const file = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created: now.toISOString(),
    pedal: info ? {
      firmwareName: info.firmwareName,
      firmwareVersion: info.firmwareVersion,
      platform: platformName(info.platform),
      protocolVersion: info.protocolVersion,
    } : null,
    slots: slots.map((s) => {
      const status = STATUS_TEXT[s.status] ?? 'invalid';
      if (!s.record || s.status === PresetStatus.EMPTY) return { slot: s.slot + 1, status: 'empty' };
      return {
        slot: s.slot + 1,
        status,
        effectKey: s.record.effectKey,
        effectName: effectName(s.record.effectKey),
        schemaVersion: s.record.schemaVersion,
        name: s.record.name,
        // Values exactly as the pedal holds them (32-bit floats), so a restore
        // writes back what was backed up.
        values: s.record.entries.map((e) => ({ node: e.node, id: e.id, value: e.value })),
      };
    }),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** A file name for a backup made now. @param {Date} [now] */
export function backupFileName(now = new Date()) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `daisycontrol-presets-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

/** @param {unknown} v */
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Reads a backup file. A file that cannot be used at all throws BackupError;
 * a slot that is malformed is returned with its problem, so the rest can still
 * be restored. Fields the app does not know are ignored.
 * @param {string} text
 * @returns {{ created: string | null, pedal: Record<string, unknown> | null, slots: (BackupSlot & { problem: string | null })[] }}
 */
export function parseBackup(text) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw new BackupError('This is not a DaisyControl preset backup: it is not a JSON file.');
  }
  if (!isObject(file) || file.format !== BACKUP_FORMAT) {
    throw new BackupError('This is not a DaisyControl preset backup.');
  }
  if (!Number.isInteger(file.version) || file.version < 1) throw new BackupError('The backup file has no valid version.');
  if (file.version > BACKUP_VERSION) {
    throw new BackupError(`This backup was made by a newer DaisyControl (file version ${file.version}); this one reads version ${BACKUP_VERSION}.`);
  }
  if (!Array.isArray(file.slots)) throw new BackupError('The backup file has no list of slots.');
  const seen = new Set();
  const slots = [];
  for (const raw of file.slots) {
    if (!isObject(raw) || !Number.isInteger(raw.slot) || raw.slot < 1 || raw.slot > PRESET_SLOTS) {
      throw new BackupError(`The backup file has a slot that is not numbered 1 to ${PRESET_SLOTS}.`);
    }
    if (seen.has(raw.slot)) throw new BackupError(`The backup file has slot ${raw.slot} twice.`);
    seen.add(raw.slot);
    slots.push({ ...readSlot(raw), slot: raw.slot - 1 });
  }
  slots.sort((a, b) => a.slot - b.slot);
  return {
    created: typeof file.created === 'string' ? file.created : null,
    pedal: isObject(file.pedal) ? file.pedal : null,
    slots,
  };
}

/**
 * @param {Record<string, any>} raw
 * @returns {BackupSlot & { problem: string | null }}
 */
function readSlot(raw) {
  const base = { slot: raw.slot - 1, effectName: typeof raw.effectName === 'string' ? raw.effectName : null };
  if (raw.status === 'empty') return { ...base, record: null, problem: null };
  const bad = (/** @type {string} */ problem) => ({ ...base, record: null, problem });
  if (raw.status !== 'valid' && raw.status !== 'invalid') return bad('Its status is not empty, valid or invalid.');
  if (typeof raw.effectKey !== 'string' || typeof raw.name !== 'string' || !Number.isInteger(raw.schemaVersion)) {
    return bad('It is missing its effect, schema version or name.');
  }
  if (!Array.isArray(raw.values) || raw.values.length > MAX_PRESET_ENTRIES) return bad('Its list of values is missing or too long.');
  const entries = [];
  for (const v of raw.values) {
    if (!isObject(v) || !Number.isInteger(v.node) || !Number.isInteger(v.id) || typeof v.value !== 'number'
      || v.node < 0 || v.node > 255 || v.id < 0 || v.id > 255) {
      return bad('One of its values is malformed.');
    }
    entries.push({ node: v.node, id: v.id, value: Math.fround(v.value) });
  }
  const record = { effectKey: raw.effectKey, schemaVersion: raw.schemaVersion, name: raw.name, entries };
  const problems = presetRecordProblems(record);
  if (problems.length) return bad(`Malformed: ${problems.join('; ')}.`);
  return { ...base, record, problem: null };
}

/**
 * One row of the restore preview.
 * @typedef {object} RestoreRow
 * @property {number} slot From 0
 * @property {Slot | null} current On the pedal; null if not read
 * @property {BackupSlot | null} incoming In the file; null if the file does not mention the slot
 * @property {boolean} same The pedal already holds what the file has
 * @property {string | null} problem Why this slot cannot be restored
 * @property {boolean} selectable
 * @property {boolean} selected Ticked by default
 */

/**
 * Compares the file with the pedal, slot by slot, and checks each preset in
 * the file against the pedal's own description of its effect. Slots that
 * differ and are not empty in the file are ticked; emptying a slot is offered
 * but never ticked by default.
 * @param {ReturnType<typeof parseBackup>} backup
 * @param {(Slot | null)[]} pedalSlots
 * @param {(key: string) => Promise<Effect | null>} effectFor
 * @returns {Promise<RestoreRow[]>}
 */
export async function planRestore(backup, pedalSlots, effectFor) {
  const bySlot = new Map(backup.slots.map((s) => [s.slot, s]));
  /** @type {RestoreRow[]} */
  const rows = [];
  for (let slot = 0; slot < PRESET_SLOTS; slot++) {
    const current = pedalSlots[slot] ?? null;
    const incoming = bySlot.get(slot) ?? null;
    let problem = /** @type {string | null} */ (null);
    if (!incoming) problem = 'Not in the file.';
    else if ('problem' in incoming && incoming.problem) problem = /** @type {string} */ (incoming.problem);
    else if (incoming.record) problem = recordProblem(incoming.record, await effectFor(incoming.record.effectKey));
    if (!current && !problem) problem = 'The pedal\'s slot has not been read.';
    const same = !!incoming && !!current && recordsEqual(
      current.status === PresetStatus.EMPTY ? null : current.record, incoming.record,
    );
    const selectable = !problem && !same;
    rows.push({ slot, current, incoming, same, problem, selectable, selected: selectable && !!incoming?.record });
  }
  return rows;
}
