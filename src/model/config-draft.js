// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { APP_NAME, APP_VERSION } from '../version.js';
import { MAX_KEY_LENGTH, MAX_NAME_LENGTH } from '../link/protocol.js';
import { decodeConfiguration, encodeChainRecord, encodeConfiguration } from '../link/records.js';
import { DecodeError } from '../link/bytes.js';
import { chainToJson, compileChain, compileConfiguration, shortestFloat } from './chain-json.js';
import {
  chainProblems, isInsideSplit, nodeNumberChanges, renumberSound, sharedKnobWarnings, walk, withFileFormat, withNames,
} from './chain-model.js';
import { NOT_MEASURED, chainEffects, checkConfigurationFile, cpuLevel, largerCost, typeCost } from './configuration.js';

/**
 * A configuration being edited (phase 7c): its name, its entries in effect
 * list order and its sounds. Each entry is a single effect, a chain in its
 * JSON form (DaisyFX docs/design/chain-json.md), or a chain kept as its
 * record because the JSON form cannot hold it exactly; such a chain can be
 * renamed, moved, deleted and uploaded, but not edited inside.
 *
 * Every edit is a pure function returning a new draft, and DraftHistory keeps
 * them for undo and redo. Nothing here sends anything to the pedal.
 *
 * No DOM code.
 */

/** @typedef {import('../link/records.js').ChainRecord} ChainRecord */
/** @typedef {import('../link/records.js').ConfigEntry} ConfigEntry */
/** @typedef {import('../link/records.js').Configuration} Configuration */
/** @typedef {import('../link/records.js').Sound} Sound */
/** @typedef {import('./chain-json.js').Problem} Problem */
/** @typedef {import('./configuration.js').TypeCost} TypeCost */
/** @typedef {import('./configuration.js').EntryEffect} EntryEffect */
/** @typedef {import('./chain-model.js').CheckContext} CheckContext */
/** @typedef {import('../link/messages.js').Message} Message */

/**
 * @typedef {{ kind: 'effect', key: string }
 *   | { kind: 'chain', json: Record<string, any> }
 *   | { kind: 'record', record: ChainRecord, reasons: string[] }} DraftEntry
 */

/**
 * @typedef {object} Draft
 * @property {string} name
 * @property {DraftEntry[]} entries In effect list order
 * @property {Sound[]} sounds
 * @property {number} removedSounds Sounds the edits took away with their chains
 * @property {number} [removedValues] Sound values the edits dropped, on nodes or controls that went
 * @property {Map<string, string>} running Each chain's record, as hex, when it
 *   was read from the pedal: a chain still the same uses the pedal's own
 *   measurement in the estimate
 */

/** @param {DraftEntry} e */
export function entryKey(e) {
  if (e.kind === 'effect') return e.key;
  return e.kind === 'chain' ? e.json.key : e.record.key;
}

/** @param {DraftEntry} e @param {Map<string, { name: string }>} [names] Names of effect types */
export function entryName(e, names) {
  if (e.kind === 'effect') return names?.get(e.key)?.name ?? e.key;
  return e.kind === 'chain' ? e.json.name : e.record.name;
}

/** @param {Uint8Array} b */
const hex = (b) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');

/** An empty draft. @param {string} [name] @returns {Draft} */
export function newDraft(name = 'New configuration') {
  return { name, entries: [], sounds: [], removedSounds: 0, running: new Map() };
}

/**
 * A chain record as a draft entry: its JSON form if it has one.
 * @param {ChainRecord} record @returns {DraftEntry}
 */
function chainEntry(record) {
  const r = chainToJson(record);
  return r.json ? { kind: 'chain', json: r.json } : { kind: 'record', record, reasons: r.problems.map((p) => p.text) };
}

/**
 * A draft of a configuration record, such as the one the pedal runs.
 * @param {Configuration | { name: string, chains: ConfigEntry[], sounds: Sound[] }} cfg
 * @param {{ fromPedal?: boolean }} [opts] Remember the chains as the pedal runs them
 * @returns {Draft}
 */
