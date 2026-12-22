// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import {
  Binding, ChainNodeKind, ControlFlag, KnobCurve, MacroRole, MappingKind, NONE_U8, ParamFlag, ParamKind,
} from '../link/protocol.js';

/**
 * Effects, a chain and a configuration for the fake pedal. These are
 * FICTIONAL: they are not the effects of DaisyFX or any other firmware, and
 * their names, ranges, controls and costs are made up to exercise every
 * parameter kind, flag and chain feature in the protocol document. Keys start
 * with `demo_` so they can never be mistaken for real effect types.
 */

/** @typedef {import('../link/records.js').ChainRecord} ChainRecord */
/** @typedef {import('../link/records.js').ChainControl} ChainControl */
/** @typedef {import('../link/records.js').Configuration} Configuration */
/** @typedef {import('../link/records.js').Sound} Sound */

/**
 * @typedef {object} FakeParam
 * @property {number} id
 * @property {string} name
 * @property {string} displayName
 * @property {number} kind
 * @property {number} min
 * @property {number} max
 * @property {number} defaultValue
 * @property {number} step
 * @property {number} [flags] PRIMARY, ENUM_WRAPS, REVERSED; DERIVED is set by the pedal in a chain
 * @property {number} [displayRow] Default 255 (hidden)
 * @property {number} [binding] Default none
 * @property {number} [control] Default 255
 * @property {number} [macroRole] Default none
 * @property {string[]} [options] Enum only
 * @property {number} [modeToggle] Time only
 */

/**
 * A primitive effect type.
 * @typedef {object} FakeEffectType
 * @property {string} key
 * @property {string} name
 * @property {number} schemaVersion
 * @property {FakeParam[]} params
 * @property {number} poolLimit Instances its buffer pool holds; 255 for no pool
 * @property {{ heap: number, external: number, defaultCost: number, maxCost: number, monoDefaultCost: number, monoMaxCost: number }} cost Made-up figures; the mono ones are for one side of a split
 */

/** @type {FakeEffectType} */
const delay = {
  key: 'demo_delay',
  name: 'Demo Delay',
  schemaVersion: 1,
  params: [
    { id: 1, name: 'Mix', displayName: 'K1 Mix', kind: ParamKind.VALUE, min: 0, max: 1, defaultValue: 0.35, step: 0.01,
      flags: ParamFlag.PRIMARY, displayRow: 0, binding: Binding.KNOB, control: 0, macroRole: MacroRole.MIX },
    { id: 2, name: 'Feedback', displayName: 'K2 Feedback', kind: ParamKind.VALUE, min: 0, max: 0.95, defaultValue: 0.4, step: 0.01,
      flags: ParamFlag.PRIMARY, displayRow: 1, binding: Binding.KNOB, control: 1, macroRole: MacroRole.FEEDBACK },
    { id: 3, name: 'Time', displayName: 'Time', kind: ParamKind.TIME, min: 20, max: 1500, defaultValue: 400, step: 10,
      displayRow: 2, modeToggle: 5 },
    { id: 4, name: 'Subdivision', displayName: 'Subdivision', kind: ParamKind.ENUM, min: 0, max: 3, defaultValue: 0, step: 1,
      flags: ParamFlag.PRIMARY | ParamFlag.ENUM_WRAPS, displayRow: 3,
      macroRole: MacroRole.SUBDIVISION, options: ['1/4', '1/8', 'Dotted 1/8', '1/16'] },
    { id: 5, name: 'Tempo mode', displayName: 'Tempo mode', kind: ParamKind.ENUM, min: 0, max: 1, defaultValue: 0, step: 1,
      displayRow: 4, options: ['Free', 'Tempo'] },
    { id: 6, name: 'Repeat limit', displayName: 'Repeat limit', kind: ParamKind.INTEGER, min: 0, max: 16, defaultValue: 0, step: 1 },
  ],
  poolLimit: 4,
  cost: { heap: 640, external: 288000, defaultCost: 45, maxCost: 60, monoDefaultCost: 30, monoMaxCost: 40 },
};

