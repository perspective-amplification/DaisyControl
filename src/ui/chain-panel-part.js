// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import {
  cannotControl, controlFromParam, displayList, knobUse, putOnKnob, recalledPanel, setDisplayOrder, suggestControls,
} from '../model/chain-panel.js';
import { nodeKind } from '../model/chain-model.js';
import { knobLabel } from '../model/panel.js';
import { button, make } from './dom.js';
import { EdgeScroll } from './edge-scroll.js';

/** @typedef {import('./chain-editor.js').ChainEditor} ChainEditor */
/** @typedef {import('../model/panel.js').Panel} Panel */
/** @typedef {Record<string, any>} Json */

/** How far the pointer moves before a press becomes a drag, in pixels. */
const DRAG_THRESHOLD = 5;

/**
 * What is being dragged: a control (by ID) or an effect's parameter.
 * @typedef {{ control: number } | { node: string, param: number }} Dragged
 */

/**
 * "On the pedal" (phase 8c): the chain's controls on the pedal's knobs and
 * display, laid out as in the Effect section's picture. A control is put on
 * a knob, the display put in order, and an effect's parameter given a
 * control of its own, by dragging (mouse, pen or touch) or with the menus
 * and buttons, which do the same from the keyboard. Each change is one edit
 * that Undo reverses. Text from the pedal or a file is set with textContent.
 */
export class PanelPart {
  /** @param {ChainEditor} editor */
  constructor(editor) {
    this.editor = editor;
    /** @type {{ what: Dragged, pointerId: number, x: number, y: number, started: boolean, source: HTMLElement, ghost: HTMLElement | null } | null} */
    this.drag = null;
    /** Focus key to move the focus to after the next drawing. @type {string | null} */
    this.focusNext = null;

    this.root = make('div', undefined, 'chain-part chain-panel');
    this.root.append(make('h4', 'On the pedal'));
    this.source = make('p', '', 'hint');
    this.suggest = button('Suggest controls', () => this.suggestControls());
    this.suggest.dataset.focus = 'suggest';
    this.suggestHint = make('p', '', 'hint');
    this.suggestHint.id = 'suggest-hint';
    this.suggest.setAttribute('aria-describedby', this.suggestHint.id);
    const suggestRow = make('div', undefined, 'buttons');
    suggestRow.append(this.suggest);
    this.suggestBox = make('div');
    this.suggestBox.append(suggestRow, this.suggestHint);
    this.body = make('div');
    this.root.append(this.source, this.suggestBox, this.body);

    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', () => this.endDrag(null));
    this.edge = new EdgeScroll((x, y) => this.onPointerMove(/** @type {PointerEvent} */ (/** @type {unknown} */ ({ pointerId: this.drag?.pointerId, clientX: x, clientY: y, preventDefault() {} }))));
    window.addEventListener('keydown', (e) => { if (this.drag?.started && e.key === 'Escape') { e.preventDefault(); this.endDrag('Drag cancelled.'); } }, true);
  }

  get chain() { return /** @type {Json} */ (this.editor.chain); }

  /** The connected pedal's panel, or the last one seen on this device. @returns {{ panel: Panel, live: boolean } | null} */
  panel() {
    const live = this.editor.host.session.panel;
    if (live) return { panel: live, live: true };
    let stored = null;
    try { stored = recalledPanel(window.localStorage); } catch { /* storage refused */ }
    return stored ? { panel: stored, live: false } : null;
  }

  /** @param {Json} c */
  name(c) { return String(c.name ?? `Control ${c.id + 1}`); }