export function draftFromConfiguration(cfg, opts = {}) {
  /** @type {Map<string, string>} */
  const running = new Map();
  const entries = cfg.chains.map((e) => {
    if (e.kind === 'effect') return /** @type {DraftEntry} */ ({ kind: 'effect', key: e.key });
    if (opts.fromPedal) running.set(e.key, hex(encodeChainRecord(e.chain)));
    return chainEntry(e.chain);
  });
  return { name: cfg.name, entries, sounds: structuredClone(cfg.sounds), removedSounds: 0, running };
}

/**
 * @typedef {object} OpenResult
 * @property {Draft | null} draft
 * @property {string[]} problems Why it could not be opened
 */

/**
 * Opens a configuration file: DaisyFX's JSON form (`.json`, or text starting
 * with "{") or a configuration record (`.bin`). In JSON, every chain is
 * written out in full.
 * @param {string} fileName @param {Uint8Array} bytes
 * @returns {OpenResult}
 */
export function openFile(fileName, bytes) {
  const looksJson = /\.json$/i.test(fileName) || bytes[0] === 0x7b;
  if (!looksJson) {
    try {
      return { draft: draftFromConfiguration(decodeConfiguration(bytes)), problems: [] };
    } catch (err) {
      if (!(err instanceof DecodeError) && !(err instanceof RangeError)) throw err;
      return { draft: null, problems: [`This is not a configuration file this app can read: ${err.message}.`] };
    }
  }
  let json;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (err) {
    return { draft: null, problems: [`This is not a JSON file: ${/** @type {Error} */ (err).message}.`] };
  }
  const compiled = compileConfiguration(json);
  if (!compiled.configuration) return { draft: null, problems: compiled.problems.map((p) => p.text) };
  // Keep each chain as the file writes it
  const cfg = compiled.configuration;
  const entries = cfg.chains.map((e, i) => (e.kind === 'effect'
    ? /** @type {DraftEntry} */ ({ kind: 'effect', key: e.key })
    : /** @type {DraftEntry} */ ({ kind: 'chain', json: structuredClone(json.chains[i].chain) })));
  return { draft: { name: cfg.name, entries, sounds: cfg.sounds, removedSounds: 0, running: new Map() }, problems: [] };
}

// ---------------------------------------------------------------- writing

/**
 * @typedef {object} Built
 * @property {{ name: string, chains: ConfigEntry[], sounds: Sound[] } | null} configuration
 * @property {Problem[]} problems
 */

/**
 * The draft as a configuration record's contents, if it can be written.
 * @param {Draft} d @returns {Built}
 */
export function buildConfiguration(d) {
  /** @type {Problem[]} */
  const problems = [];
  /** @type {ConfigEntry[]} */
  const chains = [];
  for (const e of d.entries) {
    if (e.kind === 'effect') chains.push({ kind: 'effect', key: e.key });
    else if (e.kind === 'record') chains.push({ kind: 'chain', key: e.record.key, chain: e.record });
    else {
      const r = compileChain(e.json);
      problems.push(...r.problems);
      if (r.record) chains.push({ kind: 'chain', key: r.record.key, chain: r.record });
    }
  }
  problems.push(...draftStructureProblems(d));
  return { configuration: problems.length ? null : { name: d.name, chains, sounds: d.sounds }, problems };
}

/**
 * What the record cannot hold, apart from the chains themselves.
 * @param {Draft} d @returns {Problem[]}
 */
function draftStructureProblems(d) {
  /** @type {Problem[]} */
  const problems = [];
  if (!/^[\x20-\x7e]{1,23}$/.test(d.name)) {
    problems.push({ text: `The configuration’s name must be 1 to ${MAX_NAME_LENGTH} printable ASCII characters.` });
  }
  const keys = new Set();
  for (const e of d.entries) {
    const key = entryKey(e);
    if (keys.has(key)) problems.push({ text: `Two entries have the key “${key}”; keys must be unique.` });
    keys.add(key);
  }
  d.sounds.forEach((s, i) => {
    if (!keys.has(s.chain)) problems.push({ text: `Sound ${i + 1} (${s.name || 'no name'}) is on “${s.chain}”, which this configuration does not have.` });
  });
  return problems;
}

/**
 * The draft as a configuration record, or why it cannot be written.
 * @param {Draft} d @returns {{ bytes: Uint8Array | null, problems: Problem[] }}
 */
