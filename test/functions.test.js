// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FunctionBit, Mode, PedalFunction } from '../src/link/protocol.js';
import { functionNotes, functionView, tunerView } from '../src/model/functions.js';
import { pedalView } from '../src/model/pedal-view.js';
import { DEMO_CHAIN, DEMO_PANEL, DEMO_TYPES } from '../src/fake/fake-effects.js';
import { EffectInstance, FakePedal } from '../src/fake/fake-pedal.js';

const { TUNER, METRONOME, VOLUME } = PedalFunction;
const playing = { mode: Mode.PLAYING, functions: FunctionBit.CLICK | FunctionBit.PEDAL_IN };

test('what each function can do now, and why not', () => {
  for (const fn of [TUNER, METRONOME, VOLUME]) {
    assert.deepEqual(functionView(playing, fn), { on: false, allowed: true, note: null });
    assert.equal(functionView(null, fn).allowed, false);
    assert.equal(functionView({ ...playing, mode: Mode.SETTINGS }, fn).allowed, false);
    assert.equal(functionView({ ...playing, mode: Mode.TUNER }, fn).allowed, fn === TUNER);
    assert.equal(functionView({ ...playing, soundMenu: true }, fn).allowed, fn !== TUNER);
    assert.equal(functionView({ ...playing, invalidSound: true }, fn).allowed, fn === TUNER);
  }
  assert.deepEqual(functionNotes({ ...playing, functions: 0 }), ['Expression volume needs an expression pedal plugged in.']);
  assert.match(functionNotes({ ...playing, metronome: true, functions: FunctionBit.PEDAL_IN })[0], /is on, but this sound makes no click/);
  assert.match(functionView({ ...playing, functions: 0b111 }, VOLUME).note, /uses the expression pedal itself/);
  // Unplugged while on: it can still be turned off
  assert.deepEqual(functionView({ ...playing, functions: 0, expressionVolume: true }, VOLUME), { on: true, allowed: true, note: null });
});

test('the demo pedal: a chain with a tempo and no delay makes the click', () => {
  const clicks = (/** @type {object} */ changes) => {
    const chain = { ...DEMO_CHAIN, ...changes };
    const inst = new EffectInstance(DEMO_TYPES, { kind: 'chain', chain });
    return FakePedal.prototype.makesClick.call({ current: () => inst });
  };
  const noDelay = { nodes: DEMO_CHAIN.nodes.slice(0, 2), fixed: [], mappings: [], starts: [] };
  assert.equal(clicks(noDelay), false);
  assert.equal(clicks({ ...noDelay, tempoControl: 1 }), true);
  // With a delay, it is the delay's to make, in its tempo mode
  const delayed = clicks({});
  assert.equal(clicks({ tempoControl: 1 }), delayed);
});

test('the tuner’s display, from untrusted numbers', () => {
  const r = { note: 4, octave: 2, cents: -12.4, frequency: 81.82, reference: 440 };
  assert.deepEqual(tunerView(r), { note: 'E2', offset: -12.4 / 25, sharp: false, detail: '12 cents flat, 81.8 Hz', reference: 'REF 440.0 Hz' });
  assert.deepEqual([tunerView({ ...r, cents: 60 }).offset, tunerView({ ...r, cents: 60 }).sharp], [1, true]);
  assert.match(tunerView({ ...r, cents: 0.3 }).detail, /^In tune/);
  assert.match(tunerView({ ...r, cents: 1 }).detail, /^1 cent sharp/);
  for (const bad of [null, { ...r, note: 255 }, { ...r, note: 12 }, { ...r, cents: NaN }, { ...r, frequency: Infinity }]) {
    assert.deepEqual([tunerView(bad).note, tunerView(bad).offset], ['-', 0]);
  }
  assert.equal(tunerView({ ...r, reference: NaN }).reference, '');
});

test('the drawn display: BP, Vol and Met, and the tuner', () => {
  const state = { mode: Mode.PLAYING, bypassed: true, metronome: true };
  const v = pedalView({ panel: DEMO_PANEL, effect: null, state });
  assert.deepEqual([v.status, v.tuner], [['BP', '', 'Met'], null]);
  const t = pedalView({ panel: DEMO_PANEL, effect: null, state: { ...state, mode: Mode.TUNER } });
  assert.equal(t.tuner.note, '-');
  assert.equal(t.footswitches[1].lit, true);
});