/** @type {FakeEffectType} */
const tremolo = {
  key: 'demo_tremolo',
  name: 'Demo Tremolo',
  schemaVersion: 2,
  params: [
    { id: 1, name: 'Depth', displayName: 'K1 Depth', kind: ParamKind.VALUE, min: 0, max: 1, defaultValue: 0.5, step: 0.01,
      flags: ParamFlag.PRIMARY, displayRow: 0, binding: Binding.KNOB, control: 0, macroRole: MacroRole.DEPTH },
    { id: 2, name: 'Rate', displayName: 'K2 Rate', kind: ParamKind.VALUE, min: 0.1, max: 12, defaultValue: 4, step: 0.1,
      flags: ParamFlag.PRIMARY, displayRow: 1, binding: Binding.KNOB, control: 1, macroRole: MacroRole.RATE },
    { id: 3, name: 'Shape', displayName: 'Shape', kind: ParamKind.ENUM, min: 0, max: 2, defaultValue: 0, step: 1,
      flags: ParamFlag.REVERSED, displayRow: 2,
      options: ['Sine', 'Triangle', 'Square'] },
  ],
  poolLimit: NONE_U8,
  cost: { heap: 220, external: 0, defaultCost: 18, maxCost: 22, monoDefaultCost: 10, monoMaxCost: 12 },
};

/** Every primitive fake effect type, by key, in key order. @type {Readonly<Record<string, FakeEffectType>>} */
/**
 * The fake pedal's panel, as DaisyFX's INFO gives it (docs/protocol.md,
 * versions 13, 14 and 17): 6 knobs, 2 encoders, 4 footswitches and 8 display
 * rows (those above the status line), the macro roles on K1 to K5 (mix,
 * depth, rate, feedback, subdivision), and a row limit of 32.
 */
export const DEMO_PANEL = Object.freeze({ knobs: 6, encoders: 2, footswitches: 4, displayRows: 8, rowLimit: 32, roleKnobs: Object.freeze([0, 1, 2, 3, 4]) });

export const DEMO_TYPES = Object.freeze({
  demo_delay: delay,
  demo_tremolo: tremolo,
});

/**
 * @param {Partial<ChainControl> & Pick<ChainControl, 'id' | 'kind' | 'name' | 'min' | 'max' | 'defaultValue'>} c
 * @returns {ChainControl}
 */
function control(c) {
  return {
    flags: 0, binding: Binding.NONE, control: NONE_U8, knobCurve: KnobCurve.LINEAR, macroRole: MacroRole.NONE,
    displayRow: NONE_U8, step: 0.01, displayScale: 1, tempoModeName: '', modeToggle: NONE_U8, tempoLink: NONE_U8,
    options: [], ...c,
  };
}

/** @param {number} control @param {number} node @param {number} id @param {number} scale @param {{ kind?: number, offset?: number, when?: [number, number] }} [o] */
function mapping(control, node, id, scale, o = {}) {
  return {
    control, node, id, kind: o.kind ?? MappingKind.LINEAR, scale, offset: o.offset ?? 0,
    conditionControl: o.when ? o.when[0] : NONE_U8, conditionOption: o.when ? o.when[1] : 0,
  };
}

/**
 * A chain: a tremolo, then two delays in parallel. Nodes in pre-order:
 * 0 the chain (a series block), 1 tremolo, 2 parallel block, 3 delay, 4 delay.
 *
 * Its controls set most inner parameters; the delays' Subdivision, Tempo mode
 * and Repeat limit are left editable, and delay 2's Repeat limit has a
 * starting value of 4 (chain record format 2). Time drives the tremolo's rate
 * through a reciprocal mapping, and delay 2's time depends on Spread through
 * two conditional mappings.
 * @type {ChainRecord}
 */
