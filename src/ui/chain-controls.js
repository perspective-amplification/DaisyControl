// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import {
  BlockSetting, ControlKinds, SIDE_NAMES, addControl, changeControlKind, controlProblems, mappingRange, moveControl, moveMapping,
  newControl, nextControlId, nodeKind, removeControl, removeMapping, replaceControl, setMapping, walk,
} from '../model/chain-model.js';
import { shortestFloat } from '../model/chain-json.js';
import { UNKNOWN_PANEL_KNOBS, knobLabel } from '../model/panel.js';
import { MAX_NAME_LENGTH } from '../link/protocol.js';
import { button, focusedKey, make, refocus, selectOf } from './dom.js';

/** @typedef {import('./chain-editor.js').ChainEditor} ChainEditor */
/** @typedef {Record<string, any>} Json */

const KIND_TEXT = { value: 'Value', enum: 'Choice (enum)', time: 'Time', integer: 'Whole number' };
const CURVES = [['lin', 'Linear'], ['log', 'Log'], ['log_a', 'Log A'], ['reverse_log', 'Reverse log'], ['w_taper', 'W'], ['squared', 'Squared'], ['cubed', 'Cubed']];
const MACROS = [['none', 'None'], ['mix', 'Mix'], ['depth', 'Depth'], ['rate', 'Rate'], ['feedback', 'Feedback'], ['subdivision', 'Subdivision']];
const OPTION_LENGTH = 15;

/** @param {number} v */
const num = (v) => shortestFloat(v);

/** @param {unknown} o @returns {{ display: string, label: string }} */
const optionOf = (o) => (typeof o === 'string' ? { display: o, label: '' } : { display: /** @type {any} */ (o).display ?? '', label: /** @type {any} */ (o).label ?? '' });

/** An option as chain-json.md writes it: plain text when it has no label. @param {{ display: string, label: string }} o */
const optionJson = (o) => (o.label ? { display: o.display, label: o.label } : o.display);

/**
 * The chain's controls (phase 7e): a list in the pedal's order, each opened
 * in a form for its kind, range, options, binding, macro role, display and
 * tempo fields, and its mappings to effects' parameters. A change is checked
 * with chain-json.md's rules (`controlProblems`) and goes into the draft only
 * when the control has no problems; until then it is held in the form and
 * its problems shown there.
 */
export class ControlsPart {
  /** @param {ChainEditor} editor */
  constructor(editor) {
    this.editor = editor;
    /** ID of the control open in the form, or null. @type {number | null} */
    this.openId = null;
    /** A changed control not yet applied, because it has problems. @type {Json | null} */
    this.pending = null;
    /** @type {string[]} */
    this.problems = [];
    /** Focus key to move the focus to after the next drawing. @type {string | null} */
    this.focusNext = null;

    this.root = make('div', undefined, 'chain-part');
    const head = make('h4', 'Controls');
    const hint = make('p', 'A chain’s controls are what the pedal and the app show for it. Mappings pass a control’s value to effects’ parameters. A change is applied when you leave the field, if the control has no problems.', 'hint');
    const tempoLabel = make('label', 'Tempo control (holds the chain’s tempo, in beats per minute) ');
    this.tempo = selectOf([], '');
    this.tempo.dataset.focus = 'tempo';
    this.tempo.addEventListener('change', () => this.changeTempo(this.tempo.value));
    tempoLabel.append(this.tempo);
    this.list = make('ol', undefined, 'entries');
    const addLabel = make('label', 'Kind of the new control ');
    this.addKind = selectOf(ControlKinds.map((k) => [k, KIND_TEXT[/** @type {keyof KIND_TEXT} */ (k)]]), 'value');
    addLabel.append(this.addKind);
    const add = button('Add control', () => this.add());
    add.dataset.focus = 'add';
    const addRow = make('div', undefined, 'buttons');
    addRow.append(addLabel, add);
    this.root.append(head, hint, tempoLabel, this.list, addRow);
  }

  get chain() { return /** @type {Json} */ (this.editor.chain); }

  /** The open control as it is in the draft. */
  current() {
    return /** @type {Json | undefined} */ ((this.chain.controls ?? []).find((/** @type {Json} */ c) => c.id === this.openId));
  }

  /** The open control with any change not yet applied. */
  base() { return structuredClone(this.pending ?? this.current() ?? {}); }