export function draftBytes(d) {
  const built = buildConfiguration(d);
  if (!built.configuration) return { bytes: null, problems: built.problems };
  try {
    return { bytes: encodeConfiguration(built.configuration), problems: [] };
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    return { bytes: null, problems: [{ text: err.message }] };
  }
}

/** A chain's fields, and its controls' and mappings', in the order the app writes them from a record (chainToJson); others after. */
const CHAIN_FIELDS = ['key', 'name', 'author', 'licence', 'format', 'requires', 'schema', 'envelope', 'pulse', 'tempo', 'tree', 'fixed', 'start', 'controls'];
const CONTROL_FIELDS = ['id', 'name', 'kind', 'min', 'max', 'default', 'options', 'wrap', 'knob', 'step', 'reversed', 'macro', 'primary',
  'row', 'scale', 'tempoName', 'modeToggle', 'tempoLink', 'map'];
const MAPPING_FIELDS = ['to', 'id', 'kind', 'scale', 'offset', 'when'];

/** @param {Record<string, any>} obj @param {string[]} order */
function ordered(obj, order) {
  const keys = [...order.filter((k) => k in obj), ...Object.keys(obj).filter((k) => !order.includes(k))];
  return Object.fromEntries(keys.map((k) => [k, structuredClone(obj[k])]));
}

/**
 * A chain as a file has it, however it was edited: its fields, its
 * controls' and its mappings' in one order, so the same chain is always
 * saved the same way.
 * @param {Record<string, any>} json
 */
function inFieldOrder(json) {
  const out = ordered(withFileFormat(json), CHAIN_FIELDS);
  if (Array.isArray(out.controls)) {
    out.controls = out.controls.map((/** @type {any} */ c) => {
      const oc = ordered(c, CONTROL_FIELDS);
      if (Array.isArray(oc.map)) oc.map = oc.map.map((/** @type {any} */ m) => ordered(m, MAPPING_FIELDS));
      return oc;
    });
  }
  return out;
}

/**
 * The draft in DaisyFX's JSON form, each chain written out. A chain kept as a
 * record cannot be written as JSON, so the draft is then saved as `.bin` only.
 * @param {Draft} d @returns {{ json: Record<string, any> | null, problems: Problem[] }}
 */
export function draftJson(d) {
  const built = buildConfiguration(d);
  const problems = [...built.problems];
  for (const e of d.entries) {
    if (e.kind === 'record') problems.push({ text: `Chain “${e.record.key}” can be saved only as a .bin file: ${e.reasons.join(' ')}` });
  }
  if (problems.length) return { json: null, problems };
  /** @type {Map<string, number | null>} */
  const schemas = new Map();
  const chains = d.entries.map((e) => {
    if (e.kind === 'effect') { schemas.set(e.key, null); return { effect: e.key }; }
    const json = /** @type {{ json: Record<string, any> }} */ (e).json;
    schemas.set(json.key, json.schema ?? 1);
    return { chain: inFieldOrder(json) };
  });
  const sounds = d.sounds.map((s) => {
    /** @type {Record<string, any>} */
    const out = { chain: s.chain };
    if (s.name) out.name = s.name;
    if (s.flags & 1) out.useTempo = true;
    if (s.values.length) {
      if (schemas.get(s.chain) !== s.schemaVersion) out.schema = s.schemaVersion;
      out.values = s.values.map((v) => ({ node: v.node, id: v.id, value: shortestFloat(v.value) }));
    }
    return out;
  });
  /** @type {Record<string, any>} */
  const json = { name: d.name };
  // The app that wrote the file, for readers (DaisyFX's JSON form; phase 13c)
  json.app = { name: APP_NAME, version: APP_VERSION };
  if (chains.length) json.chains = chains;
  if (sounds.length) json.sounds = sounds;
  return { json, problems: [] };
}

// ---------------------------------------------------------------- edits

/** @param {Draft} d @returns {Draft} */
const copy = (d) => ({ ...d, entries: [...d.entries], sounds: [...d.sounds] });

/**
 * A key no entry uses and none of `reserved` (such as the pedal's effect type
 * keys, which a chain should not share), from `base`.
 * @param {Draft} d @param {string} base @param {Iterable<string>} [reserved]
 */
