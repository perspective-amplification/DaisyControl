// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { nodeKind, removeValue, setValue, walk } from '../model/chain-model.js';
import { compileChain, shortestFloat } from '../model/chain-json.js';
import { describeChain, effectFromTypes } from '../model/chain-text.js';
import { valueFits } from '../model/type-catalogue.js';
import { ParamKind } from '../link/protocol.js';
import { button, focusedKey, make, refocus, selectOf } from './dom.js';
import { structureList } from './effect-panel.js';

/** @typedef {import('./chain-editor.js').ChainEditor} ChainEditor */
/** @typedef {import('../link/messages.js').ParamRecord} ParamRecord */
/** @typedef {Record<string, any>} Json */

const FIELD_TEXT = { fixed: 'Fixed value', start: 'Starting value' };

/**
 * Fixed and starting values on the chain's effects (phase 7e). A fixed value
 * sets a parameter for good; a starting value is where a parameter the chain
 * leaves free starts, and where Reset goes back to. Parameters are chosen by
 * name from the effect types' descriptions (DESCRIBE_TYPE), and values are
 * checked against their ranges. A parallel or split block's settings are edited with
 * the tree, not here.
 */
export class ValuesPart {
  /** @param {ChainEditor} editor */
  constructor(editor) {
    this.editor = editor;
    /** @type {'fixed' | 'start'} */
    this.addField = 'fixed';
    /** @type {string | null} */
    this.addNode = null;
    /** @type {number | null} */
    this.addParam = null;
    this.root = make('div', undefined, 'chain-part');
    this.scope = make('p', '', 'hint');
    this.body = make('div');
    this.root.append(make('h4', 'Values on effects'),
      make('p', 'A fixed value sets an effect’s parameter for good. A starting value is where a parameter the chain leaves free starts, and where Reset goes back to; sounds can still change it.', 'hint'),
      this.scope, this.body);
  }

  get chain() { return /** @type {Json} */ (this.editor.chain); }

  /** The effect nodes, with their described types. */
  effects() {
    const types = this.editor.host.catalogue.types;
    return walk(this.chain).filter((e) => nodeKind(e.node) === 'effect').map((e) => ({
      name: /** @type {string} */ (e.name), key: e.node.effect, type: types.get(e.node.effect),
    }));
  }

  /** Parameters the chain sets: fixed values and mapping targets, by "node/id". */
  setByChain() {
    const chain = this.chain;
    const out = new Set((chain.fixed ?? []).map((/** @type {Json} */ f) => `${f.node}/${f.id}`));
    for (const c of chain.controls ?? []) for (const m of c.map ?? []) out.add(`${m.to}/${Math.trunc(m.id)}`);
    return out;
  }

  render() {
    const key = focusedKey(this.root);
    const chain = this.chain;
    const effects = this.effects();
    const byName = new Map(effects.map((e) => [e.name, e]));
    const selected = byName.get(this.editor.selected);
    this.scope.textContent = selected
      ? `Showing values on ${selected.name}. Select the root block in the tree to show them all.`
      : 'Showing values on every effect. Select an effect in the tree to show only its own.';
    const parts = [];
    for (const field of /** @type {const} */ (['fixed', 'start'])) {
      const list = (chain[field] ?? []).filter((/** @type {Json} */ v) => byName.has(v.node) && (!selected || v.node === selected.name));
      parts.push(make('h5', field === 'fixed' ? 'Fixed values' : 'Starting values'));
      if (!list.length) { parts.push(make('p', field === 'fixed' ? 'None.' : 'None: free parameters start at their effects’ defaults.', 'hint')); continue; }
      const table = make('table');
      const head = make('tr');
      for (const t of ['Effect', 'Parameter', 'Value', '']) head.append(make('th', t));
      const thead = make('thead');
      thead.append(head);
      const tbody = make('tbody');
      for (const v of list) tbody.append(this.row(field, v, byName.get(v.node)?.type?.params.get(v.id) ?? null));
      table.append(thead, tbody);
      const box = make('div', undefined, 'table-scroll');
      box.append(table);
      parts.push(box);
    }
    parts.push(this.adder(effects, selected?.name ?? null));
    this.body.replaceChildren(...parts);
    refocus(this.root, key);
  }