export const DEMO_CHAIN = Object.freeze({
  format: 2,
  key: 'demo_chain',
  name: 'Demo Chain',
  schemaVersion: 1,
  flags: 0,
  tempoControl: NONE_U8,
  envelopeNode: 1,
  pulseNode: NONE_U8,
  nodes: [
    { kind: ChainNodeKind.SERIES, parent: NONE_U8 },
    { kind: ChainNodeKind.EFFECT, parent: 0, key: 'demo_tremolo' },
    { kind: ChainNodeKind.PARALLEL, parent: 0 },
    { kind: ChainNodeKind.EFFECT, parent: 2, key: 'demo_delay' },
    { kind: ChainNodeKind.EFFECT, parent: 2, key: 'demo_delay' },
  ],
  fixed: [
    { node: 2, id: 128, value: 1 }, // the parallel block's dry level
    { node: 1, id: 3, value: 1 }, // tremolo shape: triangle
    { node: 3, id: 2, value: Math.fround(0.3) },
    { node: 4, id: 2, value: Math.fround(0.3) },
  ],
  controls: [
    control({ id: 1, kind: ParamKind.VALUE, name: 'Mix', min: 0, max: 1, defaultValue: 0.5,
      flags: ControlFlag.PRIMARY, binding: Binding.KNOB, control: 0, macroRole: MacroRole.MIX, displayRow: 0 }),
    control({ id: 2, kind: ParamKind.VALUE, name: 'Depth', min: 0, max: 1, defaultValue: Math.fround(0.3),
      flags: ControlFlag.PRIMARY, binding: Binding.KNOB, control: 1, macroRole: MacroRole.DEPTH, displayRow: 1,
      knobCurve: KnobCurve.SQUARED }),
    control({ id: 3, kind: ParamKind.TIME, name: 'Time', min: 100, max: 1000, defaultValue: 300, step: 10,
      displayRow: 2 }),
    control({ id: 4, kind: ParamKind.ENUM, name: 'Spread', min: 0, max: 1, defaultValue: 0, step: 1,
      flags: ControlFlag.ENUM_WRAPS, displayRow: 254,
      options: [{ display: 'Narrow', label: '' }, { display: 'Wide', label: '' }] }),
  ],
  mappings: [
    mapping(1, 3, 1, 1),
    mapping(1, 4, 1, 0.5),
    mapping(2, 1, 1, 1),
    mapping(3, 1, 2, 1000, { kind: MappingKind.RECIPROCAL }),
    mapping(3, 3, 3, 1),
    mapping(3, 4, 3, 1.5, { when: [4, 0] }),
    mapping(3, 4, 3, 2, { when: [4, 1] }),
  ],
  starts: [{ node: 4, id: 6, value: 4 }],
});

/** Made-up cost of a chain beyond its effects. */
export const DEMO_CHAIN_OVERHEAD = Object.freeze({ heap: 300, external: 0, defaultCost: 4, maxCost: 4 });

/**
 * The fake pedal's built-in configuration: both effects on their own and the
 * chain, with a sound for each at its defaults and two with values.
 * @type {Configuration}
 */
export const DEMO_CONFIGURATION = Object.freeze({
  format: 1,
  name: 'Demo',
  chains: [
    { kind: 'effect', key: 'demo_delay' },
    { kind: 'effect', key: 'demo_tremolo' },
    { kind: 'chain', key: 'demo_chain', chain: DEMO_CHAIN },
  ],
  sounds: [
    { chain: 'demo_delay', name: '', flags: 0, schemaVersion: 1, values: [] },
    { chain: 'demo_delay', name: 'Slapback', flags: 0, schemaVersion: 1,
      values: [{ node: 0, id: 1, value: Math.fround(0.3) }, { node: 0, id: 3, value: 120 }] },
    { chain: 'demo_tremolo', name: '', flags: 0, schemaVersion: 2, values: [] },
    { chain: 'demo_chain', name: '', flags: 0, schemaVersion: 1, values: [] },
    { chain: 'demo_chain', name: 'Wide wobble', flags: 0, schemaVersion: 1,
      values: [{ node: 0, id: 2, value: Math.fround(0.8) }, { node: 0, id: 4, value: 1 }, { node: 3, id: 6, value: 2 }] },
  ],
});