  render() {
    const found = this.panel();
    this.root.hidden = false;
    this.suggestBox.hidden = !found;
    if (!found) {
      this.source.textContent = 'Connect a pedal once to see its knobs and display here; the editor then remembers them on this device. Until then, put controls on knobs in each control’s form below.';
      this.body.replaceChildren();
      return;
    }
    const { panel, live } = found;
    this.source.textContent = live
      ? `This pedal: ${panel.knobs} knobs, and ${panel.rowLimit} display rows, ${panel.displayRows} shown at a time. Drag a control or an effect’s parameter (by its handle ⠿) onto a knob, or drag the display’s rows into order; the menus and buttons do the same. Esc cancels a drag.`
      : `No pedal is connected, so this shows the last pedal seen on this device: ${panel.knobs} knobs, and ${panel.rowLimit} display rows, ${panel.displayRows} shown at a time.`;
    const roles = panel.roleKnobs.filter((k) => k !== 255).length;
    this.suggest.disabled = !roles;
    this.suggestHint.textContent = roles
      ? `Puts each macro role’s control on the knob the pedal gives that role (${this.roleText(panel)}), and moves any other control off that knob. A control with no role takes one from what it maps to if no control has it. Undo reverses it.`
      : 'Not available: the pedal does not say which knob goes with each macro role (it needs protocol version 14).';
    const face = make('div', undefined, 'panel-editor');
    face.append(this.knobs(panel), this.display(panel));
    this.body.replaceChildren(face, this.params(panel));
    if (this.focusNext) {
      /** @type {HTMLElement | null} */ (this.root.querySelector(`[data-focus="${CSS.escape(this.focusNext)}"]`))?.focus();
      this.focusNext = null;
    }
  }

  /** "Mix K1, Depth K2, …" @param {Panel} panel */
  roleText(panel) {
    const names = ['Mix', 'Depth', 'Rate', 'Feedback', 'Subdivision'];
    return panel.roleKnobs.slice(0, names.length).map((k, i) => (k === 255 ? `${names[i]} no knob` : `${names[i]} ${knobLabel(k)}`)).join(', ');
  }

  suggestControls() {
    const found = this.panel();
    if (!found) return;
    const types = this.editor.host.catalogue.types;
    const trial = suggestControls(this.chain, found.panel, types);
    this.focusNext = 'suggest';
    if (!trial.changed) {
      this.editor.host.say(`Nothing to change. ${trial.lines.join(' ')}`);
      this.editor.render();
      return;
    }
    this.editor.edit((ch) => suggestControls(ch, found.panel, types).chain, `Suggested controls. ${trial.lines.join(' ')}`);
  }

  // ------------------------------------------------------------ knobs

  /** @param {Panel} panel */
  knobs(panel) {
    const chain = this.chain;
    const controls = /** @type {Json[]} */ (chain.controls ?? []);
    const use = knobUse(chain);
    const ul = make('ul', undefined, 'panel-knobs');
    ul.setAttribute('aria-label', 'Knobs');
    for (let k = 0; k < panel.knobs; k++) {
      const label = knobLabel(k);
      const ids = use.get(k) ?? [];
      const li = make('li', undefined, `panel-knob${ids.length ? '' : ' unused'}${ids.length > 1 ? ' shared' : ''}`);
      li.dataset.knob = String(k);
      const dial = make('span', label, 'dial');
      dial.setAttribute('aria-hidden', 'true');
      const on = make('ul', undefined, 'on-knob');
      on.setAttribute('aria-label', `On ${label}`);
      for (const id of ids) {
        const c = /** @type {Json} */ (controls.find((x) => x.id === id));
        const item = make('li');
        item.append(this.handle({ control: id }, `Drag ${this.name(c)}`), make('span', this.name(c)));
        const off = button('×', () => this.putOn(id, null), `Take ${this.name(c)} off ${label}`);
        off.dataset.focus = `off:${k}`;
        item.append(off);
        on.append(item);
      }
      if (!ids.length) on.append(make('li', 'Nothing', 'hint'));
      // The keyboard's way: choose a control to put on this knob.
      const select = /** @type {HTMLSelectElement} */ (make('select'));
      select.setAttribute('aria-label', `Put a control on ${label}`);
      select.dataset.focus = `knob:${k}`;
      const first = /** @type {HTMLOptionElement} */ (make('option', `Put on ${label}…`));
      first.value = '';
      select.append(first);
      for (const c of controls) {
        if (c.knob?.index === k) continue;
        const where = Number.isInteger(c.knob?.index) ? `now on ${knobLabel(c.knob.index)}` : 'on no knob';
        const o = /** @type {HTMLOptionElement} */ (make('option', `${this.name(c)} (${where})`));
        o.value = String(c.id);
        select.append(o);
      }
      select.disabled = select.options.length === 1;
      select.addEventListener('change', () => {
        if (!select.value) return;
        this.focusNext = `knob:${k}`;
        this.putOn(Number(select.value), k);
      });
      li.append(dial, on, select);
      if (ids.length > 1) li.append(make('span', 'Shared: each takes over when the knob reaches its value', 'shared-note'));
      ul.append(li);
    }
    return ul;
  }