  /**
   * Applies a changed control, or holds it with its problems.
   * @param {Json} next @param {string} said
   */
  apply(next, said) {
    const id = /** @type {number} */ (this.openId);
    const problems = controlProblems(this.chain, next, id);
    if (problems.length) {
      this.pending = next;
      this.problems = problems;
      this.editor.host.say(`Not applied yet: ${problems.join('; ')}.`);
      this.editor.render();
      return;
    }
    this.pending = null;
    this.problems = [];
    const ids = next.id !== id ? new Map([[id, next.id]]) : undefined;
    // Set first: the edit draws the form again.
    this.openId = next.id;
    if (!this.editor.edit((c) => replaceControl(c, id, next), said, { controlIds: ids })) {
      this.openId = id;
      this.editor.render();
    }
  }

  /** @param {(c: Json) => Json | void} change @param {string} said */
  change(change, said) {
    const c = this.base();
    const out = change(c) ?? c;
    this.apply(out, said);
  }

  add() {
    let c;
    try {
      c = newControl(this.chain, this.addKind.value);
    } catch (err) {
      this.editor.host.say(`Not added: ${/** @type {Error} */ (err).message}.`);
      return;
    }
    this.closeForm(false);
    this.focusNext = 'f:name';
    this.openId = c.id;
    if (!this.editor.edit((ch) => addControl(ch, c), `Added control “${c.name}” (ID ${c.id}). Give it a name, a range and mappings.`)) this.openId = null;
  }

  /** @param {number} id */
  open(id) {
    this.closeForm(false);
    this.openId = id;
    this.focusNext = 'f:name';
    this.editor.render();
  }

  /** @param {boolean} draw */
  closeForm(draw = true) {
    const id = this.openId;
    if (this.pending) this.editor.host.say('Changes that were not applied yet were discarded.');
    this.pending = null;
    this.problems = [];
    this.openId = null;
    if (draw) {
      this.focusNext = `c${id}:edit`;
      this.editor.render();
    }
  }

  /** @param {number} id @param {number} by */
  move(id, by) {
    const controls = this.chain.controls ?? [];
    const i = controls.findIndex((/** @type {Json} */ c) => c.id === id);
    const to = i + by;
    if (i < 0 || to < 0 || to >= controls.length) return;
    this.focusNext = `c${id}:${by < 0 ? 'up' : 'down'}`;
    this.editor.edit((c) => moveControl(c, id, to), `Moved control “${controls[i].name}” to place ${to + 1} of ${controls.length}.`, { renumber: false });
  }

  /** @param {number} id */
  duplicate(id) {
    const controls = this.chain.controls ?? [];
    const i = controls.findIndex((/** @type {Json} */ c) => c.id === id);
    const newId = nextControlId(this.chain);
    if (i < 0 || newId < 0) { this.editor.host.say('Not copied: a chain has at most 128 control IDs.'); return; }
    const copy = { ...structuredClone(controls[i]), id: newId, name: `${controls[i].name} copy`.slice(0, MAX_NAME_LENGTH) };
    const hadMap = !!copy.map?.length;
    delete copy.map;
    this.focusNext = `c${newId}:edit`;
    this.editor.edit((c) => addControl(c, copy, i + 1), `Copied as “${copy.name}” (ID ${newId})${hadMap ? ', without its mappings' : ''}.`, { renumber: false });
  }

  /** @param {number} id */
  remove(id) {
    const controls = this.chain.controls ?? [];
    const i = controls.findIndex((/** @type {Json} */ c) => c.id === id);
    if (i < 0) return;
    if (this.openId === id) { this.pending = null; this.problems = []; this.openId = null; }
    const next = controls[i + 1] ?? controls[i - 1];
    this.focusNext = next ? `c${next.id}:delete` : 'add';
    /** @type {string[]} */
    let dropped = [];
    this.editor.edit((c) => { const r = removeControl(c, id); dropped = r.dropped; return r.chain; },
      `Deleted control “${controls[i].name}”.`, { dropped: () => dropped });
  }

  /** @param {string} value */
  changeTempo(value) {
    this.editor.edit((c) => {
      const out = { ...c };
      if (value === '') delete out.tempo;
      else out.tempo = Number(value);
      return out;
    }, value === '' ? 'The chain has no tempo control.' : `Control ${value} holds the chain’s tempo.`, { renumber: false });
  }