/**
 * The fake pedal's settings, with the IDs, ranges and options of the protocol
 * document's table, laid out as DaisyFX's menu is: heel and toe share the
 * last row (version 19). Defaults and steps are the fake's own choices; the
 * document does not give them all.
 * @param {boolean} amp Whether to include the amp build's settings
 * @returns {FakeParam[]}
 */
export function demoSettings(amp) {
  /** @type {FakeParam[]} */
  const all = [
    { id: 0, name: 'Tuner reference', displayName: 'Tuner Ref', displayRow: 2, kind: ParamKind.VALUE, min: 420, max: 460, defaultValue: 440, step: 1 },
    { id: 1, name: 'Metronome level', displayName: 'K1 Met Vol', displayRow: 0, binding: Binding.KNOB, control: 0, kind: ParamKind.VALUE, min: 0, max: 1, defaultValue: 0.5, step: 0.05 },
    { id: 2, name: 'Metronome sound', displayName: 'K2 Met Mode', displayRow: 1, binding: Binding.KNOB, control: 1, kind: ParamKind.ENUM, min: 0, max: 3, defaultValue: 3, step: 1,
      options: ['Bass', 'Snare', 'High', 'Click'] },
    { id: 3, name: 'Bypass type', displayName: 'Bypass Type', displayRow: 3, kind: ParamKind.ENUM, min: 0, max: 1, defaultValue: 0, step: 1,
      options: ['Pass', 'True'] },
    { id: 4, name: 'Cab rolloff', displayName: 'K3 Cab Roll', displayRow: 4, binding: Binding.KNOB, control: 2, kind: ParamKind.VALUE, min: 2500, max: 7000, defaultValue: 5000, step: 100 },
    { id: 5, name: 'Cab presence', displayName: 'K4 Cab Pres', displayRow: 5, binding: Binding.KNOB, control: 3, kind: ParamKind.VALUE, min: -6, max: 9, defaultValue: 0, step: 0.5 },
    { id: 6, name: 'Cab level', displayName: 'K5 Cab Vol', displayRow: 6, binding: Binding.KNOB, control: 4, kind: ParamKind.VALUE, min: -12, max: 12, defaultValue: 0, step: 0.5 },
    { id: 11, name: 'Cab', displayName: 'Cab', displayRow: 7, kind: ParamKind.ENUM, min: 0, max: 8, defaultValue: 0, step: 1,
      options: ['Filter', 'IR 1', 'IR 2', 'IR 3', 'IR 4', 'IR 5', 'IR 6', 'IR 7', 'IR 8'] },
    { id: 7, name: 'Start On', displayName: 'Start On', displayRow: amp ? 8 : 4, kind: ParamKind.ENUM, min: 0, max: 1, defaultValue: 0, step: 1,
      options: ['First', 'Last'] },
    { id: 9, name: 'Expression pedal heel', displayName: 'Exp Heel', displayRow: amp ? 9 : 5, kind: ParamKind.VALUE, min: 0, max: 1, defaultValue: 0, step: 0.01 },
    { id: 10, name: 'Expression pedal toe', displayName: 'Exp Toe', displayRow: amp ? 9 : 5, kind: ParamKind.VALUE, min: 0, max: 1, defaultValue: 1, step: 0.01 },
  ];
  return all.filter((s) => amp || ![4, 5, 6, 11].includes(s.id));
}

/** Made-up figures for LIMITS. */
export const DEMO_LIMITS = Object.freeze({
  blockMicros: 1000,
  warn: 700,
  refuse: 850,
  heapFree: 180000,
  heapReserve: 32768,
  maxChains: 48,
  maxSounds: 64,
  maxValues: 64,
  maxNodes: 32,
  maxMappings: 64,
  maxConfigurationBytes: 65535,
  keep: 920,
});

/** The amp build's levels leave room for its cab's impulse response (version 23). */
export const DEMO_AMP_LEVELS = Object.freeze({ warn: 570, refuse: 720, keep: 790 });