  /** @param {number} id @param {number | null} knob */
  putOn(id, knob) {
    const c = /** @type {Json} */ ((this.chain.controls ?? []).find((/** @type {Json} */ x) => x.id === id));
    const sharing = knob === null ? [] : (knobUse(this.chain).get(knob) ?? []).filter((x) => x !== id);
    const said = knob === null
      ? `Took ${this.name(c)} off ${knobLabel(c.knob.index)}.`
      : `Put ${this.name(c)} on ${knobLabel(knob)}${sharing.length ? ', sharing it: the checks warn' : ''}.`;
    this.editor.edit((ch) => putOnKnob(ch, id, knob), said);
  }

  // ------------------------------------------------------------ display

  /** @param {Panel} panel */
  display(panel) {
    const chain = this.chain;
    const byId = new Map((/** @type {Json[]} */ (chain.controls ?? [])).map((c) => [c.id, c]));
    const { shown, hidden } = displayList(chain, panel.rowLimit);
    const order = shown.map((s) => s.id);
    const box = make('div', undefined, 'panel-display');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'The pedal’s display');
    box.append(make('p', this.chain.name ?? '', 'display-title'));
    const rows = make('ol', undefined, 'display-rows');
    rows.setAttribute('aria-label', 'Rows, top first');
    rows.dataset.drop = 'rows';
    shown.forEach(({ id, row }, i) => {
      const c = byId.get(id);
      // Rows past the first screen are reached by scrolling (version 17): a
      // line before the first of them
      const first = row >= panel.displayRows && (i === 0 || shown[i - 1].row < panel.displayRows);
      const li = make('li', undefined, first ? 'scrolled' : undefined);
      li.dataset.at = String(i);
      const gap = row !== i ? ` (row ${row + 1})` : '';
      li.append(this.handle({ control: id }, `Drag ${this.name(c)}`), make('span', `${this.name(c)}${gap}`, 'row-name'));
      const tools = make('span', undefined, 'row-tools');
      const up = button('↑', () => this.order(move(order, i, i - 1), `Moved ${this.name(c)} up.`, `up:${id}`), `Move ${this.name(c)} up`);
      up.dataset.focus = `up:${id}`;
      up.disabled = i === 0;
      const down = button('↓', () => this.order(move(order, i, i + 1), `Moved ${this.name(c)} down.`, `down:${id}`), `Move ${this.name(c)} down`);
      down.dataset.focus = `down:${id}`;
      down.disabled = i === shown.length - 1;
      const hide = button('Hide', () => this.order(order.filter((x) => x !== id), `Took ${this.name(c)} off the display.`, 'show-first'), `Take ${this.name(c)} off the display`);
      tools.append(up, down, hide);
      li.append(tools);
      rows.append(li);
    });
    for (let i = shown.length; i < panel.displayRows; i++) {
      const li = make('li', '', 'empty');
      li.dataset.at = String(i);
      li.setAttribute('aria-label', `Row ${i + 1}, empty`);
      rows.append(li);
    }
    box.append(rows, make('p', 'Status line', 'display-status'));
    if (shown.some((s) => s.row >= panel.displayRows)) {
      box.append(make('p', `The pedal shows ${panel.displayRows} rows at a time: those after the dashed line are reached by scrolling with E1.`, 'hint'));
    }