  // ------------------------------------------------------------ drawing

  render() {
    const chain = this.chain;
    const fresh = this.focusNext !== null;
    const key = this.focusNext ?? focusedKey(this.root);
    this.focusNext = null;
    const controls = /** @type {Json[]} */ (chain.controls ?? []);
    if (this.openId !== null && !controls.some((c) => c.id === this.openId)) { this.openId = null; this.pending = null; this.problems = []; }

    const values = controls.filter((c) => (c.kind ?? 'value') === 'value');
    this.tempo.replaceChildren(...selectOf([['', 'None'], ...values.map((c) => /** @type {[string, string]} */ ([String(c.id), `${c.name} (ID ${c.id})`]))], '').children);
    this.tempo.value = chain.tempo === undefined ? '' : String(chain.tempo);

    this.list.replaceChildren(...controls.map((c, i) => this.item(c, i, controls.length)));
    if (!controls.length) this.list.append(make('li', 'No controls yet.', 'hint'));
    refocus(this.root, key);
    // A field just made (a name, an option) is selected, so typing replaces it.
    const a = document.activeElement;
    if (fresh && a instanceof HTMLInputElement && a.type === 'text') a.select();
  }

  /** @param {Json} c @param {number} i @param {number} count */
  item(c, i, count) {
    const li = make('li');
    const open = this.openId === c.id;
    const row = make('div', undefined, 'entry-fields');
    const text = make('span');
    text.append(make('strong', c.name), `, ${this.summary(c)}`);
    /** @param {string} t @param {string} label @param {string} k @param {() => void} f @param {boolean} [off] */
    const b = (t, label, k, f, off = false) => {
      const el = button(t, f, `${label} ${c.name}`);
      el.dataset.focus = `c${c.id}:${k}`;
      el.disabled = off;
      return el;
    };
    const actions = make('span', undefined, 'buttons');
    const edit = b(open ? 'Done' : 'Edit…', open ? 'Done with' : 'Edit', 'edit', () => (open ? this.closeForm() : this.open(c.id)));
    edit.setAttribute('aria-expanded', String(open));
    actions.append(edit,
      b('Move up', 'Move up', 'up', () => this.move(c.id, -1), i === 0),
      b('Move down', 'Move down', 'down', () => this.move(c.id, 1), i === count - 1),
      b('Duplicate', 'Duplicate', 'duplicate', () => this.duplicate(c.id)),
      b('Delete', 'Delete', 'delete', () => this.remove(c.id)));
    row.append(text, actions);
    li.append(row);
    if (open) li.append(this.form());
    return li;
  }

  /** A short line about a control. @param {Json} c */
  summary(c) {
    const kind = c.kind ?? 'value';
    const parts = [`ID ${c.id}`, KIND_TEXT[/** @type {keyof KIND_TEXT} */ (kind)] ?? kind];
    if (kind === 'enum') parts.push((c.options ?? []).map((o) => optionOf(o).display).join(' / '));
    else parts.push(`${num(c.min)} to ${num(c.max)}${kind === 'time' ? ' ms' : ''}`);
    if (c.knob) parts.push(`knob ${knobLabel(c.knob.index)}`);
    if (c.macro && c.macro !== 'none') parts.push(`${c.macro} macro`);
    const n = (c.map ?? []).length;
    parts.push(`${n} mapping${n === 1 ? '' : 's'}`);
    return parts.join(', ');
  }

  // ------------------------------------------------------------ the form