export function freeKey(d, base, reserved = []) {
  const used = new Set([...d.entries.map(entryKey), ...reserved]);
  const stem = (base.replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '') || 'chain').slice(0, MAX_KEY_LENGTH);
  if (!used.has(stem)) return stem;
  for (let n = 2; ; n++) {
    const suffix = `_${n}`;
    const key = `${stem.slice(0, MAX_KEY_LENGTH - suffix.length)}${suffix}`;
    if (!used.has(key)) return key;
  }
}

/** @param {Draft} d @param {string} name */
export function setName(d, name) {
  return { ...d, name };
}

/**
 * Adds a single effect, built without a chain around it.
 * @param {Draft} d @param {string} key @param {number} [index]
 */
export function addEffect(d, key, index) {
  if (d.entries.some((e) => entryKey(e) === key)) throw new RangeError(`the configuration already has “${key}”`);
  const out = copy(d);
  out.entries.splice(index ?? out.entries.length, 0, { kind: 'effect', key });
  return out;
}

/**
 * The effect types a configuration does not list as single effects, in the
 * order given. An entry's key is unique, so each can be there once.
 * @param {Draft} d @param {readonly string[]} types The pedal's type keys
 */
export function missingEffects(d, types) {
  const have = new Set(d.entries.map((e) => entryKey(e)));
  return types.filter((k) => !have.has(k));
}

/**
 * Where an entry went after one edit, undo or redo: it is found by its key,
 * or at the same place if the edit changed only its key.
 * @param {Draft} before @param {Draft} after @param {number} index
 * @returns {number} Its index, or -1 if it is gone
 */
export function followEntry(before, after, index) {
  const was = before.entries[index];
  if (!was) return -1;
  const at = after.entries.findIndex((e) => entryKey(e) === entryKey(was));
  if (at >= 0) return at;
  const now = after.entries[index];
  const renamed = after.entries.length === before.entries.length && !!now && now.kind === was.kind
    && !before.entries.some((e) => entryKey(e) === entryKey(now));
  return renamed ? index : -1;
}

/**
 * Adds a new chain: a series block holding one effect. Its key is never the
 * effect's own, nor one of `reserved`.
 * @param {Draft} d @param {string} effectKey @param {string} [name] @param {Iterable<string>} [reserved]
 */
export function addChain(d, effectKey, name, reserved = []) {
  const key = freeKey(d, `${effectKey.slice(0, MAX_KEY_LENGTH - 6)}_chain`, [effectKey, ...reserved]);
  const out = copy(d);
  out.entries.push({
    kind: 'chain',
    json: { key, name: (name ?? `New ${effectKey}`).slice(0, MAX_NAME_LENGTH), tree: { series: [{ effect: effectKey, as: effectKey }] } },
  });
  return out;
}

/**
 * Copies a chain under a new key and name. Its sounds stay with the original.
 * @param {Draft} d @param {number} index @param {Iterable<string>} [reserved] Keys not to use
 */
export function duplicateEntry(d, index, reserved = []) {
  const e = d.entries[index];
  if (!e || e.kind === 'effect') throw new RangeError('only a chain can be duplicated');
  const key = freeKey(d, entryKey(e), reserved);
  const name = `${entryName(e)} copy`.slice(0, MAX_NAME_LENGTH);
  /** @type {DraftEntry} */
  const dup = e.kind === 'chain'
    ? { kind: 'chain', json: { ...structuredClone(e.json), key, name } }
    : { kind: 'record', record: { ...structuredClone(e.record), key, name }, reasons: e.reasons };
  const out = copy(d);
  out.entries.splice(index + 1, 0, dup);
  return out;
}

/**
 * Adds a chain from a file of its own: a chain in DaisyFX's JSON form, as
 * `chainFile()` writes it and as DaisyFX keeps its standard chains
 * (`chains/<key>.json`). It goes in at the end, as the file has it; if its key
 * is taken, or is one of `reserved`, it gets a free one and `renamedFrom`
 * says what it was. A configuration file is not a chain, and is refused with
 * a hint.
 * @param {Draft} d @param {Uint8Array} bytes @param {Iterable<string>} [reserved] Keys not to use
 * @returns {{ draft: Draft | null, problems: string[], renamedFrom: string | null }}
 */
