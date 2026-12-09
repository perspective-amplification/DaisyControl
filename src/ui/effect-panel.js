// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { Mode, NONE_U8, ParamKind, PRESET_SLOTS } from '../link/protocol.js';
import { bindingPhrases, displayOrder, formatValue, paramKey, routingName } from '../model/effect.js';
import { modeName } from '../model/session.js';

/** @typedef {import('../model/session.js').PedalSession} PedalSession */
/** @typedef {import('../model/effect.js').Effect} Effect */
/** @typedef {import('../model/effect.js').EffectNode} EffectNode */
/** @typedef {import('../model/effect.js').EffectParam} EffectParam */

/**
 * @typedef {object} EffectPanelElements
 * @property {HTMLElement} section
 * @property {HTMLElement} mode
 * @property {HTMLElement} note
 * @property {HTMLElement} message
 * @property {HTMLSelectElement} effectSelect
 * @property {HTMLButtonElement} bypass
 * @property {HTMLSelectElement} presetSlot
 * @property {HTMLButtonElement} presetLoad
 * @property {HTMLButtonElement} refresh
 * @property {HTMLElement} tree
 */

/**
 * Why the controls are limited now, or null if they are not.
 * @param {PedalSession} s
 * @returns {string | null}
 */
export function effectNote(s) {
  const f = s.features;
  if (!s.live) return 'Not connected: showing what the pedal was last doing.';
  if (f && !f.editing) {
    return 'This firmware does not let the app change effects (protocol version 2). Use Refresh to read the pedal again.';
  }
  const st = s.state;
  if (!st) return null;
  if (st.mode === Mode.TUNER) return 'The pedal is in tuner mode. Effects can be changed again when it leaves the tuner.';
  if (st.mode === Mode.SETTINGS) return 'The pedal is in its settings. Effects can be changed again when it leaves them.';
  if (st.mode === Mode.PRESET) {
    const muted = st.presetEmptyOrInvalid ? ' This slot is empty or invalid, so the effect is muted.' : '';
    return `Preset mode: parameters are shown but not changed here. Choosing an effect leaves preset mode.${muted}`;
  }
  return null;
}

/**
 * State flags as short phrases.
 * @param {import('../link/messages.js').Message} st
 */
export function stateFlags(st) {
  const out = [];
  if (st.bypassed) out.push('bypassed');
  if (st.metronome) out.push('metronome on');
  if (st.expressionVolume) out.push('expression pedal controls volume');
  return out;
}

/**
 * The effect section: mode, effect choice, bypass, preset slot, and the
 * current effect's tree of nodes and parameters. Pedal-supplied text is only
 * ever set with textContent.
 */
export class EffectPanel {
  /**
   * @param {EffectPanelElements} els
   * @param {PedalSession} session
   */
  constructor(els, session) {
    this.els = els;
    this.session = session;
    /** @type {Map<string, { update: () => void, setEnabled: (on: boolean) => void }>} */
    this.rows = new Map();
    /** Time parameters to update when their tempo-mode switch changes. @type {Map<string, string[]>} */
    this.dependents = new Map();

    for (let i = 0; i < PRESET_SLOTS; i++) {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = `Slot ${i + 1}`;
      els.presetSlot.append(o);
    }

    els.effectSelect.addEventListener('change', () => {
      void session.selectEffect(Number(els.effectSelect.value));
    });
    els.bypass.addEventListener('click', () => {
      void session.setBypass(!session.state?.bypassed);
    });
    els.presetLoad.addEventListener('click', () => {
      void session.loadPreset(Number(els.presetSlot.value));
    });
    els.refresh.addEventListener('click', () => { void session.refresh(); });

    session.on('change', ({ what }) => {
      if (what === 'effects') this.fillEffects();
      if (what === 'effect') this.buildTree();
      if (what === 'loading') this.showLoading();
      this.updateBar();
      this.updateEnabled();
    });
    session.on('values', (keys) => this.updateValues(keys));
    session.on('message', (text) => {
      els.message.textContent = text ?? '';
      els.message.hidden = !text;
    });
    this.updateBar();
  }

  fillEffects() {
    const sel = this.els.effectSelect;
    sel.replaceChildren();
    for (const e of this.session.effects ?? []) {
      const o = document.createElement('option');
      o.value = String(e.index);
      o.textContent = `${e.index + 1}. ${e.name}`;
      sel.append(o);
    }
  }