  form() {
    const c = this.base();
    const kind = c.kind ?? 'value';
    const box = make('div', undefined, 'control-form');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', `Control ${c.name ?? ''}`);
    const problems = make('ul', undefined, 'problem');
    problems.id = 'control-problems';
    for (const p of this.problems) problems.append(make('li', `Not applied yet: ${p}`));
    box.append(problems);

    const fields = (/** @type {HTMLElement[]} */ ...els) => {
      const row = make('div', undefined, 'entry-fields');
      row.append(...els);
      box.append(row);
      return row;
    };

    fields(
      this.text('Name', 'name', c.name ?? '', MAX_NAME_LENGTH, (v, x) => { x.name = v; }, (v) => `Control renamed “${v}”.`),
      this.number('ID', 'id', c.id, { min: 0, max: 127, step: 1 }, (v, x) => { x.id = v; }, (v) => `Control ID ${v}; sounds’ values on it follow.`),
      this.select('Kind', 'kind', ControlKinds.map((k) => [k, KIND_TEXT[/** @type {keyof KIND_TEXT} */ (k)]]), kind, (v) => {
        const r = changeControlKind(this.base(), v);
        this.apply(r.control, `Kind: ${KIND_TEXT[/** @type {keyof KIND_TEXT} */ (v)]}.${r.cleared.length ? ` It no longer has ${r.cleared.join(', ')}.` : ''}`);
      }, true),
    );

    // Range, or options for an enum.
    if (kind === 'enum') {
      const options = (c.options ?? []).map(optionOf);
      const h = make('h5', 'Options');
      box.append(h, make('p', `Display text is what the pedal shows (up to ${OPTION_LENGTH} characters); the label, if given, is the readable name the app shows.`, 'hint'));
      const ol = make('ol', undefined, 'entries');
      options.forEach((o, k) => {
        const li = make('li', undefined, 'entry-fields');
        /** @param {(list: { display: string, label: string }[]) => void} f */
        const withOptions = (f) => (/** @type {Json} */ x) => { const list = (x.options ?? []).map(optionOf); f(list); x.options = list.map(optionJson); };
        const setOptions = (/** @type {(list: { display: string, label: string }[]) => void} */ f, /** @type {string} */ said) => this.change(withOptions(f), said);
        li.append(
          this.text(`Option ${k + 1} display`, `opt${k}:display`, o.display, OPTION_LENGTH, (v, x) => withOptions((l) => { l[k].display = v; })(x), (v) => `Option ${k + 1} shows “${v}”.`),
          this.text(`Option ${k + 1} label`, `opt${k}:label`, o.label, MAX_NAME_LENGTH, (v, x) => withOptions((l) => { l[k].label = v; })(x), () => `Option ${k + 1}’s label changed.`, true),
        );
        const up = button('Move up', () => setOptions((l) => { l.splice(k - 1, 0, ...l.splice(k, 1)); }, `Option ${k + 1} moved up. Sounds and the default keep their option numbers.`), `Move option ${k + 1} up`);
        up.disabled = k === 0;
        up.dataset.focus = `opt${k}:up`;
        const del = button('Delete', () => {
          this.focusNext = 'opt:add';
          this.change((x) => {
            withOptions((l) => { l.splice(k, 1); })(x);
            if (x.default >= x.options.length) x.default = Math.max(0, x.options.length - 1);
          }, `Option ${k + 1} deleted.`);
        }, `Delete option ${k + 1}`);
        del.dataset.focus = `opt${k}:delete`;
        li.append(up, del);
        ol.append(li);
      });
      box.append(ol);
      const addOpt = button('Add option', () => {
        this.focusNext = `f:opt${options.length}:display`;
        this.change((x) => { withOptionsAdd(x); }, `Option ${options.length + 1} added.`);
      });
      addOpt.dataset.focus = 'opt:add';
      const withOptionsAdd = (/** @type {Json} */ x) => { x.options = [...(x.options ?? []), `Option ${(x.options ?? []).length + 1}`]; };
      fields(
        addOpt,
        this.select('Default', 'default', options.map((o, k) => [String(k), o.label || o.display]), String(c.default ?? 0), (v) => this.change((x) => { x.default = Number(v); }, `Default: option ${Number(v) + 1}.`)),
        this.check('Wraps round', 'wrap', c.wrap ?? true, (v) => this.change((x) => { if (v) delete x.wrap; else x.wrap = false; }, v ? 'It wraps round.' : 'It stops at its ends.')),
      );
    } else {
      const unit = kind === 'time' ? ' (ms)' : '';
      const step = kind === 'integer' || kind === 'time' ? 1 : 'any';
      fields(
        this.number(`Minimum${unit}`, 'min', c.min, { step }, (v, x) => { x.min = v; }, (v) => `Minimum ${num(v)}.`),
        this.number(`Maximum${unit}`, 'max', c.max, { step }, (v, x) => { x.max = v; }, (v) => `Maximum ${num(v)}.`),
        this.number(`Default${unit}`, 'default', c.default, { step }, (v, x) => { x.default = v; }, (v) => `Default ${num(v)}.`),
      );
    }

    // On the pedal: a knob or none (protocol version 13). E1 selects and E2
    // edits any control on the display, so step and reversed are always here.
    box.append(make('h5', 'On the pedal'));
    const panel = this.editor.host.session.panel;
    const knobs = panel?.knobs ?? UNKNOWN_PANEL_KNOBS;
    const at = c.knob ? c.knob.index : -1;
    /** @type {[string, string][]} */
    const knobOptions = [['', 'Not on a knob']];
    for (let k = 0; k < Math.max(knobs, at + 1); k++) {
      knobOptions.push([String(k), k < knobs ? knobLabel(k) : `${knobLabel(k)} (the pedal has no such knob)`]);
    }
    const bindRow = fields(this.select('Knob', 'knob', knobOptions, at < 0 ? '' : String(at), (v) => this.change((x) => {
      if (v === '') delete x.knob;
      else x.knob = { ...(x.knob ?? {}), index: Number(v) };
    }, v === '' ? 'Not on a knob.' : `On ${knobLabel(Number(v))}.`)));
    if (c.knob) {
      bindRow.append(this.select('Curve', 'curve', CURVES, c.knob.curve ?? 'lin', (v) => this.change((x) => { if (v === 'lin') delete x.knob.curve; else x.knob.curve = v; }, `Knob curve: ${v}.`)));
    }
    fields(
      this.number('E2 step when editing', 'step', c.step ?? 0.01, { step: 'any' }, (v, x) => { if (v === 0.01) delete x.step; else x.step = v; }, (v) => `E2 moves it by ${num(v)} a click.`),
      this.check('E2 edits it reversed', 'reversed', !!c.reversed, (v) => this.change((x) => { if (v) x.reversed = true; else delete x.reversed; }, v ? 'E2 edits it reversed.' : 'E2 edits it the usual way.')),
    );
    box.append(make('p', panel
      ? 'On the pedal, E1 selects any control on the display and E2 edits it; only a knob drives a control directly. A time control’s mode toggle is switched with E2’s push while the time control is selected.'
      : `No pedal is connected, so ${knobLabel(0)} to ${knobLabel(UNKNOWN_PANEL_KNOBS - 1)} are offered; a pedal refuses a knob it does not have. E1 selects any control on the display and E2 edits it.`, 'hint'));
    const macro = c.macro ?? 'none';
    const primary = this.check('Primary for its role', 'primary', c.primary ?? true, (v) => this.change((x) => { if (v) delete x.primary; else x.primary = false; }, v ? 'Primary for its macro role.' : 'Not primary for its macro role.'));
    /** @type {HTMLInputElement} */ (primary.querySelector('input')).disabled = macro === 'none';
    const rowValue = c.row === undefined || c.row === 'auto' ? 'auto' : c.row === 'hidden' ? 'hidden' : 'row';
    const rowFields = fields(
      this.select('Macro role', 'macro', MACROS, macro, (v) => this.change((x) => { if (v === 'none') { delete x.macro; delete x.primary; } else x.macro = v; }, `Macro role: ${v}.`)),
      primary,
      this.select('Display', 'row', [['auto', 'After the last row in use'], ['hidden', 'Hidden'], ['row', 'A given row']], rowValue, (v) => this.change((x) => {
        if (v === 'auto') delete x.row; else if (v === 'hidden') x.row = 'hidden'; else x.row = 0;
      }, v === 'row' ? 'Shown on row 1.' : v === 'hidden' ? 'Not shown on the display.' : 'Shown on the row after the last in use.')),
    );
    if (rowValue === 'row') {
      rowFields.append(this.number('Row (1 is the top)', 'rownum', c.row + 1, { min: 1, max: this.editor.host.session.panel?.rowLimit ?? 254, step: 1 }, (v, x) => { x.row = v - 1; }, (v) => `Shown on row ${v}.`));
    }
    const scaled = 'scale' in c;
    const scaleRow = fields(this.check('Show the value scaled', 'scaled', scaled, (v) => this.change((x) => { if (v) x.scale = 1; else delete x.scale; }, v ? 'The display shows the value × the scale.' : 'The display shows the value as it is.')));
    if (scaled) scaleRow.append(this.number('Display scale', 'scale', c.scale, { step: 'any' }, (v, x) => { x.scale = v; }, (v) => `The display shows the value × ${num(v)}.`));

    if (kind === 'time') {
      const others = /** @type {Json[]} */ (this.chain.controls ?? []).filter((x) => x.id !== this.openId);
      const toggles = others.filter((x) => x.kind === 'enum' && (x.options ?? []).length === 2);
      const links = others.filter((x) => (x.kind ?? 'value') === 'value');
      /** @param {Json[]} list @returns {[string, string][]} */
      const opts = (list) => [['', 'None'], ...list.map((x) => /** @type {[string, string]} */ ([String(x.id), `${x.name} (ID ${x.id})`]))];
      box.append(make('h5', 'Tempo mode'), make('p', 'A mode toggle is a choice with two options; its second selects tempo mode. A tempo link is a value control holding the tempo in beats per minute.', 'hint'));
      fields(
        this.text('Name in tempo mode', 'tempoName', c.tempoName ?? '', MAX_NAME_LENGTH, (v, x) => { if (v) x.tempoName = v; else delete x.tempoName; }, () => 'Tempo-mode name changed.', true),
        this.select('Mode toggle', 'modeToggle', opts(toggles), c.modeToggle === undefined ? '' : String(c.modeToggle), (v) => this.change((x) => { if (v === '') { delete x.modeToggle; delete x.tempoLink; } else x.modeToggle = Number(v); }, v === '' ? 'No mode toggle (nor tempo link).' : `Mode toggle: control ${v}.`)),
        this.select('Tempo link', 'tempoLink', opts(links), c.tempoLink === undefined ? '' : String(c.tempoLink), (v) => this.change((x) => { if (v === '') delete x.tempoLink; else x.tempoLink = Number(v); }, v === '' ? 'No tempo link.' : `Tempo from control ${v}.`)),
      );
    }

    box.append(this.mappings(c));
    for (const input of box.querySelectorAll('input, select')) input.setAttribute('aria-describedby', problems.id);
    return box;
  }

