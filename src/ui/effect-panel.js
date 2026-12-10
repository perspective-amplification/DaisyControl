// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { Mode, NONE_U8, ParamKind } from '../link/protocol.js';
import { bindingPhrases, displayOrder, formatValue, paramKey, routingName } from '../model/effect.js';
import { modeName } from '../model/session.js';
import { describeChain, setByNotes } from '../model/chain-text.js';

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
 * @property {HTMLButtonElement} bypass
 * @property {HTMLElement} chain Where "How this chain is built" goes
 * @property {HTMLElement} tree
 */

/**
 * Why the controls are limited now, or null if they are not.
 * @param {PedalSession} s
 * @returns {string | null}
 */
export function effectNote(s) {
  if (!s.live) return 'Not connected: showing what the pedal was last doing.';
  const st = s.state;
  if (!st) return null;
  if (st.mode === Mode.TUNER) return 'The pedal is in tuner mode. Effects can be changed again when it leaves the tuner.';
  if (st.mode === Mode.SETTINGS) return 'The pedal is in its settings. Effects can be changed again when it leaves them.';
  if (st.invalidSound) {
    return `Sound ${st.soundIndex + 1} is invalid: its effect is not on the pedal, or it was saved for another version of the effect. The pedal passes the signal through unchanged.`;
  }
  return null;
}

/**
 * Where the pedal is: the sound it plays, or the tuner or settings.
 * @param {import('../link/messages.js').Message} st
 */
export function stateSummary(st) {
  const where = st.mode === Mode.PLAYING ? `Sound ${st.soundIndex + 1} of ${st.soundCount}` : modeName(st.mode);
  return [where, ...stateFlags(st)].join(', ');
}

/**
 * State flags as short phrases.
 * @param {import('../link/messages.js').Message} st
 */
export function stateFlags(st) {
  const out = [];
  if (st.edited) out.push('edited, not saved');
  if (st.bypassed) out.push('bypassed');
  if (st.metronome) out.push('metronome on');
  if (st.expressionVolume) out.push('expression pedal controls volume');
  return out;
}