  /**
   * @param {'fixed' | 'start'} field @param {Json} v @param {ParamRecord | null} p
   */
  row(field, v, p) {
    const tr = make('tr');
    const name = p?.name ?? `#${v.id}`;
    tr.append(make('td', v.node), make('td', name));
    const td = make('td');
    const what = `${FIELD_TEXT[field]} of ${v.node} ${name}`;
    const focus = `${field}:${v.node}:${v.id}`;
    if (p && p.kind === ParamKind.ENUM && p.options?.length) {
      const sel = selectOf(p.options.map((o, k) => /** @type {[string, string]} */ ([String(k), o])), String(v.value));
      sel.setAttribute('aria-label', what);
      sel.dataset.focus = `${focus}:value`;
      sel.addEventListener('change', () => this.set(field, v.node, v.id, Number(sel.value), p, what));
      td.append(sel);
    } else {
      const input = /** @type {HTMLInputElement} */ (make('input'));
      input.type = 'number';
      input.step = p && (p.kind === ParamKind.INTEGER || p.kind === ParamKind.TIME) ? '1' : 'any';
      if (p) { input.min = String(p.min); input.max = String(p.max); }
      input.value = String(v.value);
      input.setAttribute('aria-label', what);
      input.dataset.focus = `${focus}:value`;
      input.addEventListener('change', () => setTimeout(() => this.set(field, v.node, v.id, Number(input.value), p, what), 0));
      td.append(input);
      if (p) td.append(make('span', ` ${shortestFloat(p.min)} to ${shortestFloat(p.max)}${p.kind === ParamKind.TIME ? ' ms' : ''}`, 'hint'));
    }
    const del = button('Delete', () => {
      this.editor.edit((c) => removeValue(c, field, v.node, v.id), `${what} deleted.`, { renumber: false });
    }, `Delete ${what}`);
    del.dataset.focus = `${focus}:delete`;
    const tdDel = make('td');
    tdDel.append(del);
    tr.append(td, tdDel);
    return tr;
  }

  /**
   * @param {'fixed' | 'start'} field @param {string} node @param {number} id @param {number} value
   * @param {ParamRecord | null} p @param {string} what
   */
  set(field, node, id, value, p, what) {
    if (!Number.isFinite(value) || (p && !valueFits(p, value))) {
      this.editor.host.say(`${what} not changed: ${p ? `it takes ${shortestFloat(p.min)} to ${shortestFloat(p.max)}${p.kind === ParamKind.ENUM || p.kind === ParamKind.INTEGER ? ', whole numbers' : ''}` : 'it needs a number'}.`);
      this.editor.render();
      return;
    }
    this.editor.edit((c) => setValue(c, field, node, id, value), `${what}: ${shortestFloat(value)}.`, { renumber: false });
  }

