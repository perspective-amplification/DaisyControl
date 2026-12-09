// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { Binding, MacroRole, ParamFlag, ParamKind, Routing } from '../link/protocol.js';

/**
 * Effects of the fake pedal. These are FICTIONAL: they are not the effects of
 * DaisyFX or any other firmware, and their names, ranges and controls are made
 * up to exercise every parameter kind and flag in the protocol document. Keys
 * start with `demo_` so they can never be mistaken for real effect types.
 */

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
 * @property {number} [flags] PRIMARY, ENUM_WRAPS, ENCODER_REVERSED; DERIVED is set by the pedal for children
 * @property {number} [displayRow] Default 255 (hidden)
 * @property {number} [binding] Default none
 * @property {number} [control] Default 255
 * @property {number} [macroRole] Default none
 * @property {string[]} [options] Enum only
 * @property {number} [modeToggle] Time only
 */

/**
 * @typedef {object} FakeEffectType
 * @property {string} key
 * @property {string} name
 * @property {number} schemaVersion
 * @property {number} routing
 * @property {FakeParam[]} params
 * @property {string[]} [children] Keys of child effect types, in order
 * @property {(get: (id: number) => number) => { node: number, id: number, value: number }[]} [derive]
 *   For a compound: the values it sets on its descendants (pre-order node
 *   numbers) from its own parameters
 */

/** @type {FakeEffectType} */
const delay = {
  key: 'demo_delay',
  name: 'Demo Delay',
  schemaVersion: 1,
  routing: Routing.PRIMITIVE,
  params: [
    { id: 1, name: 'Mix', displayName: 'K1 Mix', kind: ParamKind.VALUE, min: 0, max: 1, defaultValue: 0.35, step: 0.01,
      flags: ParamFlag.PRIMARY, displayRow: 0, binding: Binding.KNOB, control: 0, macroRole: MacroRole.MIX },
    { id: 2, name: 'Feedback', displayName: 'K2 Feedback', kind: ParamKind.VALUE, min: 0, max: 0.95, defaultValue: 0.4, step: 0.01,
      flags: ParamFlag.PRIMARY, displayRow: 1, binding: Binding.KNOB, control: 1, macroRole: MacroRole.FEEDBACK },
    { id: 3, name: 'Time', displayName: 'E1 Time', kind: ParamKind.TIME, min: 20, max: 1500, defaultValue: 400, step: 10,
      displayRow: 2, binding: Binding.ENCODER, control: 0, modeToggle: 5 },
    { id: 4, name: 'Subdivision', displayName: 'E2 Subdivision', kind: ParamKind.ENUM, min: 0, max: 3, defaultValue: 0, step: 1,
      flags: ParamFlag.PRIMARY | ParamFlag.ENUM_WRAPS, displayRow: 3, binding: Binding.ENCODER, control: 1,
      macroRole: MacroRole.SUBDIVISION, options: ['1/4', '1/8', 'Dotted 1/8', '1/16'] },
    { id: 5, name: 'Tempo mode', displayName: 'B1 Tempo', kind: ParamKind.ENUM, min: 0, max: 1, defaultValue: 0, step: 1,
      displayRow: 4, binding: Binding.BUTTON, control: 0, options: ['Free', 'Tempo'] },
    { id: 6, name: 'Repeat limit', displayName: 'Repeat limit', kind: ParamKind.INTEGER, min: 0, max: 16, defaultValue: 0, step: 1 },
  ],
};

/** @type {FakeEffectType} */
const tremolo = {
  key: 'demo_tremolo',
  name: 'Demo Tremolo',
  schemaVersion: 2,
  routing: Routing.PRIMITIVE,
  params: [
    { id: 1, name: 'Depth', displayName: 'K1 Depth', kind: ParamKind.VALUE, min: 0, max: 1, defaultValue: 0.5, step: 0.01,
      flags: ParamFlag.PRIMARY, displayRow: 0, binding: Binding.KNOB, control: 0, macroRole: MacroRole.DEPTH },
    { id: 2, name: 'Rate', displayName: 'K2 Rate', kind: ParamKind.VALUE, min: 0.1, max: 12, defaultValue: 4, step: 0.1,
      flags: ParamFlag.PRIMARY, displayRow: 1, binding: Binding.KNOB, control: 1, macroRole: MacroRole.RATE },
    { id: 3, name: 'Shape', displayName: 'E1 Shape', kind: ParamKind.ENUM, min: 0, max: 2, defaultValue: 0, step: 1,
      flags: ParamFlag.ENCODER_REVERSED, displayRow: 2, binding: Binding.ENCODER, control: 0,
      options: ['Sine', 'Triangle', 'Square'] },
  ],
};

/** A parallel group with no parameters of its own; not selectable. @type {FakeEffectType} */
const split = {
  key: 'demo_split',
  name: 'Demo Split',
  schemaVersion: 1,
  routing: Routing.PARALLEL,
  params: [],
  children: ['demo_delay', 'demo_delay'],
};

/**
 * A series compound: tremolo, then two delays in parallel. Nodes in pre-order:
 * 0 chain, 1 tremolo, 2 split, 3 delay, 4 delay.
 * @type {FakeEffectType}
 */
const chain = {
  key: 'demo_chain',
  name: 'Demo Chain',
  schemaVersion: 1,
  routing: Routing.SERIES,
  params: [
    { id: 1, name: 'Mix', displayName: 'K1 Mix', kind: ParamKind.VALUE, min: 0, max: 1, defaultValue: 0.5, step: 0.01,
      flags: ParamFlag.PRIMARY, displayRow: 0, binding: Binding.KNOB, control: 0, macroRole: MacroRole.MIX },
    { id: 2, name: 'Depth', displayName: 'K2 Depth', kind: ParamKind.VALUE, min: 0, max: 1, defaultValue: 0.3, step: 0.01,
      flags: ParamFlag.PRIMARY, displayRow: 1, binding: Binding.KNOB, control: 1, macroRole: MacroRole.DEPTH },
    { id: 3, name: 'Rate', displayName: 'K3 Rate', kind: ParamKind.VALUE, min: 0.1, max: 12, defaultValue: 2, step: 0.1,
      flags: ParamFlag.PRIMARY, displayRow: 2, binding: Binding.KNOB, control: 2, macroRole: MacroRole.RATE },
  ],
  children: ['demo_tremolo', 'demo_split'],
  derive: (get) => [
    { node: 1, id: 1, value: get(2) },
    { node: 1, id: 2, value: get(3) },
    { node: 3, id: 1, value: get(1) },
    { node: 3, id: 3, value: 300 },
    { node: 4, id: 1, value: get(1) * 0.5 },
    { node: 4, id: 3, value: 450 },
  ],
};

/** Every fake effect type, by key. @type {Record<string, FakeEffectType>} */
export const DEMO_TYPES = Object.freeze({
  demo_delay: delay,
  demo_tremolo: tremolo,
  demo_split: split,
  demo_chain: chain,
});

/** The selectable effects, in effect index order. */
export const DEMO_EFFECTS = Object.freeze(['demo_delay', 'demo_tremolo', 'demo_chain']);