  /** What a mapping can target: effects' parameters and parallel and split blocks' settings. */
  targets() {
    const types = this.editor.host.catalogue.types;
    /** @type {{ node: string, text: string, params: { id: number, name: string, min?: number, max?: number }[] | null }[]} */
    const out = [];
    for (const e of walk(this.chain)) {
      const kind = nodeKind(e.node);
      const name = e.name ?? 'root';
      if (kind === 'effect') {
        const type = types.get(e.node.effect);
        out.push({
          node: name,
          text: `${name} (${type?.name ?? e.node.effect})`,
          params: type ? [...type.params.values()].map((p) => ({ id: p.id, name: p.name, min: p.min, max: p.max })) : null,
        });
      } else if (kind === 'parallel') {
        const n = e.node.parallel.length;
        const params = [{ id: BlockSetting.DRY_LEVEL, name: 'Dry level', min: 0, max: 1 }];
        for (let k = 0; k < n; k++) params.push({ id: BlockSetting.BRANCH_GAIN + k, name: `Branch ${k + 1} gain`, min: 0, max: 2 });
        for (let k = 0; k < n; k++) params.push({ id: BlockSetting.WET_ONLY + k, name: `Branch ${k + 1} wet only`, min: 0, max: 1 });
        out.push({ node: name, text: `${name} (parallel block)`, params });
      } else if (kind === 'split') {
        const params = SIDE_NAMES.map((side, k) => ({ id: BlockSetting.BRANCH_GAIN + k, name: `${side} level`, min: 0, max: 2 }));
        params.push({ id: BlockSetting.MIX_TO_MONO, name: 'Mix to mono', min: 0, max: 1 });
        out.push({ node: name, text: `${name} (split)`, params });
      }
    }
    return out;
  }