export function addChainFile(d, bytes, reserved = []) {
  let json;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (err) {
    return { draft: null, problems: [`This is not a JSON file: ${/** @type {Error} */ (err).message}.`], renamedFrom: null };
  }
  if (json && typeof json === 'object' && !Array.isArray(json) && 'chains' in json) {
    return { draft: null, problems: ['This is a configuration, not a chain. Open it with Open file in editor, or upload it from the Configuration tab.'], renamedFrom: null };
  }
  const compiled = compileChain(json);
  if (!compiled.record) return { draft: null, problems: compiled.problems.map((p) => p.text), renamedFrom: null };
  const own = structuredClone(json);
  const key = freeKey(d, own.key, reserved);
  const renamedFrom = key === own.key ? null : own.key;
  own.key = key;
  const out = copy(d);
  out.entries.push({ kind: 'chain', json: own });
  return { draft: out, problems: [], renamedFrom };
}

/**
 * One chain in DaisyFX's JSON form, as a file of its own, to add to another
 * configuration with `addChainFile()`. A chain kept only as its record
 * cannot be written as JSON.
 * @param {Draft} d @param {number} index
 * @returns {{ json: Record<string, any> | null, problems: string[] }}
 */
export function chainFile(d, index) {
  const e = d.entries[index];
  if (!e || e.kind !== 'chain') {
    const why = e?.kind === 'record' ? ` ${e.reasons.join(' ')}` : '';
    return { json: null, problems: [`Only a chain written as JSON can be saved as a chain file.${why}`] };
  }
  const compiled = compileChain(e.json);
  if (!compiled.record) return { json: null, problems: compiled.problems.map((p) => p.text) };
  return { json: inFieldOrder(e.json), problems: [] };
}

/**
 * Changes a chain's key or name. Sounds on it follow a new key.
 * @param {Draft} d @param {number} index @param {{ key?: string, name?: string }} change
 */
export function renameEntry(d, index, change) {
  const e = d.entries[index];
  if (!e || e.kind === 'effect') throw new RangeError('a single effect keeps its type’s key and name');
  const oldKey = entryKey(e);
  const key = change.key ?? oldKey;
  if (key !== oldKey && d.entries.some((x) => entryKey(x) === key)) throw new RangeError(`the key “${key}” is already used`);
  const name = change.name ?? entryName(e);
  const out = copy(d);
  out.entries[index] = e.kind === 'chain'
    ? { kind: 'chain', json: { ...e.json, key, name } }
    : { ...e, record: { ...e.record, key, name } };
  if (key !== oldKey) out.sounds = out.sounds.map((s) => (s.chain === oldKey ? { ...s, chain: key } : s));
  return out;
}

/** Moves an entry to another place in the effect list. @param {Draft} d @param {number} from @param {number} to */
export function moveEntry(d, from, to) {
  if (from < 0 || from >= d.entries.length) throw new RangeError(`no entry ${from}`);
  const out = copy(d);
  const [e] = out.entries.splice(from, 1);
  out.entries.splice(Math.max(0, Math.min(to, out.entries.length)), 0, e);
  return out;
}

/**
 * Takes an entry away, with the sounds on it.
 * @param {Draft} d @param {number} index
 * @returns {{ draft: Draft, removedSounds: number }}
 */
export function removeEntry(d, index) {
  const e = d.entries[index];
  if (!e) throw new RangeError(`no entry ${index}`);
  const key = entryKey(e);
  const out = copy(d);
  out.entries.splice(index, 1);
  out.sounds = d.sounds.filter((s) => s.chain !== key);
  const removed = d.sounds.length - out.sounds.length;
  out.removedSounds = d.removedSounds + removed;
  return { draft: out, removedSounds: removed };
}

/**
 * Applies an edit to a chain held as JSON, and carries its sounds' values
 * across: values follow their nodes to new numbers, and values on nodes or
 * controls that went are dropped and counted. Nodes are named first (which
 * does not change the record), so each can be followed. Pass `renumber:
 * false` for an edit that keeps node numbers, such as a rename, which
 * matching by name would otherwise mistake for a removal. Pass
 * `controlIds` (old ID to new) when a control's ID changes, so values on it
 * (node 0) follow it.
 * @param {Draft} d @param {number} index
 * @param {(chain: Record<string, any>) => Record<string, any>} edit
 * @param {{ renumber?: boolean, controlIds?: Map<number, number> }} [opts]
 * @returns {{ draft: Draft, droppedValues: number }}
 */
