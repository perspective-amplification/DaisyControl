// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { Binding, Mode, NONE_U8, ParamKind } from '../link/protocol.js';
import { displayOrder, formatValue } from './effect.js';
import { tunerView } from './functions.js';
import { encoderLabel, footswitchLabel, knobLabel } from './panel.js';

/**
 * What the pedal's controls show for the current sound (phase 8b): each knob
 * and what it drives, the display's rows with E1's selection, the encoders'
 * and footswitches' jobs, the expression pedal, and the parameters only the
 * app reaches. Built from INFO's panel, the current effect and STATE, with no
 * DOM, so Node can test it.
 *
 * The footswitches' and encoders' jobs are those in DaisyFX docs/protocol.md
 * (the fixed controls table, protocol version 13). The short labels printed
 * by the footswitches (Up, Dn, BP, TT) are from DaisyPlatform's
 * mechanical/Panel.dxf, matched to the jobs by meaning.
 */

/** @typedef {import('./panel.js').Panel} Panel */
/** @typedef {import('./effect.js').Effect} Effect */
/** @typedef {import('./effect.js').EffectParam} EffectParam */

/**
 * The fields of a decoded STATE this view uses.
 * @typedef {object} PedalState
 * @property {number} mode
 * @property {boolean} invalidSound
 * @property {boolean} bypassed
 * @property {boolean} metronome
 * @property {boolean} [expressionVolume]
 * @property {boolean} edited
 * @property {boolean} editing
 * @property {number | null} selectedRow 255 for none; null from a pedal before version 13
 * @property {number | null} pickup
 * @property {number | null} [firstRow] The row at the top of the view (version 17)
 */

/**
 * A parameter as a control shows it.
 * @typedef {object} ViewParam
 * @property {string} key paramKey(node, id), to find its row in the Effect section
 * @property {string} name
 * @property {string} displayName As on the pedal's display
 * @property {string} value Formatted
 */

/**
 * @typedef {object} ViewKnob
 * @property {number} index From 0
 * @property {string} label K1...
 * @property {ViewParam[]} params What it drives; empty if nothing
 * @property {boolean} waiting Waiting to be picked up (STATE's pickup bit)
 */

/**
 * @typedef {object} ViewRow
 * @property {number} row From 0
 * @property {ViewParam} param
 * @property {boolean} selected E1's selection
 * @property {boolean} editing E2 is editing it
 */

/**
 * @typedef {object} ViewControl
 * @property {string} label E1, B1...
 * @property {string} [short] The label printed by a footswitch (Up, Dn, BP, TT)
 * @property {string} press What a press (or an encoder's push) does
 * @property {string} [turn] An encoder's turn
 * @property {string} [hold] A footswitch's hold
 * @property {boolean} [lit] What its press or its hold turns on is on
 * @property {boolean} [pressOn] Bypassed
 * @property {boolean} [holdOn] The tuner, expression volume or the metronome is on
 */

/**
 * @typedef {object} PedalView
 * @property {boolean} playing Playing a valid sound; otherwise only the
 *   footswitches and the mode are worth showing
 * @property {string} title The sound's display: the effect's name
 * @property {boolean} edited The values differ from the saved sound (`*`)
 * @property {import('./functions.js').TunerView | null} tuner The tuner's display, which
 *   takes the whole screen; null when it is closed
 * @property {string[]} status The status line, as the pedal shows it: BP, Vol
 *   and Met, each empty when off
 * @property {ViewKnob[]} knobs
 * @property {ViewRow[]} rows The parameter rows in the display's view, in order
 * @property {number} displayRows INFO's rows shown at a time
 * @property {number} firstRow The row at the top of the view (version 17)
 * @property {{ first: number, visible: number, total: number } | null} scroll
 *   Where the view is among the rows in use, when there are more than fit
 *   (the pedal's scroll bar); null otherwise
 * @property {ViewParam[]} offView On rows outside the view: E1 scrolls to them
 * @property {ViewControl[]} encoders
 * @property {ViewControl[]} footswitches
 * @property {ViewParam[]} expression On the expression pedal
 * @property {ViewParam[]} offPanel Node 0's parameters on no knob, no row and
 *   not the expression pedal: only the app reaches them
 * @property {number} innerCount A chain's inner parameters the app can set
 *   (not derived), which the pedal's controls never reach
 */

