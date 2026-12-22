// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { Mode, NONE_U8, ParamKind, PedalFunction, Platform, Routing } from '../link/protocol.js';
import { bindingPhrases, displayOrder, formatValue, paramKey, routingName } from '../model/effect.js';
import { functionNotes } from '../model/functions.js';
import { SIDE_NAMES } from '../model/chain-model.js';
import { modeName } from '../model/session.js';
import { drawingOfRecord } from '../model/chain-drawing.js';
import { noteRecord } from '../model/chain-notes.js';
import { describeChain, setByNotes } from '../model/chain-text.js';
import { ChainDrawingView } from './chain-drawing-view.js';
import { button } from './dom.js';
import { paramRow } from './param-row.js';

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
 * @property {HTMLButtonElement} tuner
 * @property {HTMLButtonElement} metronome
 * @property {HTMLButtonElement} volume Expression volume
 * @property {HTMLElement} functions Why a function cannot be used or heard now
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
  if (st.mode === Mode.TUNER) return 'The tuner is open, and the pedal’s output is muted. To leave it, press Tuner here or hold footswitch Up on the pedal.';
  if (st.mode === Mode.SETTINGS) return 'The pedal is in its settings. Effects can be changed again when it leaves them.';
  if (st.soundMenu) return 'The pedal’s sound menu is open. Parameters and sounds can be changed again when it is closed; bypass, the metronome and expression volume still work.';
  if (st.invalidSound) {
    return `Sound ${st.soundIndex + 1} is invalid: its effect is not on the pedal, it was saved for another version of the effect, or its values do not fit the effect. The pedal passes the signal through unchanged.`;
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
  if (st.soundMenu) out.push('sound menu open');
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
    /** The current chain's schematic, kept while its section is drawn again. */
    this.drawing = new ChainDrawingView();

    els.bypass.addEventListener('click', () => {
      void session.setBypass(!session.state?.bypassed);
    });

    this.functionButtons().forEach(([fn, b]) => b.addEventListener('click', () => {
      void session.setFunction(fn, !session.functionView(fn).on);
    }));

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

  /** @returns {[number, HTMLButtonElement][]} */
  functionButtons() {
    const { tuner, metronome, volume } = this.els;
    return [[PedalFunction.TUNER, tuner], [PedalFunction.METRONOME, metronome], [PedalFunction.VOLUME, volume]];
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
    for (const [fn, b] of this.functionButtons()) {
      const view = s.functionView(fn);
      b.setAttribute('aria-pressed', view.on ? 'true' : 'false');
      b.disabled = !view.allowed;
    }
    const notes = s.live ? functionNotes(st).join(' ') : '';
    els.functions.textContent = notes;
    els.functions.hidden = !notes;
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
    const save = document.createElement('div');
    save.className = 'buttons';
    save.append(button('Save the drawing (SVG)', () => { this.drawing.save(effect.root.name || effect.root.key); }));
    details.append(this.drawing.root, save, h, structureList(text.structure));
    section('Fixed settings', text.fixed);
    section('Starting values', text.starts, 'Free inner parameters start here, and Reset goes back here.');
    section('Controls', text.controls);
    section('What the controls set', text.mappings, 'Applied in this order: when two set the same parameter, the later one wins. Results are kept within each parameter’s range.');
    section('Tempo and LED', text.other);
    const open = box.querySelector('details')?.open ?? false;
    details.open = open;
    box.replaceChildren(details);
    this.drawing.show(noteRecord(drawingOfRecord(entry.record, effect), entry.record), null, session.conn.info?.platform !== Platform.AMP);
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
    // Which side of a split it is, and a block's kind unless its name says it.
    const words = [];
    const parent = node.node === 0 ? undefined : effect.nodes[node.parent];
    if (parent?.routing === Routing.SPLIT) words.push(`${SIDE_NAMES[parent.children.indexOf(node)] ?? 'Extra'} side`);
    const kind = routingName(node.routing);
    if (kind && kind !== node.name) words.push(kind);
    if (parent?.routing === Routing.SPLIT && kind && !node.children.length) words.push('dry');
    const routing = words.join(', ');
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
    // Tempo mode, for a time parameter linked to an enum switch.
    const toggle = p.kind === ParamKind.TIME && p.modeToggle !== undefined && p.modeToggle !== NONE_U8
      ? effect.params.get(paramKey(p.node, p.modeToggle)) : undefined;
    /** @type {HTMLElement | undefined} */
    let tempo;
    if (toggle) {
      tempo = document.createElement('span');
      tempo.className = 'tempo-note';
      const deps = this.dependents.get(toggle.key) ?? [];
      deps.push(p.key);
      this.dependents.set(toggle.key, deps);
    }
    const { row, head, update, setEnabled } = paramRow(p, {
      id: `param-${effect.index}-${p.node}-${p.id}`,
      set: (value) => session.setParameter(p.node, p.id, value),
      isPending: (key) => session.isPending(key),
      extra: tempo,
      onUpdate: () => {
        if (tempo && toggle) tempo.textContent = `${toggle.name}: ${formatValue(toggle, toggle.value)}`;
      },
    });

    const meta = document.createElement('span');
    meta.className = 'param-meta';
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
    this.rows.set(p.key, { update, setEnabled });
    return row;
  }
}

/**
 * The blocks and effects as nested lists.
 * @param {import('../model/chain-text.js').StructureItem} item
 * @returns {HTMLUListElement}
 */
export function structureList(item) {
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