  /** @param {Json} c */
  mappings(c) {
    const box = make('div');
    box.append(make('h5', 'Mappings'), make('p', 'Each sets an effect’s parameter from this control: linear is scale × value + offset; reciprocal is scale ÷ value + offset, skipped while the value is 0. The pedal keeps results within the parameter’s range. Applied in order, so a later one to the same parameter wins.', 'hint'));
    const targets = this.targets();
    const map = /** @type {Json[]} */ (c.map ?? []);
    const enums = /** @type {Json[]} */ ((this.chain.controls ?? []).map((/** @type {Json} */ x) => (x.id === this.openId ? c : x))).filter((x) => x.kind === 'enum');
    /** @type {[string, string][]} */
    const whenOptions = [['', 'Always']];
    for (const e of enums) (e.options ?? []).forEach((/** @type {unknown} */ o, k) => whenOptions.push([`${e.id}:${k}`, `${e.name} is ${optionOf(o).label || optionOf(o).display}`]));
    const ol = make('ol', undefined, 'entries');
    map.forEach((m, k) => {
      const li = make('li');
      const row = make('div', undefined, 'entry-fields');
      const target = targets.find((t) => t.node === m.to);
      /** @param {(x: Json) => void} f @param {string} said */
      const set = (f, said) => this.change((x) => setMapping(x, k, (() => { const y = structuredClone(x.map[k]); f(y); return y; })()), said);
      row.append(this.select(`Mapping ${k + 1} target`, `m${k}:to`, targets.map((t) => [t.node, t.text]), m.to, (v) => {
        const t = targets.find((x) => x.node === v);
        set((y) => { y.to = v; y.id = t?.params?.[0]?.id ?? 0; }, `Mapping ${k + 1} now sets ${v}.`);
      }));
      if (target?.params) {
        const known = target.params.some((p) => p.id === m.id);
        const list = target.params.map((p) => /** @type {[string, string]} */ ([String(p.id), p.name]));
        if (!known) list.unshift([String(m.id), `#${m.id} (not described)`]);
        row.append(this.select(`Mapping ${k + 1} parameter`, `m${k}:id`, list, String(m.id), (v) => set((y) => { y.id = Number(v); }, `Mapping ${k + 1} sets ${target.params?.find((p) => p.id === Number(v))?.name ?? `#${v}`}.`)));
      } else {
        row.append(this.number(`Mapping ${k + 1} parameter ID`, `m${k}:id`, m.id, { min: 0, max: 255, step: 1 }, (v, x) => { x.map[k].id = v; }, (v) => `Mapping ${k + 1} sets parameter ${v}.`));
      }
      row.append(
        this.select(`Mapping ${k + 1} kind`, `m${k}:kind`, [['linear', 'Linear'], ['reciprocal', 'Reciprocal']], m.kind ?? 'linear', (v) => set((y) => { if (v === 'linear') delete y.kind; else y.kind = v; }, `Mapping ${k + 1} is ${v}.`)),
        this.number(`Mapping ${k + 1} scale`, `m${k}:scale`, m.scale ?? 1, { step: 'any' }, (v, x) => { if (v === 1) delete x.map[k].scale; else x.map[k].scale = v; }, (v) => `Mapping ${k + 1} scale ${num(v)}.`),
        this.number(`Mapping ${k + 1} offset`, `m${k}:offset`, m.offset ?? 0, { step: 'any' }, (v, x) => { if (v === 0) delete x.map[k].offset; else x.map[k].offset = v; }, (v) => `Mapping ${k + 1} offset ${num(v)}.`),
        this.select(`Mapping ${k + 1} applies`, `m${k}:when`, whenOptions, m.when ? `${m.when.control}:${m.when.option}` : '', (v) => set((y) => {
          if (v === '') delete y.when;
          else { const [cid, opt] = v.split(':').map(Number); y.when = { control: cid, option: opt }; }
        }, v === '' ? `Mapping ${k + 1} always applies.` : `Mapping ${k + 1} applies only on one option.`)),
      );
      const up = button('Move up', () => { this.focusNext = `m${k - 1}:up`; this.change((x) => moveMapping(x, k, k - 1), `Mapping ${k + 1} moved up.`); }, `Move mapping ${k + 1} up`);
      up.disabled = k === 0;
      up.dataset.focus = `m${k}:up`;
      const down = button('Move down', () => { this.focusNext = `m${k + 1}:down`; this.change((x) => moveMapping(x, k, k + 1), `Mapping ${k + 1} moved down.`); }, `Move mapping ${k + 1} down`);
      down.disabled = k === map.length - 1;
      down.dataset.focus = `m${k}:down`;
      const del = button('Delete', () => { this.focusNext = map.length > 1 ? `m${Math.min(k, map.length - 2)}:delete` : 'm:add'; this.change((x) => removeMapping(x, k), `Mapping ${k + 1} deleted.`); }, `Delete mapping ${k + 1}`);
      del.dataset.focus = `m${k}:delete`;
      row.append(up, down, del);
      li.append(row);
      const range = mappingRange(m, c);
      const p = target?.params?.find((x) => x.id === m.id);
      let note = range ? `Writes ${num(range.low)} to ${num(range.high)}` : 'Has no bound, as the control can be 0';
      if (range && p && p.min !== undefined && p.max !== undefined) {
        note += range.low < p.min || range.high > p.max
          ? `; ${p.name} takes ${num(p.min)} to ${num(p.max)}, so the pedal clamps it.`
          : `, within ${p.name}’s ${num(p.min)} to ${num(p.max)}.`;
      } else note += '.';
      li.append(make('p', note, 'hint'));
      ol.append(li);
    });
    box.append(ol);
    const first = targets.find((t) => t.params?.length) ?? targets[0];
    const add = button('Add mapping', () => {
      this.focusNext = `f:m${map.length}:to`;
      this.change((x) => setMapping(x, (x.map ?? []).length, { to: first.node, id: first.params?.[0]?.id ?? 0 }), `Mapping ${map.length + 1} added: choose what it sets.`);
    });
    add.dataset.focus = 'm:add';
    add.disabled = !first;
    box.append(add);
    if (!first) box.append(make('p', 'Add an effect to the chain first.', 'hint'));
    return box;
  }

  // ------------------------------------------------------------ fields

  /**
   * A text field; `set` changes the control it is given.
   * @param {string} labelText @param {string} key @param {string} value @param {number} max
   * @param {(v: string, x: Json) => void} set @param {(v: string) => string} said @param {boolean} [allowEmpty]
   */
  text(labelText, key, value, max, set, said, allowEmpty = false) {
    const label = make('label', `${labelText} `);
    const input = /** @type {HTMLInputElement} */ (make('input'));
    input.type = 'text';
    input.maxLength = max;
    input.spellcheck = false;
    input.value = value;
    input.dataset.focus = `f:${key}`;
    input.addEventListener('change', () => setTimeout(() => {
      const v = input.value;
      if (!v && !allowEmpty) { this.editor.host.say(`${labelText} cannot be empty.`); input.value = value; return; }
      this.change((x) => { set(v, x); }, said(v));
    }, 0));
    label.append(input);
    return label;
  }

  /**
   * @param {string} labelText @param {string} key @param {number} value
   * @param {{ min?: number, max?: number, step?: number | 'any' }} range
   * @param {(v: number, x: Json) => void} set @param {(v: number) => string} said
   */
  number(labelText, key, value, range, set, said) {
    const label = make('label', `${labelText} `);
    const input = /** @type {HTMLInputElement} */ (make('input'));
    input.type = 'number';
    if (range.min !== undefined) input.min = String(range.min);
    if (range.max !== undefined) input.max = String(range.max);
    input.step = String(range.step ?? 'any');
    input.value = value === undefined || value === null ? '' : String(value);
    input.dataset.focus = `f:${key}`;
    input.addEventListener('change', () => setTimeout(() => {
      const v = Number(input.value);
      if (input.value.trim() === '' || !Number.isFinite(v)) { this.editor.host.say(`${labelText} needs a number.`); input.value = String(value ?? ''); return; }
      this.change((x) => { set(v, x); }, said(v));
    }, 0));
    label.append(input);
    return label;
  }

  /**
   * @param {string} labelText @param {string} key @param {[string, string][]} options @param {string} value
   * @param {(v: string) => void} onChange @param {boolean} [now] Apply at once rather than after the focus moves
   */
  select(labelText, key, options, value, onChange, now = false) {
    const label = make('label', `${labelText} `);
    const sel = selectOf(options, value);
    sel.dataset.focus = `f:${key}`;
    sel.addEventListener('change', () => (now ? onChange(sel.value) : setTimeout(() => onChange(sel.value), 0)));
    label.append(sel);
    return label;
  }

  /** @param {string} labelText @param {string} key @param {boolean} value @param {(v: boolean) => void} onChange */
  check(labelText, key, value, onChange) {
    const label = make('label');
    const input = /** @type {HTMLInputElement} */ (make('input'));
    input.type = 'checkbox';
    input.checked = value;
    input.dataset.focus = `f:${key}`;
    input.addEventListener('change', () => onChange(input.checked));
    label.append(input, ` ${labelText}`);
    return label;
  }
}