    const off = make('div', undefined, 'panel-hidden');
    off.dataset.drop = 'hidden';
    off.append(make('h5', 'Not on the display'));
    const list = make('ul');
    for (const id of hidden) {
      const c = byId.get(id);
      const li = make('li');
      li.append(this.handle({ control: id }, `Drag ${this.name(c)}`), make('span', this.name(c)));
      const show = button('Show', () => {
        if (order.length >= panel.rowLimit) { this.editor.host.say(`Not shown: all ${panel.rowLimit} rows are in use. Hide one first.`); return; }
        this.order([...order, id], `Put ${this.name(c)} on row ${order.length + 1}.`, `up:${id}`);
      }, `Show ${this.name(c)} on the display`);
      show.dataset.focus = hidden.indexOf(id) === 0 ? 'show-first' : `show:${id}`;
      li.append(show);
      list.append(li);
    }
    if (!hidden.length) list.append(make('li', 'Every control is on the display.', 'hint'));
    off.append(list);
    const wrap = make('div', undefined, 'panel-display-wrap');
    wrap.append(box, off);
    return wrap;
  }

  /** @param {number[]} ids @param {string} said @param {string} focus */
  order(ids, said, focus) {
    this.focusNext = focus;
    this.editor.edit((ch) => setDisplayOrder(ch, ids), said);
  }

  // ------------------------------------------------------------ parameters

  /** The selected effect's parameters, each to be given a control. @param {Panel} panel */
  params(panel) {
    const box = make('div', undefined, 'panel-params');
    const sel = this.editor.selection();
    if (nodeKind(sel.node) !== 'effect') {
      box.append(make('p', 'Select an effect in the tree to give one of its parameters a control on a knob.', 'hint'));
      return box;
    }
    const name = /** @type {string} */ (sel.name);
    const type = this.editor.host.catalogue.types.get(sel.node.effect);
    box.append(make('h5', `Parameters of ${name}`));
    if (!type) {
      box.append(make('p', 'This effect type has not been described by the pedal yet, so its parameters are not known.', 'hint'));
      return box;
    }
    box.append(make('p', 'Drag a parameter onto a knob, or choose a knob, to make a control for it: a copy of the parameter (name, range, default, step), mapped to it as it is, on the next display row.', 'hint'));
    const ul = make('ul');
    const use = knobUse(this.chain);
    for (const p of type.params.values()) {
      const why = cannotControl(this.chain, name, p);
      const li = make('li', undefined, why ? 'taken' : '');
      if (!why) li.append(this.handle({ node: name, param: p.id }, `Drag ${p.name}`));
      li.append(make('span', p.name, 'param-name'));
      if (why) {
        li.append(make('span', ` (${why})`, 'hint'));
      } else {
        const select = /** @type {HTMLSelectElement} */ (make('select'));
        select.setAttribute('aria-label', `Make a control for ${p.name} on a knob`);
        select.dataset.focus = `param:${p.id}`;
        const first = /** @type {HTMLOptionElement} */ (make('option', 'Put on a knob…'));
        first.value = '';
        select.append(first);
        for (let k = 0; k < panel.knobs; k++) {
          const o = /** @type {HTMLOptionElement} */ (make('option', `${knobLabel(k)}${use.has(k) ? ' (shared)' : ''}`));
          o.value = String(k);
          select.append(o);
        }
        select.addEventListener('change', () => {
          if (select.value) this.fromParam(name, p.id, Number(select.value));
        });
        li.append(select);
      }
      ul.append(li);
    }
    box.append(ul);
    return box;
  }

  /** @param {string} node @param {number} id @param {number} knob */
  fromParam(node, id, knob) {
    const sel = this.editor.selection();
    const type = this.editor.host.catalogue.types.get(sel.node.effect);
    const p = type?.params.get(id);
    if (!p) return;
    this.focusNext = `knob:${knob}`;
    this.editor.edit((ch) => controlFromParam(ch, node, p, knob).chain,
      `Made control “${p.name}” on ${knobLabel(knob)}, mapped to ${node}’s ${p.name}.`);
  }

  // ------------------------------------------------------------ dragging

  /** A drag handle. @param {Dragged} what @param {string} title */
  handle(what, title) {
    const h = make('span', '⠿', 'drag-handle');
    h.setAttribute('aria-hidden', 'true');
    h.title = title;
    h.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.drag = { what, pointerId: e.pointerId, x: e.clientX, y: e.clientY, started: false, source: h, ghost: null };
    });
    return h;
  }

  /** Where the pointer is: a knob, a place in the rows, or "not on the display". @param {number} x @param {number} y */
  target(x, y) {
    const el = /** @type {HTMLElement | null} */ (document.elementFromPoint(x, y));
    if (!el || !this.root.contains(el)) return null;
    const knob = /** @type {HTMLElement | null} */ (el.closest('[data-knob]'));
    if (knob) return { el: knob, knob: Number(knob.dataset.knob) };
    if (!('control' in /** @type {Dragged} */ (this.drag?.what))) return null;
    const row = /** @type {HTMLElement | null} */ (el.closest('.display-rows > li'));
    if (row) return { el: row, at: Number(row.dataset.at) };
    const hidden = /** @type {HTMLElement | null} */ (el.closest('[data-drop="hidden"]'));
    if (hidden) return { el: hidden, hidden: true };
    return null;
  }

  /** @param {PointerEvent} e */
  onPointerMove(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.started) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
      d.started = true;
      // Capture keeps the drag if the pointer leaves the window; a browser
      // may refuse it (a pointer it no longer tracks), and the drag goes on.
      try { d.source.setPointerCapture?.(e.pointerId); } catch { /* not captured */ }
      this.root.classList.add('dragging');
      const label = d.source.parentElement?.querySelector('span:not(.drag-handle)')?.textContent ?? '';
      d.ghost = make('div', label, 'drag-ghost');
      document.body.append(d.ghost);
    }
    e.preventDefault();
    this.edge.move(e.clientX, e.clientY);
    if (d.ghost) {
      d.ghost.style.left = `${e.clientX + 12}px`;
      d.ghost.style.top = `${e.clientY + 8}px`;
    }
    for (const x of this.root.querySelectorAll('.drop-target')) x.classList.remove('drop-target');
    this.target(e.clientX, e.clientY)?.el.classList.add('drop-target');
  }

  /** @param {PointerEvent} e */
  onPointerUp(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.started) { this.drag = null; return; }
    const t = this.target(e.clientX, e.clientY);
    const what = d.what;
    this.endDrag(t ? null : 'Not moved: drop it on a knob, a display row or “Not on the display”.');
    if (!t) return;
    if ('param' in what) {
      if ('knob' in t && t.knob !== undefined) this.fromParam(what.node, what.param, t.knob);
      return;
    }
    const id = what.control;
    if ('knob' in t && t.knob !== undefined) {
      const c = (this.chain.controls ?? []).find((/** @type {Json} */ x) => x.id === id);
      if (c?.knob?.index === t.knob) { this.editor.host.say('Not moved: it is already on that knob.'); return; }
      this.putOn(id, t.knob);
      return;
    }
    const found = this.panel();
    if (!found) return;
    const order = displayList(this.chain, found.panel.rowLimit).shown.map((s) => s.id);
    const c = (this.chain.controls ?? []).find((/** @type {Json} */ x) => x.id === id);
    if ('hidden' in t) {
      if (!order.includes(id)) { this.editor.host.say('Not moved: it is already off the display.'); return; }
      this.order(order.filter((x) => x !== id), `Took ${this.name(c)} off the display.`, 'show-first');
      return;
    }
    const without = order.filter((x) => x !== id);
    const at = Math.min(/** @type {number} */ (t.at), without.length);
    if (!order.includes(id) && order.length >= found.panel.rowLimit) {
      this.editor.host.say(`Not shown: all ${found.panel.rowLimit} rows are in use. Hide one first.`);
      return;
    }
    without.splice(at, 0, id);
    this.order(without, `Put ${this.name(c)} on row ${at + 1}.`, `up:${id}`);
  }

  /** @param {string | null} said */
  endDrag(said) {
    if (!this.drag) return;
    this.drag.ghost?.remove();
    this.drag = null;
    this.edge.stop();
    this.root.classList.remove('dragging');
    for (const x of this.root.querySelectorAll('.drop-target')) x.classList.remove('drop-target');
    if (said) this.editor.host.say(said);
  }
}

/** A copy of a list with one item moved. @param {number[]} list @param {number} from @param {number} to */
function move(list, from, to) {
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}