  updateBar() {
    const s = this.session;
    const { els } = this;
    els.section.hidden = !s.effects;
    const st = s.state;
    els.mode.textContent = st
      ? [`${modeName(st.mode)} mode`, ...stateFlags(st)].join(', ')
      : '';
    if (st) {
      if (st.effectIndex !== NONE_U8) els.effectSelect.value = String(st.effectIndex);
      else els.effectSelect.selectedIndex = -1;
      els.bypass.setAttribute('aria-pressed', st.bypassed ? 'true' : 'false');
      if (st.mode === Mode.PRESET && st.presetSlot < PRESET_SLOTS) els.presetSlot.value = String(st.presetSlot);
    }
    const note = effectNote(s);
    els.note.textContent = note ?? '';
    els.note.hidden = !note;
    els.refresh.hidden = !(s.features?.effects && !s.features.editing);
    const act = s.canAct;
    els.effectSelect.disabled = !act;
    els.bypass.disabled = !act;
    els.presetSlot.disabled = !act;
    els.presetLoad.disabled = !act;
    els.refresh.disabled = !s.live;
  }

  updateEnabled() {
    const on = this.session.canEdit;
    for (const row of this.rows.values()) row.setEnabled(on);
  }

  showLoading() {
    const tree = this.els.tree;
    tree.setAttribute('aria-busy', 'true');
    const p = document.createElement('p');
    p.className = 'loading';
    const index = this.session.loadingIndex ?? 0;
    const name = this.session.effects?.find((e) => e.index === index)?.name ?? `effect ${index + 1}`;
    p.textContent = `Reading ${name} from the pedal…`;
    tree.replaceChildren(p);
    this.rows.clear();
  }

  buildTree() {
    const tree = this.els.tree;
    tree.removeAttribute('aria-busy');
    this.rows.clear();
    this.dependents.clear();
    const effect = this.session.effect;
    if (!effect) {
      const p = document.createElement('p');
      p.textContent = this.session.state?.effectIndex === NONE_U8 ? 'No effect is selected.' : '';
      tree.replaceChildren(p);
      return;
    }
    tree.replaceChildren(this.nodeBlock(effect, effect.root, 0));
    this.updateEnabled();
  }

  /** @param {string[]} keys */
  updateValues(keys) {
    for (const key of keys) {
      this.rows.get(key)?.update();
      for (const dep of this.dependents.get(key) ?? []) this.rows.get(dep)?.update();
    }
  }