/**
 * The effect section: the pedal's sound and flags, bypass, how a chain is
 * built, and the current effect's tree of nodes and parameters. Pedal-supplied text is only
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
    /** Notes saying what sets each derived parameter, filled in when the chain record arrives. @type {Map<string, HTMLElement>} */
    this.setBy = new Map();

    els.bypass.addEventListener('click', () => {
      void session.setBypass(!session.state?.bypassed);
    });

    session.on('change', ({ what }) => {
      if (what === 'effect') this.buildTree();
      if (what === 'effect' || what === 'chain') this.showChain();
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

  updateBar() {
    const s = this.session;
    const { els } = this;
    els.section.hidden = !s.effects;
    const st = s.state;
    els.mode.textContent = st ? stateSummary(st) : '';
    if (st) els.bypass.setAttribute('aria-pressed', st.bypassed ? 'true' : 'false');
    const note = effectNote(s);
    els.note.textContent = note ?? '';
    els.note.hidden = !note;
    els.bypass.disabled = !s.canAct;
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
    this.els.chain.replaceChildren();
  }

  /**
   * Shows how the current chain is built, and fills in what sets each
   * derived parameter. Neither rebuilds the parameter rows, so focus stays.
   */
  showChain() {
    const { session } = this;
    const effect = session.effect;
    const entry = session.chain;
    const box = this.els.chain;
    if (!effect || !entry) {
      box.replaceChildren();
      return;
    }
    if (!entry.record) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = entry.problem ?? '';
      box.replaceChildren(p);
      return;
    }
    const text = describeChain(entry.record, effect);
    const notes = setByNotes(entry.record, effect);
    for (const [key, el] of this.setBy) el.textContent = notes.get(key) ?? 'Set by the chain.';

    const details = document.createElement('details');
    details.className = 'chain-view';
    const summary = document.createElement('summary');
    summary.textContent = 'How this chain is built';
    details.append(summary);
    const section = (/** @type {string} */ title, /** @type {string[]} */ lines, note = '') => {
      if (!lines.length) return;
      const h = document.createElement('h4');
      h.textContent = title;
      const ul = document.createElement('ul');
      for (const line of lines) {
        const li = document.createElement('li');
        li.textContent = line;
        ul.append(li);
      }
      details.append(h);
      if (note) {
        const p = document.createElement('p');
        p.className = 'hint';
        p.textContent = note;
        details.append(p);
      }
      details.append(ul);
    };
    const h = document.createElement('h4');
    h.textContent = 'Blocks and effects';
    details.append(h, structureList(text.structure));
    section('Fixed settings', text.fixed);
    section('Starting values', text.starts, 'Free inner parameters start here, and Reset goes back here.');
    section('Controls', text.controls);
    section('What the controls set', text.mappings, 'Applied in this order: when two set the same parameter, the later one wins. Results are kept within each parameter’s range.');
    section('Tempo and LED', text.other);
    const open = box.querySelector('details')?.open ?? false;
    details.open = open;
    box.replaceChildren(details);
  }

  buildTree() {
    const tree = this.els.tree;
    tree.removeAttribute('aria-busy');
    this.rows.clear();
    this.dependents.clear();
    this.setBy.clear();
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
    h.textContent = numberedName(effect, node);
    const routing = routingName(node.routing);
    if (routing) {
      const r = document.createElement('span');
      r.className = 'routing';
      r.textContent = routing;
      h.append(' ', r);
    }
    block.append(h);

    if (node.node !== 0 && node.params.some((p) => p.editable)) {
      const note = document.createElement('p');
      note.className = 'hint';
      note.textContent = 'These are not on the pedal’s display or knobs. Those you can change here are saved with the sound when the sound is saved.';
      block.append(note);
    }
    // Inner nodes are not on the pedal's display or controls: all their
    // parameters are shown, in the effect's order.
    const { shown, hidden } = node.node === 0 ? displayOrder(node.params) : { shown: node.params, hidden: [] };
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
    const head = document.createElement('div');
    head.className = 'param-head';
    head.append(label);
    if (p.node === 0) {
      const phrases = bindingPhrases(p);
      if (p.displayName && p.displayName !== p.name) phrases.unshift(`“${p.displayName}”`);
      meta.textContent = phrases.join(' · ');
      head.append(meta);
    } else if (p.derived) {
      meta.className = 'param-meta derived-note';
      meta.textContent = 'Set by the chain.';
      this.setBy.set(p.key, meta);
      head.append(meta);
    }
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
      sel.addEventListener('change', () => session.setParameter(p.node, p.id, Number(sel.value)));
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
        session.setParameter(p.node, p.id, Number(range.value));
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
        if (num.value !== '' && Number.isFinite(v)) session.setParameter(p.node, p.id, v);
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
      reset.addEventListener('click', () => session.setParameter(p.node, p.id, p.defaultValue));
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

/**
 * The blocks and effects as nested lists.
 * @param {import('../model/chain-text.js').StructureItem} item
 * @returns {HTMLUListElement}
 */
function structureList(item) {
  const ul = document.createElement('ul');
  const li = document.createElement('li');
  li.textContent = item.text;
  if (item.settings.length) li.append(`: ${item.settings.join(', ')}`);
  if (item.children.length) {
    const inner = document.createElement('ul');
    for (const c of item.children) inner.append(...structureList(c).children);
    li.append(inner);
  }
  ul.append(li);
  return ul;
}

/**
 * A node's name, numbered in pre-order when other inner nodes share it
 * ("Demo Delay 1", "Demo Delay 2"), as the chain view names them.
 * @param {Effect} effect
 * @param {EffectNode} node
 */
export function numberedName(effect, node) {
  const name = node.name || node.key;
  if (node.node === 0) return name;
  const same = effect.nodes.filter((n) => n.node !== 0 && (n.name || n.key) === name);
  return same.length > 1 ? `${name} ${same.indexOf(node) + 1}` : name;
}