/**
 * The fixed jobs, from the protocol document's table, by protocol index.
 * Hold is about a second.
 */
const FOOTSWITCH_JOBS = [
  { short: 'Up', press: 'Next sound', hold: 'Opens the sound menu' },
  { short: 'Dn', press: 'Previous sound', hold: 'The tuner' },
  { short: 'BP', press: 'Bypass', hold: 'Expression pedal controls volume, where allowed' },
  { short: 'TT', press: 'Tap tempo', hold: 'Metronome' },
];
const ENCODER_JOBS = [
  { turn: 'Selects a row, scrolling the display to it', press: 'Starts or ends editing the selected row' },
  { turn: 'Edits the selected row while editing', press: 'Switches a selected time between time and tempo' },
];

/**
 * A time in tempo mode as the pedal shows it: its tempo-mode name and BPM.
 * The tempo is a parameter of its own (a delay's hidden Tempo BPM, a chain's
 * tempo link) or the time as a beat (the protocol document, "Tempo mode").
 * Null if it is not in tempo mode.
 * @param {EffectParam} p
 * @param {Effect} effect
 * @param {import('../link/records.js').ChainRecord | null} chain The chain's record, once read
 */
function tempoText(p, effect, chain) {
  const siblings = effect.root.params;
  if (p.kind !== ParamKind.TIME || siblings.find((x) => x.id === p.modeToggle)?.value !== 1) return null;
  const isChain = effect.nodes.length > 1;
  const control = chain?.controls.find((c) => c.id === p.id);
  const tempo = isChain ? siblings.find((x) => control && control.tempoLink !== NONE_U8 && x.id === control.tempoLink)
    : siblings.find((x) => x.name === 'Tempo BPM');
  const bpm = tempo ? tempo.value : 60000 / p.value;
  return { name: isChain ? control?.tempoModeName || p.name : 'Tempo', value: Number.isFinite(bpm) ? bpm.toFixed(1) : '--' };
}

/**
 * @param {EffectParam} p @param {Effect} effect
 * @param {import('../link/records.js').ChainRecord | null} chain
 * @returns {ViewParam}
 */
function viewParam(p, effect, chain) {
  const tempo = tempoText(p, effect, chain);
  if (tempo) return { key: p.key, name: tempo.name, displayName: tempo.name, value: tempo.value };
  return { key: p.key, name: p.name, displayName: p.displayName || p.name, value: formatValue(p, p.value) };
}

/**
 * Builds the view. Anything out of range (a knob the panel lacks, a row past
 * its rows) is left out, as the pedal cannot show it.
 * @param {object} from
 * @param {Panel} from.panel From INFO
 * @param {Effect | null} from.effect The current effect, or null for none
 * @param {PedalState | null} from.state STATE, or null before one arrives
 * @param {import('../link/messages.js').Message | null} [from.tuner] The last TUNER reading
 * @param {import('../link/records.js').ChainRecord | null} [from.chain] The effect's chain record, once read
 * @returns {PedalView}
 */
