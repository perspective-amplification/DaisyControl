// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { utf8Length } from '../link/bytes.js';
import { CAB_IR_RATE, MAX_CAB_IR_GAIN, MAX_NAME_LENGTH } from '../link/protocol.js';

/**
 * Turns a recorded cabinet impulse response into one the pedal can play, with
 * no DOM code. The pedal only applies a gain, so all of this is the app's
 * (the protocol document, PUT_CAB_IR): one channel, at 48 kHz, starting at the
 * sound, no longer than a slot, and about as loud as any other.
 */

/** @typedef {import('./wav.js').Wav} Wav */
/** @typedef {import('../link/records.js').CabIr} CabIr */

/** The sound starts at the first sample this far up to the peak: -40 dB. */
const ONSET = 0.01;
/** Samples at 48 kHz kept before that, so its very start is not cut. */
const LEAD = 8;
/** Samples at 48 kHz over which one longer than the slot is faded out at its end. */
export const FADE_SAMPLES = 256;
/** Below this peak a channel counts as silent: -80 dB. */
const SILENT = 1e-4;
/** The band whose average level is set, in Hz: roughly what a guitar cabinet plays. */
const LEVEL_BAND = Object.freeze({ low: 80, high: 5000, points: 96 });

/** The resampling filter: zero crossings each side, passband edge and Kaiser window shape. */
const ZEROS = 32;
const PASSBAND = 0.95;
const KAISER = 9;