export function editChain(d, index, edit, opts = {}) {
  const e = d.entries[index];
  if (!e || e.kind !== 'chain') throw new RangeError('only a chain held as JSON can be edited');
  const before = withNames(e.json);
  const after = withFileFormat(edit(before));
  if (after === before && after === e.json) return { draft: d, droppedValues: 0 };
  const out = copy(d);
  out.entries[index] = { kind: 'chain', json: after };
  let dropped = 0;
  const moved = opts.controlIds;
  if (opts.renumber !== false || moved?.size) {
    const changes = nodeNumberChanges(before, after);
    const ids = new Set((after.controls ?? []).map((/** @type {any} */ c) => c.id));
    out.sounds = d.sounds.map((s) => {
      if (s.chain !== after.key) return s;
      let sound = s;
      if (moved?.size) {
        sound = { ...s, values: s.values.map((v) => (v.node === 0 && moved.has(v.id) ? { ...v, id: /** @type {number} */ (moved.get(v.id)) } : v)) };
      }
      if (opts.renumber !== false) {
        const r = renumberSound(sound, changes, ids);
        dropped += r.dropped;
        sound = r.sound;
      }
      const same = sound.values.length === s.values.length && sound.values.every((v, i) => v.node === s.values[i].node && v.id === s.values[i].id);
      return same ? s : sound;
    });
  }
  out.removedValues = (d.removedValues ?? 0) + dropped;
  return { draft: out, droppedValues: dropped };
}

// ---------------------------------------------------------------- checks

/**
 * @typedef {object} PedalFacts What the pedal reported, for the checks and the estimate
 * @property {Message | null} limits LIMITS
 * @property {TypeCost[] | null} types COSTS table 0
 * @property {{ key: string, heap: number, external: number, defaultCost: number, maxCost: number }[] | null} chains
 *   COSTS table 1, each with its effect's key
 * @property {Map<string, import('./type-catalogue.js').EffectType>} [described] Types described so far
 * @property {import('./panel.js').Panel | null} [panel] The pedal's knobs and rows, from INFO
 */

/**
 * Everything wrong with the draft: what the record cannot hold, the pedal's
 * limits, unknown types, pool limits, and each chain checked against the
 * descriptions of its effect types. `warnings` are the processor estimates,
 * as phase 6e gives them for a file.
 * @param {Draft} d @param {PedalFacts | null} pedal
 * @returns {{ problems: Problem[], warnings: string[] }}
 */
export function draftProblems(d, pedal) {
  const { bytes, problems } = draftBytes(d);
  /** @type {string[]} */
  let warnings = [];
  if (bytes && pedal) {
    const check = checkConfigurationFile(bytes, { limits: pedal.limits, types: pedal.types });
    problems.push(...check.problems.map((text) => ({ text })));
    warnings = check.warnings;
  } else if (!d.entries.length) {
    problems.push({ text: 'It has no chains; the pedal refuses a configuration without any.' });
  }
  warnings.push(...soundFitWarnings(d));
  for (const e of d.entries) if (e.kind === 'chain') warnings.push(...sharedKnobWarnings(e.json));
  if (pedal) {
    /** @type {CheckContext} */
    const ctx = {
      types: pedal.described,
      knownKeys: pedal.types ? new Set(pedal.types.map((t) => t.key)) : undefined,
      panel: pedal.panel,
    };
    for (const e of d.entries) {
      if (e.kind !== 'chain') continue;
      // Structure, limits and type keys are reported for the whole file above.
      for (const p of chainProblems(e.json, ctx)) {
        if (!problems.some((q) => q.text === p.text) && !/the pedal has no effect type/.test(p.text)) problems.push(p);
      }
    }
  }
  return { problems, warnings };
}