export function pedalView({ panel, effect, state, tuner = null, chain = null }) {
  const shown = (/** @type {EffectParam} */ p) => viewParam(p, /** @type {Effect} */ (effect), chain);
  const playing = !!effect && !!state && state.mode === Mode.PLAYING && !state.invalidSound;
  const root = effect?.root.params ?? [];
  const pickup = state?.pickup ?? 0;
  // In the settings menu STATE's selection and view are the menu's (version 19)
  const inMenu = state?.mode === Mode.SETTINGS;
  const selectedRow = inMenu ? NONE_U8 : state?.selectedRow ?? NONE_U8;

  const knobs = Array.from({ length: panel.knobs }, (_, index) => ({
    index,
    label: knobLabel(index),
    params: playing ? root.filter((p) => p.binding === Binding.KNOB && p.control === index).map(shown) : [],
    waiting: playing && (pickup & (1 << index)) !== 0,
  }));

  // Version 17: the display shows displayRows of the rows below the row
  // limit, from the first row STATE gives (untrusted: 0 if out of range).
  const reported = inMenu ? 0 : state?.firstRow ?? 0;
  const firstRow = Number.isInteger(reported) && reported >= 0 && reported < panel.rowLimit ? reported : 0;
  const inView = (/** @type {number} */ row) => row >= firstRow && row < firstRow + panel.displayRows;
  const onRow = (/** @type {EffectParam} */ p) => p.displayRow < panel.rowLimit;
  const rowParams = playing ? displayOrder(root).shown.filter(onRow) : [];
  const rows = rowParams.filter((p) => inView(p.displayRow)).map((p) => ({
    row: p.displayRow,
    param: shown(p),
    selected: p.displayRow === selectedRow,
    editing: p.displayRow === selectedRow && !!state?.editing,
  }));
  const rowsUsed = rowParams.reduce((n, p) => Math.max(n, p.displayRow + 1), 0);
  const scroll = rowsUsed > panel.displayRows
    ? { first: firstRow, visible: panel.displayRows, total: Math.max(rowsUsed, firstRow + panel.displayRows) }
    : null;

  const onKnob = (/** @type {EffectParam} */ p) => p.binding === Binding.KNOB && p.control < panel.knobs;
  const onExpression = (/** @type {EffectParam} */ p) => p.binding === Binding.EXPRESSION;

  return {
    playing,
    title: effect?.root.name ?? '',
    edited: !!state?.edited,
    tuner: state?.mode === Mode.TUNER ? tunerView(tuner) : null,
    status: [state?.bypassed ? 'BP' : '', state?.expressionVolume ? 'Vol' : '', state?.metronome ? 'Met' : ''],
    knobs,
    rows,
    displayRows: panel.displayRows,
    firstRow,
    scroll,
    offView: rowParams.filter((p) => !inView(p.displayRow)).map(shown),
    encoders: Array.from({ length: panel.encoders }, (_, i) => ({ label: encoderLabel(i), ...(ENCODER_JOBS[i] ?? { press: 'Not known' }) })),
    footswitches: Array.from({ length: panel.footswitches }, (_, i) => {
      const pressOn = i === 2 && !!state?.bypassed;
      const holdOn = [false, state?.mode === Mode.TUNER, !!state?.expressionVolume, !!state?.metronome][i] ?? false;
      return { label: footswitchLabel(i), ...(FOOTSWITCH_JOBS[i] ?? { press: 'Not known' }), pressOn, holdOn, lit: pressOn || holdOn };
    }),
    expression: playing ? root.filter(onExpression).map(shown) : [],
    offPanel: playing ? root.filter((p) => !p.derived && !onKnob(p) && !onRow(p) && !onExpression(p)).map(shown) : [],
    innerCount: playing && effect ? effect.nodes.slice(1).reduce((n, node) => n + node.params.filter((p) => p.editable).length, 0) : 0,
  };
}

/**
 * A knob as one line for a screen reader or a tooltip: "K1, Mix 0.54" or
 * "K3, nothing in this sound"; a waiting knob says so.
 * @param {ViewKnob} k
 */
export function knobText(k) {
  if (!k.params.length) return `${k.label}, nothing in this sound`;
  const what = k.params.map((p) => `${p.displayName} ${p.value}`).join(' and ');
  return `${k.label}, ${what}${k.waiting ? `, waiting: turn it to ${k.params.length > 1 ? 'a value' : 'the value'} to take over` : ''}`;
}