/** The zeroth-order modified Bessel function, for the Kaiser window. @param {number} x */
function bessel0(x) {
  let sum = 1;
  let term = 1;
  for (let k = 1; term > sum * 1e-12; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

/**
 * Samples of x at another rate, by a windowed sinc that also removes what the
 * new rate cannot hold.
 * @param {ArrayLike<number>} x
 * @param {number} from The rate of x
 * @param {number} to
 * @param {number} start Where in x the first output sample is, which may be before it
 * @param {number} count Output samples
 */
export function resample(x, from, to, start, count) {
  const out = new Float64Array(count);
  const step = from / to;
  if (from === to && Number.isInteger(start)) {
    for (let i = 0; i < count; i++) out[i] = x[start + i] ?? 0;
    return out;
  }
  const cutoff = Math.min(1, to / from) * PASSBAND;
  const half = ZEROS / cutoff;
  const top = bessel0(KAISER);
  for (let i = 0; i < count; i++) {
    const t = start + i * step;
    const last = Math.min(x.length - 1, Math.floor(t + half));
    let sum = 0;
    for (let k = Math.max(0, Math.ceil(t - half)); k <= last; k++) {
      const d = t - k;
      const angle = Math.PI * cutoff * d;
      const sinc = Math.abs(angle) < 1e-9 ? 1 : Math.sin(angle) / angle;
      sum += x[k] * cutoff * sinc * bessel0(KAISER * Math.sqrt(Math.max(0, 1 - (d / half) ** 2))) / top;
    }
    out[i] = sum;
  }
  return out;
}

/**
 * How much an impulse response raises the level of what goes through it, as a
 * factor: the average power of its response at points evenly spaced in pitch
 * over the cabinet's band.
 * @param {ArrayLike<number>} h At 48 kHz
 */
export function bandLevel(h) {
  const { low, high, points } = LEVEL_BAND;
  let power = 0;
  for (let p = 0; p < points; p++) {
    const w = 2 * Math.PI * low * (high / low) ** (p / (points - 1)) / CAB_IR_RATE;
    let re = 0;
    let im = 0;
    for (let i = 0; i < h.length; i++) {
      re += h[i] * Math.cos(w * i);
      im -= h[i] * Math.sin(w * i);
    }
    power += re * re + im * im;
  }
  return Math.sqrt(power / points);
}

/**
 * A name the pedal accepts: no control characters and at most 23 bytes, cut
 * between characters.
 * @param {string} text
 */
export function cabIrName(text) {
  let name = '';
  for (const ch of text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()) {
    if (utf8Length(name + ch) > MAX_NAME_LENGTH) break;
    name += ch;
  }
  return name.trim();
}

/** What is wrong with a name typed for an impulse response, or null. @param {string} text */
export function cabIrNameProblem(text) {
  if (!text.trim()) return 'Give it a name.';
  return cabIrName(text) === text.trim() ? null : `The name is too long: at most ${MAX_NAME_LENGTH} characters, fewer with accents.`;
}

/**
 * @typedef {object} PreparedIr
 * @property {CabIr} ir
 * @property {number} trimmed Seconds of quiet left out before the sound
 * @property {number} cut Seconds left off the end, 0 if the slot holds it all
 */

/**
 * One channel of a file, ready for the pedal; null if the channel is silent.
 * @param {Wav} wav
 * @param {number} channel
 * @param {{ name: string, maxSamples: number }} options
 * @returns {PreparedIr | null}
 */
export function prepareCabIr(wav, channel, { name, maxSamples }) {
  const x = wav.channels[channel];
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  if (peak < SILENT) return null;

  // From just before the sound, so there is no added delay
  const ratio = wav.sampleRate / CAB_IR_RATE;
  const onset = x.findIndex((v) => Math.abs(v) >= peak * ONSET);
  const start = Math.max(0, Math.floor(onset - LEAD * ratio));
  const available = Math.max(1, Math.ceil((x.length - start) / ratio));
  const count = Math.min(maxSamples, available);
  const h = resample(x, wav.sampleRate, CAB_IR_RATE, start, count);
  const cut = available - count;
  if (cut > 0) {
    // Fade the end out, as stopping short would be heard as roughness
    const fade = Math.min(FADE_SAMPLES, count);
    for (let i = 0; i < fade; i++) h[count - fade + i] *= 0.5 * (1 + Math.cos(Math.PI * (i + 1) / fade));
  }

  // The samples as large as 24 bits hold, and a gain that evens out the level
  let top = 0;
  for (const v of h) top = Math.max(top, Math.abs(v));
  if (!(top > 0)) return null;
  const samples = Float32Array.from(h, (v) => v / top);
  const level = bandLevel(samples);
  const gain = Math.min(MAX_CAB_IR_GAIN, level > 0 ? 1 / level : 1);
  return { ir: { name: cabIrName(name), gain, samples }, trimmed: start / wav.sampleRate, cut: cut / CAB_IR_RATE };
}

/** What a channel is called. @param {number} index @param {number} count */
export function channelName(index, count) {
  if (count === 2) return index === 0 ? 'Left' : 'Right';
  return `Channel ${index + 1}`;
}

/** @param {number} seconds */
export function msText(seconds) {
  const ms = seconds * 1000;
  return `${ms >= 10 ? Math.round(ms) : Number(ms.toFixed(1))} ms`;
}

/**
 * What the app does to a file, for the confirmation.
 * @param {Wav} wav
 * @param {PreparedIr} prepared
 * @returns {string}
 */
export function preparedText(wav, prepared) {
  const n = wav.channels.length;
  const kind = n === 1 ? 'mono' : n === 2 ? 'stereo' : `${n} channels`;
  const does = [];
  if (wav.sampleRate !== CAB_IR_RATE) does.push('converts it to 48 kHz');
  if (prepared.trimmed >= 0.0005) does.push(`leaves out the ${msText(prepared.trimmed)} of quiet before the sound`);
  if (prepared.cut > 0) does.push(`keeps the first ${msText(prepared.ir.samples.length / CAB_IR_RATE)} with the end faded`);
  does.push('sets its level to match other impulse responses');
  const list = does.length > 1 ? `${does.slice(0, -1).join(', ')} and ${does.at(-1)}` : does[0];
  return `The file is ${wav.sampleRate / 1000} kHz, ${kind}, ${msText(wav.channels[0].length / wav.sampleRate)} long. The app ${list}.`;
}