/**
 * Sounds whose values on a chain's controls (node 0) no longer fit them, for a
 * chain held as JSON with the sound's schema version: an unknown control, or
 * a value outside its range or not whole where it must be. `PUT_SOUNDS`
 * refuses such a sound; a configuration upload stores it, and from protocol
 * version 15 the pedal keeps it as invalid (shown Invalid, audio passed
 * through), so this is a warning. Values on effects inside the chain are not
 * checked here.
 * @param {Draft} d
 * @returns {string[]}
 */
export function soundFitWarnings(d) {
  /** @type {string[]} */
  const out = [];
  const chains = new Map(d.entries.filter((e) => e.kind === 'chain').map((e) => [entryKey(e), /** @type {Record<string, any>} */ (e.json)]));
  for (const s of d.sounds) {
    const chain = chains.get(s.chain);
    if (!chain || !s.values.length || s.schemaVersion !== (chain.schema ?? 1)) continue;
    const controls = new Map((chain.controls ?? []).map((/** @type {any} */ c) => [c.id, c]));
    const bad = [];
    for (const v of s.values) {
      if (v.node !== 0) continue;
      const c = controls.get(v.id);
      if (!c) { bad.push(`control ${v.id}, which it no longer has`); continue; }
      const kind = c.kind ?? 'value';
      const lo = kind === 'enum' ? 0 : c.min;
      const hi = kind === 'enum' ? (c.options ?? []).length - 1 : c.max;
      const whole = kind === 'enum' || kind === 'integer';
      if (!(v.value >= lo && v.value <= hi) || (whole && !Number.isInteger(v.value))) {
        bad.push(`${c.name} (${shortestFloat(v.value)}, now ${shortestFloat(lo)} to ${shortestFloat(hi)}${whole ? ', whole numbers' : ''})`);
      }
    }
    if (bad.length) {
      out.push(`Sound “${s.name || chain.name}” has values that no longer fit ${chain.name}: ${bad.join('; ')}. The pedal keeps the sound but shows it as Invalid and passes the signal through unchanged. Change the control back if the sound should still play.`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- estimate

/**
 * @typedef {object} ChainEstimate
 * @property {string} key
 * @property {string} name
 * @property {number} cpu Per mille: the larger of defaults and maximum; NOT_MEASURED if unknown
 * @property {'ok' | 'warn' | 'refuse' | 'unmeasured'} level
 * @property {number | null} heap Bytes, null if unknown
 * @property {boolean} measured The pedal's own figures for this chain as it runs now
 */

/**
 * @typedef {object} Capacity
 * @property {ChainEstimate[]} chains
 * @property {{ key: string, uses: number, limit: number, over: boolean }[]} types Instances against each pool
 * @property {number | null} heapNeeded Bytes, for every chain at once
 * @property {number | null} heapAvailable The app's estimate of what a configuration can have
 */

/**
 * Estimates what the draft needs from the pedal. A chain the pedal runs now,
 * unchanged, uses its own measurement (COSTS table 1); any other is the sum of
 * its effect types' figures (table 0; the mono ones for an effect inside a
 * split), as the pedal measures a chain only when it builds it.
 *
 * Heap available is the app's estimate, not a figure the protocol gives: the
 * heap free now, plus what the running chains take, less the reserve.
 * @param {Draft} d @param {PedalFacts} pedal
 * @returns {Capacity}
 */
export function capacity(d, pedal) {
  const byType = new Map((pedal.types ?? []).map((t) => [t.key, t]));
  const measured = new Map((pedal.chains ?? []).map((c) => [c.key, c]));
  /** @type {Map<string, number>} */
  const uses = new Map();
  let heapNeeded = /** @type {number | null} */ (0);
  const chains = d.entries.map((e) => {
    const key = entryKey(e);
    const effects = entryEffects(e);
    const types = effects.map((x) => x.key);
    for (const k of types) uses.set(k, (uses.get(k) ?? 0) + 1);
    const record = e.kind === 'effect' ? null : e.kind === 'record' ? e.record : compileChain(e.json).record;
    const own = measured.get(key);
    const same = e.kind === 'effect' || (record !== null && d.running.get(key) === hex(encodeChainRecord(record)));
    /** @type {ChainEstimate} */
    let est;
    if (own && same) {
      const cpu = largerCost(own);
      est = { key, name: entryName(e, pedal.described), cpu, level: levelOf(cpu, pedal.limits), heap: own.heap, measured: true };
    } else {
      const figures = types.map((k) => byType.get(k));
      const cpu = effects.reduce((a, x) => {
        const t = byType.get(x.key);
        const cost = t ? typeCost(t, x.mono) : NOT_MEASURED;
        return a === NOT_MEASURED || cost === NOT_MEASURED ? NOT_MEASURED : a + cost;
      }, 0);
      const heap = figures.every(Boolean) ? figures.reduce((a, t) => a + /** @type {TypeCost} */ (t).heap, 0) : null;
      est = { key, name: entryName(e, pedal.described), cpu, level: levelOf(cpu, pedal.limits), heap, measured: false };
    }
    heapNeeded = heapNeeded === null || est.heap === null ? null : heapNeeded + est.heap;
    return est;
  });
  const typeRows = [...uses].map(([key, n]) => {
    const limit = byType.get(key)?.limit ?? 255;
    return { key, uses: n, limit, over: limit !== 255 && n > limit };
  });
  const limits = pedal.limits;
  const heapAvailable = limits && pedal.chains
    ? limits.heapFree + pedal.chains.reduce((a, c) => a + c.heap, 0) - limits.heapReserve
    : null;
  return { chains, types: typeRows, heapNeeded, heapAvailable };
}

/** @param {number} cpu @param {Message | null} limits */
function levelOf(cpu, limits) {
  if (cpu === NOT_MEASURED) return 'unmeasured';
  return limits ? cpuLevel(cpu, limits) : 'ok';
}

/**
 * The effects an entry builds, each with its type key and whether it runs one
 * channel only, inside a split.
 * @param {DraftEntry} e @returns {EntryEffect[]}
 */
function entryEffects(e) {
  if (e.kind === 'effect') return [{ key: e.key, mono: false }];
  if (e.kind === 'record') return chainEffects(e.record);
  try {
    return walk(e.json).filter((x) => 'effect' in x.node).map((x) => ({ key: String(x.node.effect), mono: isInsideSplit(e.json, x.path) }));
  } catch {
    return [];
  }
}

/** Effect type keys an entry builds. @param {DraftEntry} e @returns {string[]} */
export const entryTypeKeys = (e) => entryEffects(e).map((x) => x.key);

/**
 * A short description of an entry: what it is and what it holds.
 * @param {DraftEntry} e
 */
export function entrySummary(e) {
  if (e.kind === 'effect') return 'A single effect.';
  const types = entryTypeKeys(e);
  const controls = e.kind === 'chain' ? (e.json.controls ?? []).length : e.record.controls.length;
  const kept = e.kind === 'record' ? ' Kept as its record: it can be moved, renamed and uploaded, but not edited.' : '';
  return `A chain of ${types.length} effect${types.length === 1 ? '' : 's'} (${[...new Set(types)].join(', ')}), with ${controls} control${controls === 1 ? '' : 's'}.${kept}`;
}

/** The chain records the pedal runs, by key, from a configuration read from it. @param {Configuration} cfg */
export function chainsByKey(cfg) {
  /** @type {Map<string, ChainRecord>} */
  const out = new Map();
  for (const e of cfg.chains) if (e.kind === 'chain') out.set(e.key, e.chain);
  return out;
}

// ---------------------------------------------------------------- history

/** Drafts for undo and redo, and whether the current one is saved. */
export class DraftHistory {
  /** @param {Draft} initial */
  constructor(initial) {
    /** @type {Draft[]} */
    this.stack = [initial];
    this.index = 0;
    this.savedIndex = 0;
  }

  get current() { return this.stack[this.index]; }
  get canUndo() { return this.index > 0; }
  get canRedo() { return this.index < this.stack.length - 1; }
  get dirty() { return this.index !== this.savedIndex; }

  /** @param {Draft} d */
  push(d) {
    if (d === this.current) return;
    this.stack.splice(this.index + 1);
    if (this.savedIndex > this.index) this.savedIndex = -1;
    this.stack.push(d);
    this.index++;
  }

  undo() { if (this.canUndo) this.index--; return this.current; }
  redo() { if (this.canRedo) this.index++; return this.current; }
  markSaved() { this.savedIndex = this.index; }
}