  /**
   * @param {Effect} effect
   * @param {EffectNode} node
   * @param {number} depth
   * @returns {HTMLElement}
   */
  nodeBlock(effect, node, depth) {
    const block = document.createElement('section');
    block.className = `node depth-${Math.min(depth, 3)}`;
    const h = document.createElement(/** @type {'h3'} */ (`h${Math.min(3 + depth, 6)}`));
    h.textContent = node.name || node.key;
    const routing = routingName(node.routing);
    if (routing) {
      const r = document.createElement('span');
      r.className = 'routing';
      r.textContent = routing;
      h.append(' ', r);
    }
    block.append(h);

    if (node.node !== 0 && node.params.length) {
      const note = document.createElement('p');
      note.className = 'derived-note';
      note.textContent = `Set by ${effect.root.name || effect.root.key}; shown for information.`;
      block.append(note);
    }

    const { shown, hidden } = displayOrder(node.params);
    if (shown.length) {
      const list = document.createElement('div');
      list.className = 'params';
      for (const p of shown) list.append(this.paramRow(effect, p));
      block.append(list);
    }
    if (hidden.length) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = `Not on the pedal's display (${hidden.length})`;
      details.append(summary);
      const list = document.createElement('div');
      list.className = 'params';
      for (const p of hidden) list.append(this.paramRow(effect, p));
      details.append(list);
      block.append(details);
    }
    if (node.children.length) {
      const children = document.createElement('div');
      children.className = 'children';
      for (const c of node.children) children.append(this.nodeBlock(effect, c, depth + 1));
      block.append(children);
    }
    return block;
  }

  /**
   * One parameter: label, how it is reached on the pedal, its control (or
   * read-only value), default and reset.
   * @param {Effect} effect
   * @param {EffectParam} p
   * @returns {HTMLElement}
   */
  paramRow(effect, p) {
    const session = this.session;
    const row = document.createElement('div');
    row.className = 'param';
    const id = `param-${effect.index}-${p.node}-${p.id}`;

    const label = document.createElement('label');
    label.htmlFor = id;
    label.className = 'param-name';
    label.textContent = p.name || `Parameter ${p.id}`;
    const meta = document.createElement('span');
    meta.className = 'param-meta';
    const phrases = bindingPhrases(p);
    if (p.displayName && p.displayName !== p.name) phrases.unshift(`“${p.displayName}”`);
    meta.textContent = phrases.join(' · ');
    const head = document.createElement('div');
    head.className = 'param-head';
    head.append(label, meta);
    row.append(head);

    const control = document.createElement('div');
    control.className = 'param-control';
    row.append(control);

    /** @type {HTMLInputElement[] | HTMLSelectElement[] | HTMLButtonElement[]} */
    let inputs = [];
    /** @type {() => void} */
    let showValue;

    // Tempo mode, for a time parameter linked to an enum switch.
    const toggle = p.kind === ParamKind.TIME && p.modeToggle !== undefined && p.modeToggle !== NONE_U8
      ? effect.params.get(paramKey(p.node, p.modeToggle)) : undefined;
    /** @type {HTMLElement | null} */
    let tempo = null;
    if (toggle) {
      tempo = document.createElement('span');
      tempo.className = 'tempo-note';
      const deps = this.dependents.get(toggle.key) ?? [];
      deps.push(p.key);
      this.dependents.set(toggle.key, deps);
    }

    if (!p.editable) {
      const out = document.createElement('output');
      out.id = id;
      control.append(out);
      showValue = () => { out.textContent = formatValue(p, p.value); };
    } else if (p.kind === ParamKind.ENUM) {
      const sel = document.createElement('select');
      sel.id = id;
      (p.options ?? []).forEach((text, i) => {
        const o = document.createElement('option');
        o.value = String(i);
        o.textContent = text;
        sel.append(o);
      });
      sel.addEventListener('change', () => session.setParameter(p.id, Number(sel.value)));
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
        session.setParameter(p.id, Number(range.value));
      });
      const endDrag = () => {
        dragging = false;
        // Show the pedal's value, which may differ from where the slider was let go.
        if (!session.isPending(p.key)) showValue();
      };
      range.addEventListener('change', endDrag);
      range.addEventListener('pointerup', endDrag);
      range.addEventListener('blur', endDrag);
      num.addEventListener('change', () => {
        const v = Number(num.value);
        if (num.value !== '' && Number.isFinite(v)) session.setParameter(p.id, v);
        else showValue();
      });
      control.append(range, num);
      if (p.kind === ParamKind.TIME) {
        const unit = document.createElement('span');
        unit.className = 'param-unit';
        unit.textContent = 'ms';
        control.append(unit);
      }
      inputs = [range, num];
      showValue = () => {
        const text = formatValue(p, p.value).replace(/ ms$/, '');
        range.setAttribute('aria-valuetext', formatValue(p, p.value));
        if (!dragging) range.value = p.kind === ParamKind.VALUE ? text : String(Math.round(p.value));
        if (document.activeElement !== num) num.value = text;
      };
    }
    if (tempo) control.append(tempo);

    const def = document.createElement('div');
    def.className = 'param-default';
    def.textContent = `Default ${formatValue(p, p.defaultValue)}`;
    row.append(def);
    /** @type {HTMLButtonElement | null} */
    let reset = null;
    if (p.editable) {
      reset = document.createElement('button');
      reset.type = 'button';
      reset.textContent = 'Reset';
      reset.setAttribute('aria-label', `Reset ${p.name || `parameter ${p.id}`} to its default`);
      reset.addEventListener('click', () => session.setParameter(p.id, p.defaultValue));
      def.append(' ', reset);
    }

    const update = () => {
      showValue();
      if (tempo && toggle) {
        tempo.textContent = `${toggle.name}: ${formatValue(toggle, toggle.value)}`;
      }
      row.classList.toggle('pending', session.isPending(p.key));
    };
    const setEnabled = (/** @type {boolean} */ on) => {
      for (const i of inputs) i.disabled = !on;
      if (reset) reset.disabled = !on;
    };
    update();
    this.rows.set(p.key, { update, setEnabled });
    return row;
  }
}
