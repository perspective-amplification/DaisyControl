// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { ParamKind } from '../link/protocol.js';
import { formatValue } from '../model/effect.js';

/** @typedef {import('../link/messages.js').ParamRecord & { key: string, editable: boolean }} RowParam */

/**
 * @typedef {object} ParamRowOptions
 * @property {string} id Element ID for the main control
 * @property {(value: number) => void} set Asks the pedal for a value
 * @property {(key: string) => boolean} isPending Whether a change is waiting for the pedal
 * @property {string} [unit] Unit shown after the value; time parameters show ms anyway
 * @property {HTMLElement} [extra] Shown after the control, updated by `onUpdate`
 * @property {() => void} [onUpdate] Called whenever the row shows the value again
 */

/**
 * @typedef {object} ParamRow
 * @property {HTMLElement} row
 * @property {HTMLElement} head Holds the label; add notes to it
 * @property {() => void} update Shows the parameter's value again
 * @property {(on: boolean) => void} setEnabled
 */

/**
 * A value with its unit, if it has one.
 * @param {RowParam} p @param {number} value @param {string} [unit]
 */
export function valueText(p, value, unit) {
  const text = formatValue(p, value);
  return unit && p.kind !== ParamKind.ENUM && p.kind !== ParamKind.TIME ? `${text} ${unit}` : text;
}

/**
 * One parameter or setting: its label, its control (slider and number, list,
 * or a read-only value), its default and a Reset button. Shared by the effect
 * and settings panels. Pedal-supplied text is only ever set with textContent.
 *
 * A slider being dragged is not moved under the pointer; when it is let go it
 * shows the pedal's value, which may differ.
 * @param {RowParam} p
 * @param {ParamRowOptions} opts
 * @returns {ParamRow}
 */
export function paramRow(p, opts) {
  const { id, set, isPending, unit } = opts;
  const row = document.createElement('div');
  row.className = 'param';

  const label = document.createElement('label');
  label.htmlFor = id;
  label.className = 'param-name';
  label.textContent = p.name || `Parameter ${p.id}`;
  const head = document.createElement('div');
  head.className = 'param-head';
  head.append(label);
  row.append(head);

  const control = document.createElement('div');
  control.className = 'param-control';
  row.append(control);

  /** @type {(HTMLInputElement | HTMLSelectElement)[]} */
  let inputs = [];
  /** @type {() => void} */
  let showValue;

  if (!p.editable) {
    const out = document.createElement('output');
    out.id = id;
    control.append(out);
    showValue = () => { out.textContent = valueText(p, p.value, unit); };
  } else if (p.kind === ParamKind.ENUM) {
    const sel = document.createElement('select');
    sel.id = id;
    (p.options ?? []).forEach((text, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = text;
      sel.append(o);
    });
    sel.addEventListener('change', () => set(Number(sel.value)));
    control.append(sel);
    if (p.enumWraps) {
      const wrap = document.createElement('span');
      wrap.className = 'param-hint';
      wrap.textContent = 'Wraps round on the pedal';
      control.append(wrap);
    }
    inputs = [sel];
    showValue = () => { sel.value = String(Math.round(p.value)); };
  } else {
    // Range and step arrive as 32-bit floats (0.95 is 0.949999988); tidy
    // them so the slider's grid and value read as the pedal means them.
    const tidy = (/** @type {number} */ v) => String(Number(v.toPrecision(6)));
    const step = p.step > 0 ? tidy(p.step) : (p.kind === ParamKind.VALUE ? 'any' : '1');
    const range = document.createElement('input');
    range.type = 'range';
    range.id = id;
    range.min = tidy(p.min);
    range.max = tidy(p.max);
    range.step = step;
    const num = document.createElement('input');
    num.type = 'number';
    num.min = tidy(p.min);
    num.max = tidy(p.max);
    num.step = step;
    num.setAttribute('aria-label', `${p.name || `Parameter ${p.id}`}, exact value`);
    num.className = 'param-number';
    let dragging = false;
    range.addEventListener('input', () => {
      dragging = true;
      num.value = range.value;
      set(Number(range.value));
    });
    const endDrag = () => {
      dragging = false;
      if (!isPending(p.key)) showValue();
    };
    range.addEventListener('change', endDrag);
    range.addEventListener('pointerup', endDrag);
    range.addEventListener('blur', endDrag);
    num.addEventListener('change', () => {
      const v = Number(num.value);
      if (num.value !== '' && Number.isFinite(v)) set(v);
      else showValue();
    });
    control.append(range, num);
    const unitText = p.kind === ParamKind.TIME ? 'ms' : unit;
    if (unitText) {
      const u = document.createElement('span');
      u.className = 'param-unit';
      u.textContent = unitText;
      control.append(u);
    }
    inputs = [range, num];
    showValue = () => {
      const text = formatValue(p, p.value).replace(/ ms$/, '');
      range.setAttribute('aria-valuetext', valueText(p, p.value, unit));
      if (!dragging) range.value = p.kind === ParamKind.VALUE ? text : String(Math.round(p.value));
      if (document.activeElement !== num) num.value = text;
    };
  }
  if (opts.extra) control.append(opts.extra);

  const def = document.createElement('div');
  def.className = 'param-default';
  def.textContent = `Default ${valueText(p, p.defaultValue, unit)}`;
  row.append(def);
  /** @type {HTMLButtonElement | null} */
  let reset = null;
  if (p.editable) {
    reset = document.createElement('button');
    reset.type = 'button';
    reset.textContent = 'Reset';
    reset.setAttribute('aria-label', `Reset ${p.name || `parameter ${p.id}`} to its default`);
    reset.addEventListener('click', () => set(p.defaultValue));
    def.append(' ', reset);
  }

  const update = () => {
    showValue();
    opts.onUpdate?.();
    row.classList.toggle('pending', isPending(p.key));
  };
  const setEnabled = (/** @type {boolean} */ on) => {
    for (const i of inputs) i.disabled = !on;
    if (reset) reset.disabled = !on;
  };
  update();
  return { row, head, update, setEnabled };
}