  /**
   * The row that adds a value.
   * @param {{ name: string, key: string, type: import('../model/type-catalogue.js').EffectType | undefined }[]} effects
   * @param {string | null} selected
   */
  adder(effects, selected) {
    const box = make('div', undefined, 'entry-fields');
    if (!effects.length) return make('p', 'Add an effect to the chain to give it values.', 'hint');
    if (selected) this.addNode = selected;
    if (!effects.some((e) => e.name === this.addNode)) this.addNode = effects[0].name;
    const effect = /** @type {typeof effects[number]} */ (effects.find((e) => e.name === this.addNode));
    const chain = this.chain;
    const taken = new Set([...(chain.fixed ?? []), ...(chain.start ?? [])].map((/** @type {Json} */ v) => `${v.node}/${v.id}`));
    const setBy = this.setByChain();
    const params = effect.type
      ? [...effect.type.params.values()].filter((p) => !taken.has(`${effect.name}/${p.id}`) && (this.addField === 'fixed' || !setBy.has(`${effect.name}/${p.id}`)))
      : [];
    if (!params.some((p) => p.id === this.addParam)) this.addParam = params[0]?.id ?? null;

    /** @param {string} text @param {HTMLSelectElement} sel @param {string} focus */
    const labelled = (text, sel, focus) => { const l = make('label', `${text} `); sel.dataset.focus = focus; l.append(sel); return l; };
    const fieldSel = selectOf([['fixed', 'Fixed value'], ['start', 'Starting value']], this.addField);
    fieldSel.addEventListener('change', () => { this.addField = /** @type {'fixed' | 'start'} */ (fieldSel.value); this.render(); });
    const nodeSel = selectOf(effects.map((e) => /** @type {[string, string]} */ ([e.name, `${e.name} (${e.type?.name ?? e.key})`])), this.addNode ?? '');
    nodeSel.disabled = !!selected;
    nodeSel.addEventListener('change', () => { this.addNode = nodeSel.value; this.render(); });
    const paramSel = selectOf(params.map((p) => /** @type {[string, string]} */ ([String(p.id), p.name])), String(this.addParam ?? ''));
    paramSel.addEventListener('change', () => { this.addParam = Number(paramSel.value); });
    const add = button('Add', () => this.add(effect, params), 'Add the value');
    add.dataset.focus = 'add';
    add.disabled = !params.length;
    box.append(labelled('Add a', fieldSel, 'add:field'), labelled('to', nodeSel, 'add:node'), labelled('for', paramSel, 'add:param'), add);
    const wrap = make('div');
    wrap.append(make('h5', 'Add a value'), box);
    if (!effect.type) wrap.append(make('p', `${effect.key} has not been described yet: connect to a pedal that has it to choose its parameters.`, 'hint'));
    else if (!params.length) wrap.append(make('p', this.addField === 'start' ? 'Every parameter of it already has a value, or is set by the chain (a starting value cannot go there).' : 'Every parameter of it already has a value.', 'hint'));
    return wrap;
  }

  /**
   * @param {{ name: string, type: import('../model/type-catalogue.js').EffectType | undefined }} effect
   * @param {ParamRecord[]} params
   */
  add(effect, params) {
    const p = params.find((x) => x.id === this.addParam);
    if (!p) return;
    const field = this.addField;
    // The description's numbers are 32-bit floats: held in their shortest form, as a file has them.
    this.editor.edit((c) => setValue(c, field, effect.name, p.id, shortestFloat(p.defaultValue)),
      `${FIELD_TEXT[field]} of ${effect.name} ${p.name} added at its default, ${shortestFloat(p.defaultValue)}; change it in the table.`, { renumber: false });
    /** @type {HTMLElement | null} */ (this.root.querySelector(`[data-focus="${CSS.escape(`${field}:${effect.name}:${p.id}:value`)}"]`))?.focus();
  }
}

/**
 * The chain described in plain words as it is edited, as phase 6c's chain
 * view writes it. In place of the pedal's description of a running chain, it
 * uses the effect types' descriptions read so far.
 */
export class DescriptionPart {
  /** @param {ChainEditor} editor */
  constructor(editor) {
    this.editor = editor;
    this.root = make('div', undefined, 'chain-part');
    this.body = make('div');
    this.root.append(make('h4', 'Description'), this.body);
  }

  render() {
    const chain = /** @type {Json} */ (this.editor.chain);
    const { record } = compileChain(chain);
    if (!record) {
      this.body.replaceChildren(make('p', 'The description appears once the chain has no problems (see the checks below).', 'hint'));
      return;
    }
    const effect = effectFromTypes(record, chain.name, this.editor.host.catalogue.types);
    const text = describeChain(record, effect);
    const out = [];
    /** @param {string} title @param {string[]} lines */
    const section = (title, lines) => {
      if (!lines.length) return;
      const ul = make('ul');
      for (const line of lines) ul.append(make('li', line));
      out.push(make('h5', title), ul);
    };
    out.push(make('h5', 'Blocks and effects'), structureList(text.structure));
    section('Fixed settings', text.fixed);
    section('Starting values', text.starts);
    section('Controls', text.controls);
    section('What the controls set', text.mappings);
    section('Tempo and LED', text.other);
    this.body.replaceChildren(...out);
  }
}
