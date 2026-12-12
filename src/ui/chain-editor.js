// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import {
  BlockSetting, BlockSettingRange, blockSettings, chainProblems, childrenOf, dropPlace, effectNode, insertNode,
  moveNode, nodeAt, nodeKind, removeNode, renameNode, setBlockKind, setBlockSetting, sharedKnobWarnings, unwrapNode, walk, wrapNode,
} from '../model/chain-model.js';
import { editChain, entryKey, entryName, renameEntry } from '../model/config-draft.js';
import { isValidKey } from '../link/records.js';
import { MAX_KEY_LENGTH, MAX_NAME_LENGTH } from '../link/protocol.js';
import { askConfirm } from './dialog.js';
import { button, make } from './dom.js';
import { EdgeScroll } from './edge-scroll.js';
import { ControlsPart } from './chain-controls.js';
import { PanelPart } from './chain-panel-part.js';
import { DescriptionPart, ValuesPart } from './chain-values.js';

/** @typedef {import('../model/config-draft.js').Draft} Draft */
/** @typedef {import('../model/chain-model.js').NodePath} NodePath */
/** @typedef {import('../model/chain-model.js').TreeRow} TreeRow */
/** @typedef {import('./config-editor.js').ConfigEditor} ConfigEditor */

/** @param {NodePath} a @param {NodePath} b */
const samePath = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** How far the pointer moves before a press becomes a drag, in pixels. */
const DRAG_THRESHOLD = 5;

/**
 * The chain structure editor (phase 7d), shown in the configuration editor's
 * section in place of the configuration's list. It edits one chain of the
 * draft: its tree of series and parallel blocks and effects, a parallel
 * block's settings, its name, key, schema version and LED nodes. Every edit
 * goes through the draft's history, so undo and redo cover it, and sounds'
 * values follow their nodes (editChain). Text from the pedal or a file is set
 * with textContent.
 *
 * The tree follows the ARIA tree pattern: one node is selected and holds the
 * focus; Up and Down, Home and End move the selection; Alt+Up and Alt+Down
 * move the node; Delete deletes it. A toolbar acts on the selected node.
 * Nodes can also be dragged by their handles with a mouse, pen or touch
 * (pointer events), and effect types dragged in from the palette.
 */
export class ChainEditor {
  /**
   * @param {HTMLElement} container
   * @param {ConfigEditor} host
   */
  constructor(container, host) {
    this.container = container;
    this.host = host;
    /** Index of the chain in the draft's entries, or -1 when closed. */
    this.index = -1;
    /** Name of the selected node ("root" for the root). */
    this.selected = 'root';
    /** Whether the tree should take the focus after it is drawn. */
    this.focusTree = false;
    /** @type {{ from: NodePath | null, key: string | null, place: ReturnType<typeof dropPlace>, pointerId: number, x: number, y: number, started: boolean, source: HTMLElement } | null} */
    this.drag = null;
    this.build();
  }

  get isOpen() { return this.index >= 0; }

  /** The chain being edited, or null if it is no longer in the draft as JSON. */
  get chain() {
    const e = this.host.draft.entries[this.index];
    return e && e.kind === 'chain' ? e.json : null;
  }

  build() {
    const c = this.container;
    this.heading = make('h3', '', undefined);
    this.heading.tabIndex = -1;
    this.back = button('Back to the configuration', () => this.close());
    const top = make('div', undefined, 'buttons');
    top.append(this.back);
    const help = make('details', undefined, 'help');
    const helpList = make('ul');
    for (const line of [
      'In the tree, Up and Down, Home and End select a node; Alt+Up and Alt+Down move it; Delete deletes it; F2 renames it. The buttons above the tree do the same, and more.',
      'Drag a node by its handle (⠿), with a mouse, pen or touch, to move it, or an effect type from the list to add it. Esc cancels a drag.',
      'In On the pedal, drag a control onto a knob or into the display’s rows, or a selected effect’s parameter onto a knob to make a control for it. Each knob’s menu, and the rows’ buttons, do the same from the keyboard.',
      'A change in a form is applied when you leave the field. A control with a problem is held in its form, with the problem shown, until it is put right.',
      'Sounds keep their values as nodes move; values on a node or control you delete are dropped, and the status line and the upload confirmation say how many.',
      'Raise the schema version only when saved sounds should no longer apply: sounds with values on this chain then show as Invalid on the pedal.',
    ]) helpList.append(make('li', line));
    help.append(make('summary', 'How the chain editor works'), helpList);

    this.fields = make('div', undefined, 'entry-fields');
    this.nameInput = this.field('Chain name', MAX_NAME_LENGTH, () => this.changeEntry('name'));
    this.keyInput = this.field('Key', MAX_KEY_LENGTH, () => this.changeEntry('key'));
    this.schemaInput = this.field('Schema version', 5, () => this.changeSchema());
    this.schemaInput.type = 'number';
    this.schemaInput.min = '1';
    this.schemaInput.max = '65535';
    this.envelope = this.select('LED shows the envelope of', () => this.changeLed('envelope', this.envelope.value));
    this.pulse = this.select('LED shows the tempo pulse of', () => this.changeLed('pulse', this.pulse.value));
    const schemaHint = make('p', 'Raise the schema version when a change means saved sounds no longer fit. Sounds on this chain with values then show as Invalid on the pedal (they are kept). Structure edits here move sounds’ values to their nodes’ new numbers instead.', 'hint');

    const treeHead = make('h4', 'Blocks and effects');
    this.toolbar = make('div', undefined, 'buttons chain-toolbar');
    this.toolbar.setAttribute('role', 'toolbar');
    this.toolbar.setAttribute('aria-label', 'Selected node');
    this.tools = {
      up: button('Move up', () => this.moveBy(-1)),
      down: button('Move down', () => this.moveBy(1)),
      out: button('Move out of its block', () => this.moveOut()),
      into: button('Move into the block above', () => this.moveInto()),
      wrapSeries: button('Wrap in series', () => this.wrap('series')),
      wrapParallel: button('Wrap in parallel', () => this.wrap('parallel')),
      unwrap: button('Unwrap', () => this.unwrap()),
      toggle: button('Change to parallel', () => this.toggleKind()),
      rename: button('Rename…', () => void this.rename()),
      remove: button('Delete', () => this.remove()),
    };
    this.toolbar.append(...Object.values(this.tools));
    this.selectedText = make('p', '', 'hint');
    this.treeBox = make('div', undefined, 'chain-tree');
    this.tree = make('ul');
    this.tree.setAttribute('role', 'tree');
    this.tree.addEventListener('keydown', (e) => this.onTreeKey(e));
    this.marker = make('div', undefined, 'drop-marker');
    this.marker.hidden = true;
    this.treeBox.append(this.tree, this.marker);
    const dragHint = make('p', 'Drag a node by its handle (⠿), or an effect type from the list below, to move or add it. Esc cancels a drag.', 'hint');

    const paletteHead = make('h4', 'Add an effect');
    this.palette = make('div', undefined, 'palette');
    const paletteHint = make('p', 'Adds it after the selected node, or at the end of the selected block.', 'hint');

    this.settingsHead = make('h4', 'Parallel block settings');
    this.settingsBox = make('div');
    this.settingsHint = make('p', 'Ranges as DaisyFX’s chain design gives them (docs/design/chains.md); the protocol gives only their IDs.', 'hint');

    const checksHead = make('h4', 'Checks for this chain');
    this.checks = make('ul');
    this.panel = new PanelPart(this);
    this.controls = new ControlsPart(this);
    this.values = new ValuesPart(this);
    this.description = new DescriptionPart(this);
    c.append(this.heading, top, help, this.fields, schemaHint, treeHead, this.selectedText, this.toolbar, this.treeBox, dragHint,
      paletteHead, paletteHint, this.palette, this.settingsHead, this.settingsHint, this.settingsBox, this.panel.root, this.controls.root, this.values.root, this.description.root, checksHead, this.checks);

    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', () => this.endDrag(null));
    this.edge = new EdgeScroll((x, y) => this.onPointerMove(/** @type {PointerEvent} */ (/** @type {unknown} */ ({ pointerId: this.drag?.pointerId, clientX: x, clientY: y, preventDefault() {} }))));
    window.addEventListener('keydown', (e) => { if (this.drag?.started && e.key === 'Escape') { e.preventDefault(); this.endDrag('Drag cancelled.'); } }, true);
  }

  /** @param {string} labelText @param {number} max @param {() => void} onChange */
  field(labelText, max, onChange) {
    const label = make('label', `${labelText} `);
    const input = /** @type {HTMLInputElement} */ (make('input'));
    input.type = 'text';
    input.maxLength = max;
    input.spellcheck = false;
    input.addEventListener('change', onChange);
    label.append(input);
    this.fields.append(label);
    return input;
  }

  /** @param {string} labelText @param {() => void} onChange */
  select(labelText, onChange) {
    const label = make('label', `${labelText} `);
    const sel = /** @type {HTMLSelectElement} */ (make('select'));
    sel.addEventListener('change', onChange);
    label.append(sel);
    this.fields.append(label);
    return sel;
  }

  /** @param {number} index */
  open(index) {
    this.index = index;
    this.selected = 'root';
    Object.assign(this.controls, { openId: null, pending: null, problems: [] });
    this.container.hidden = false;
    this.render();
    this.heading.focus();
  }

  close() {
    const index = this.index;
    this.index = -1;
    this.container.hidden = true;
    this.host.showConfiguration(index);
  }

  /**
   * Applies an edit to this chain through the draft's history.
   * @param {(chain: Record<string, any>) => Record<string, any>} edit
   * @param {string} said What it did
   * @param {{ renumber?: boolean, select?: string, dropped?: () => string[], controlIds?: Map<number, number> }} [opts]
   * @returns {boolean} Whether it was done
   */
  edit(edit, said, opts = {}) {
    let result;
    try {
      result = editChain(this.host.draft, this.index, edit, { renumber: opts.renumber, controlIds: opts.controlIds });
    } catch (err) {
      this.host.say(`Not done: ${/** @type {Error} */ (err).message}.`);
      return false;
    }
    if (opts.select) this.selected = opts.select;
    const dropped = opts.dropped?.() ?? [];
    const parts = [said];
    if (dropped.length) parts.push(`It also took away ${dropped.join('; ')}.`);
    if (result.droppedValues) parts.push(`${result.droppedValues} sound value${result.droppedValues === 1 ? '' : 's'} on nodes or controls that went ${result.droppedValues === 1 ? 'was' : 'were'} dropped.`);
    const active = /** @type {HTMLElement | null} */ (document.activeElement);
    this.focusTree ||= !!active && this.tree.contains(active);
    this.host.apply(result.draft, parts.join(' '));
    // A toolbar button the edit disabled hands the focus to the tree.
    if (active && this.toolbar.contains(active) && /** @type {HTMLButtonElement} */ (active).disabled) {
      /** @type {HTMLElement | null} */ (this.tree.querySelector('[aria-selected="true"]'))?.focus();
    }
    return true;
  }

  /** The selected node's place, falling back to the root. */
  selection() {
    const chain = /** @type {Record<string, any>} */ (this.chain);
    const entries = walk(chain);
    const found = entries.find((e) => e.name === this.selected) ?? entries[0];
    this.selected = found.name ?? 'root';
    return found;
  }

  /** @param {Record<string, any>} node */
  label(node) {
    const kind = nodeKind(node);
    if (kind !== 'effect') return kind === 'series' ? 'Series block' : 'Parallel block';
    return this.host.catalogue.types.get(node.effect)?.name ?? node.effect;
  }

  // ------------------------------------------------------------ edits

  /** @param {number} by -1 up, 1 down */
  moveBy(by) {
    const { path, name } = this.selection();
    if (!path.length) return;
    const parent = path.slice(0, -1);
    const i = path[path.length - 1];
    const count = /** @type {any[]} */ (childrenOf(nodeAt(/** @type {any} */ (this.chain), parent))).length;
    if (i + by < 0 || i + by >= count) return;
    /** @type {string[]} */
    let dropped = [];
    this.edit((c) => { const r = moveNode(c, path, parent, by < 0 ? i - 1 : i + 2); dropped = r.dropped; return r.chain; },
      `Moved ${name} ${by < 0 ? 'up' : 'down'}, to place ${i + by + 1} of ${count} in its block.`, { select: name, dropped: () => dropped });
  }

  moveOut() {
    const { path, name } = this.selection();
    if (path.length < 2) return;
    const parentPath = path.slice(0, -1);
    /** @type {string[]} */
    let dropped = [];
    this.edit((c) => { const r = moveNode(c, path, parentPath.slice(0, -1), parentPath[parentPath.length - 1] + 1); dropped = r.dropped; return r.chain; },
      `Moved ${name} out of its block, to just after it.`, { select: name, dropped: () => dropped });
  }

  moveInto() {
    const { path, name } = this.selection();
    const prev = this.previousBlock(path);
    if (!prev) return;
    const chain = /** @type {Record<string, any>} */ (this.chain);
    const target = nodeAt(chain, prev);
    /** @type {string[]} */
    let dropped = [];
    this.edit((c) => { const r = moveNode(c, path, prev, /** @type {any[]} */ (childrenOf(target)).length); dropped = r.dropped; return r.chain; },
      `Moved ${name} into ${target.as}, at its end.`, { select: name, dropped: () => dropped });
  }

  /** The sibling block just above a node, if there is one. @param {NodePath} path */
  previousBlock(path) {
    if (!path.length || path[path.length - 1] === 0) return null;
    const prev = [...path.slice(0, -1), path[path.length - 1] - 1];
    return nodeKind(nodeAt(/** @type {any} */ (this.chain), prev)) === 'effect' ? null : prev;
  }

  /** @param {'series' | 'parallel'} kind */
  wrap(kind) {
    const { path, name } = this.selection();
    this.edit((c) => wrapNode(c, path, kind), `Put ${name} in a new ${kind} block.`, { select: name });
  }

  unwrap() {
    const { path, name, node } = this.selection();
    const first = childrenOf(node)?.[0]?.as;
    /** @type {string[]} */
    let dropped = [];
    this.edit((c) => { const r = unwrapNode(c, path); dropped = r.dropped; return r.chain; },
      path.length ? `Took away the block ${name}; its nodes are in its place.` : 'The block inside the root is now the root.',
      { select: path.length ? first : 'root', dropped: () => dropped });
  }

  toggleKind() {
    const { path, name, node } = this.selection();
    const kind = nodeKind(node) === 'series' ? 'parallel' : 'series';
    /** @type {string[]} */
    let dropped = [];
    this.edit((c) => { const r = setBlockKind(c, path, kind); dropped = r.dropped; return r.chain; },
      `${name} is now a ${kind} block.`, { renumber: false, select: name, dropped: () => dropped });
  }

  async rename() {
    const { path, name } = this.selection();
    if (!path.length) return;
    const used = new Set(walk(/** @type {any} */ (this.chain)).map((e) => e.name));
    const answer = await askConfirm({
      title: `Rename ${name}`,
      lines: ['Fixed values, starting values, mappings and the LED refer to nodes by name; they follow the new name. The name is not shown on the pedal.'],
      confirmLabel: 'Rename',
      input: {
        label: 'Name',
        value: name ?? '',
        problem: (v) => (!v ? 'A name cannot be empty.' : v !== name && (v === 'root' || used.has(v)) ? 'That name is already used.' : null),
      },
    });
    if (!answer || answer.value === name) { this.focusTree = true; this.render(); return; }
    this.edit((c) => renameNode(c, path, answer.value), `Renamed ${name} to ${answer.value}.`, { renumber: false, select: answer.value });
    this.focusTree = true;
    this.render();
  }

  remove() {
    const { path, name } = this.selection();
    if (!path.length) return;
    const chain = /** @type {Record<string, any>} */ (this.chain);
    const siblings = /** @type {any[]} */ (childrenOf(nodeAt(chain, path.slice(0, -1))));
    const i = path[path.length - 1];
    const next = siblings[i + 1]?.as ?? siblings[i - 1]?.as ?? (path.length > 1 ? nodeAt(chain, path.slice(0, -1)).as : 'root');
    /** @type {string[]} */
    let dropped = [];
    this.edit((c) => { const r = removeNode(c, path); dropped = r.dropped; return r.chain; },
      `Deleted ${name}.`, { select: next, dropped: () => dropped });
  }

  /**
   * Adds an effect of a type at a place, or next to the selection.
   * @param {string} key @param {{ parent: NodePath, index: number } | null} [place]
   */
  addType(key, place) {
    const { path, node } = this.selection();
    const at = place ?? (nodeKind(node) !== 'effect'
      ? { parent: path, index: /** @type {any[]} */ (childrenOf(node)).length }
      : { parent: path.slice(0, -1), index: path[path.length - 1] + 1 });
    /** @type {string | undefined} */
    let added;
    this.edit((c) => {
      const out = insertNode(c, at.parent, at.index, effectNode(key));
      added = /** @type {any[]} */ (childrenOf(nodeAt(out, at.parent)))[at.index].as;
      return out;
    }, `Added ${this.host.catalogue.types.get(key)?.name ?? key}.`, {});
    if (added) { this.selected = added; this.render(); }
  }

  /** @param {'name' | 'key'} field */
  changeEntry(field) {
    const input = field === 'name' ? this.nameInput : this.keyInput;
    const e = this.host.draft.entries[this.index];
    const was = field === 'name' ? entryName(e) : entryKey(e);
    const value = input.value;
    if (value === was) return;
    const bad = field === 'key'
      ? (!isValidKey(value) ? `A key is 1 to ${MAX_KEY_LENGTH} characters a-z, 0-9 or _.` : null)
      : (!/^[\x20-\x7e]{1,23}$/.test(value) ? `A name is 1 to ${MAX_NAME_LENGTH} printable ASCII characters.` : null);
    if (bad) { this.host.say(`${bad} “${was}” is unchanged.`); input.value = was; return; }
    try {
      this.host.apply(renameEntry(this.host.draft, this.index, { [field]: value }), field === 'key' ? `Key changed to ${value}.` : `Renamed “${value}”.`);
    } catch (err) {
      this.host.say(`${/** @type {Error} */ (err).message}; “${was}” is unchanged.`);
      input.value = was;
    }
  }

  changeSchema() {
    const chain = /** @type {Record<string, any>} */ (this.chain);
    const was = chain.schema ?? 1;
    const v = Number(this.schemaInput.value);
    if (!Number.isInteger(v) || v < 1 || v > 65535) {
      this.host.say(`A schema version is a whole number from 1 to 65535; it stays ${was}.`);
      this.schemaInput.value = String(was);
      return;
    }
    if (v === was) return;
    const withValues = this.host.draft.sounds.filter((s) => s.chain === chain.key && s.values.length && s.schemaVersion !== v).length;
    this.edit((c) => { const out = { ...c, schema: v }; if (v === 1) delete out.schema; return out; },
      `Schema version ${v}.${withValues ? ` ${withValues} sound${withValues === 1 ? '' : 's'} with values on it will show as Invalid on the pedal.` : ''}`,
      { renumber: false });
  }

  /** @param {'envelope' | 'pulse'} field @param {string} value */
  changeLed(field, value) {
    this.edit((c) => { const out = { ...c }; if (value) out[field] = value; else delete out[field]; return out; },
      value ? `The LED shows the ${field === 'envelope' ? 'envelope' : 'tempo pulse'} of ${value}.` : `The LED's ${field} node is the default.`,
      { renumber: false });
  }

  /** @param {number} id @param {number} value @param {string} what */
  changeSetting(id, value, what) {
    const { path, name } = this.selection();
    try {
      setBlockSetting(/** @type {any} */ (this.chain), path, id, value);
    } catch (err) {
      this.host.say(`${what} not changed: ${/** @type {Error} */ (err).message}.`);
      this.render();
      return;
    }
    const shown = id >= BlockSetting.WET_ONLY ? (value ? 'on' : 'off') : String(value);
    this.edit((c) => setBlockSetting(c, path, id, value), `${what} of ${name}: ${shown}.`, { renumber: false, select: name });
  }

  // ------------------------------------------------------------ keyboard

  /** @param {KeyboardEvent} e */
  onTreeKey(e) {
    const rows = [...this.tree.querySelectorAll('[role="treeitem"]')];
    const i = rows.findIndex((r) => r.getAttribute('aria-selected') === 'true');
    const go = (/** @type {number} */ k) => {
      const row = /** @type {HTMLElement} */ (rows[Math.max(0, Math.min(rows.length - 1, k))]);
      this.selected = row.dataset.name ?? 'root';
      this.focusTree = true;
      this.render();
    };
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); this.focusTree = true; this.moveBy(e.key === 'ArrowUp' ? -1 : 1); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); } else if (e.key === 'ArrowUp') { e.preventDefault(); go(i - 1); } else if (e.key === 'Home') { e.preventDefault(); go(0); } else if (e.key === 'End') { e.preventDefault(); go(rows.length - 1); } else if (e.key === 'Delete') { e.preventDefault(); this.focusTree = true; this.remove(); } else if (e.key === 'F2') { e.preventDefault(); void this.rename(); }
  }

  // ------------------------------------------------------------ drag and drop

  /** @param {PointerEvent} e @param {NodePath | null} from @param {string | null} key @param {HTMLElement} source */
  pointerDown(e, from, key, source) {
    if (e.button !== 0) return;
    this.drag = { from, key, place: null, pointerId: e.pointerId, x: e.clientX, y: e.clientY, started: false, source };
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
      this.treeBox.classList.add('dragging');
    }
    e.preventDefault();
    this.edge.move(e.clientX, e.clientY);
    const rows = this.layout();
    d.place = dropPlace(rows, e.clientY, d.from);
    this.showMarker(rows, d.place);
  }

  /** @param {PointerEvent} e */
  onPointerUp(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.started) { this.drag = null; return; }
    const box = this.treeBox.getBoundingClientRect();
    const inside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top - 20 && e.clientY <= box.bottom + 20;
    // Where it is released decides, whether or not a move arrived there first.
    const place = inside ? dropPlace(this.layout(), e.clientY, d.from) : null;
    this.endDrag(place ? null : inside ? 'Not moved: it is already there, or that place is inside it.' : 'Not moved: drop it on the tree.');
    if (!place) return;
    if (d.key) { this.addType(d.key, place); return; }
    const from = /** @type {NodePath} */ (d.from);
    const chain = /** @type {any} */ (this.chain);
    const name = nodeAt(chain, from).as;
    const target = place.parent.length ? nodeAt(chain, place.parent).as : 'the root';
    /** @type {string[]} */
    let dropped = [];
    this.focusTree = true;
    this.edit((c) => { const r = moveNode(c, from, place.parent, place.index); dropped = r.dropped; return r.chain; },
      `Moved ${name} into ${target}.`, { select: name, dropped: () => dropped });
  }

  /** @param {string | null} said */
  endDrag(said) {
    if (!this.drag) return;
    this.drag = null;
    this.edge.stop();
    this.marker.hidden = true;
    this.treeBox.classList.remove('dragging');
    for (const r of this.tree.querySelectorAll('.drop-into')) r.classList.remove('drop-into');
    if (said) this.host.say(said);
  }

  /** The tree's rows as laid out now. @returns {TreeRow[]} */
  layout() {
    const chain = /** @type {Record<string, any>} */ (this.chain);
    const byName = new Map(walk(chain).map((x) => [x.name, x]));
    return [...this.tree.querySelectorAll('[role="treeitem"]')].map((li) => {
      const row = /** @type {HTMLElement} */ (li.firstElementChild);
      const rect = row.getBoundingClientRect();
      const entry = /** @type {any} */ (byName.get(/** @type {HTMLElement} */ (li).dataset.name));
      return { path: entry.path, kind: nodeKind(entry.node), childCount: childrenOf(entry.node)?.length ?? 0, top: rect.top, bottom: rect.bottom };
    });
  }

  /** @param {TreeRow[]} rows @param {ReturnType<typeof dropPlace>} place */
  showMarker(rows, place) {
    for (const r of this.tree.querySelectorAll('.drop-into')) r.classList.remove('drop-into');
    if (!place) { this.marker.hidden = true; return; }
    const items = this.tree.querySelectorAll('[role="treeitem"]');
    const row = /** @type {HTMLElement} */ (items[place.row]?.firstElementChild);
    if (place.where === 'into') {
      row?.classList.add('drop-into');
      this.marker.hidden = true;
      return;
    }
    const box = this.treeBox.getBoundingClientRect();
    const r = rows[place.row];
    const rect = row.getBoundingClientRect();
    this.marker.style.top = `${(place.where === 'before' ? r.top : r.bottom) - box.top - 1}px`;
    this.marker.style.left = `${rect.left - box.left}px`;
    this.marker.style.width = `${rect.width}px`;
    this.marker.hidden = false;
  }

  // ------------------------------------------------------------ drawing

  render() {
    if (!this.isOpen) return;
    const chain = this.chain;
    if (!chain) { this.close(); return; }
    const e = this.host.draft.entries[this.index];
    const types = this.host.catalogue.types;
    this.heading.textContent = `Chain: ${entryName(e)} (${entryKey(e)})`;
    for (const [input, v] of /** @type {const} */ ([[this.nameInput, entryName(e)], [this.keyInput, entryKey(e)], [this.schemaInput, String(chain.schema ?? 1)]])) {
      if (document.activeElement !== input) input.value = v;
    }
    const entries = walk(chain);
    const effects = entries.filter((x) => nodeKind(x.node) === 'effect');
    for (const [sel, field, none] of /** @type {const} */ ([[this.envelope, 'envelope', 'None'], [this.pulse, 'pulse', 'The first tempo effect in tempo mode']])) {
      sel.replaceChildren(...[['', none], ...effects.map((x) => [x.name ?? '', `${x.name} (${this.label(x.node)})`])].map(([v, t]) => {
        const o = /** @type {HTMLOptionElement} */ (make('option', t));
        o.value = v;
        return o;
      }));
      sel.value = chain[field] ?? '';
    }

    const sel = this.selection();
    // Redrawing the tree (after undo, say) keeps the focus in it.
    if (this.tree.contains(document.activeElement)) this.focusTree = true;
    this.renderTree(chain, sel.name ?? 'root');
    const { path, node } = sel;
    const kind = nodeKind(node);
    const parent = path.length ? nodeAt(chain, path.slice(0, -1)) : null;
    const count = parent ? /** @type {any[]} */ (childrenOf(parent)).length : 0;
    const i = path[path.length - 1] ?? 0;
    this.selectedText.textContent = `Selected: ${path.length ? sel.name : 'the root block'}, ${this.label(node)}${parent ? `, place ${i + 1} of ${count} in ${path.length > 1 ? parent.as : 'the root'}` : ''}.`;
    const t = this.tools;
    t.up.disabled = !path.length || i === 0;
    t.down.disabled = !path.length || i === count - 1;
    t.out.disabled = path.length < 2;
    t.into.disabled = !this.previousBlock(path);
    t.unwrap.disabled = kind === 'effect' || (!path.length && !(node[kind].length === 1 && nodeKind(node[kind][0]) !== 'effect'));
    t.toggle.disabled = kind === 'effect';
    t.toggle.textContent = kind === 'parallel' ? 'Change to series' : 'Change to parallel';
    t.rename.disabled = !path.length;
    t.remove.disabled = !path.length;

    this.renderPalette();
    this.renderSettings(chain, path, node);
    const pedal = this.host.pedalFacts();
    const problems = chainProblems(chain, {
      types,
      limits: pedal?.limits ?? undefined,
      knownKeys: pedal?.types ? new Set(pedal.types.map((x) => x.key)) : undefined,
      panel: pedal?.panel ?? this.host.session.panel,
    });
    const warnings = sharedKnobWarnings(chain);
    this.panel.render();
    this.controls.render();
    this.values.render();
    this.description.render();
    this.checks.replaceChildren(...(problems.length
      ? problems.map((p) => make('li', p.text, 'problem'))
      : [make('li', 'No problems found in this chain.')]), ...warnings.map((w) => make('li', w)));
    if (this.focusTree) {
      this.focusTree = false;
      /** @type {HTMLElement | null} */ (this.tree.querySelector('[aria-selected="true"]'))?.focus();
    }
  }

  /** @param {Record<string, any>} chain @param {string} selected */
  renderTree(chain, selected) {
    this.tree.setAttribute('aria-label', `Blocks and effects of ${chain.name}`);
    /** @param {Record<string, any>} node @param {NodePath} path @param {number | null} branch */
    const item = (node, path, branch) => {
      const name = path.length ? node.as : 'root';
      const li = make('li');
      li.setAttribute('role', 'treeitem');
      li.setAttribute('aria-level', String(path.length + 1));
      li.dataset.name = name;
      const isSelected = name === selected;
      li.setAttribute('aria-selected', String(isSelected));
      li.tabIndex = isSelected ? 0 : -1;
      const row = make('div', undefined, `tree-row${isSelected ? ' selected' : ''}`);
      const handle = make('span', '⠿', 'drag-handle');
      handle.setAttribute('aria-hidden', 'true');
      handle.title = 'Drag to move';
      if (path.length) handle.addEventListener('pointerdown', (e) => this.pointerDown(e, path, null, handle));
      else handle.classList.add('fixed');
      const text = make('span');
      text.append(make('strong', this.label(node)));
      const kind = nodeKind(node);
      if (kind === 'effect') text.append(` (${node.effect})`);
      if (path.length) text.append(`, ${name}`);
      else text.append(', the root');
      if (branch !== null) text.append(make('span', ` branch ${branch + 1}`, 'hint'));
      row.append(handle, text);
      row.addEventListener('click', () => { this.selected = name; this.focusTree = true; this.render(); });
      li.append(row);
      const children = childrenOf(node);
      if (children) {
        const group = make('ul');
        group.setAttribute('role', 'group');
        children.forEach((c, k) => group.append(item(c, [...path, k], kind === 'parallel' ? k : null)));
        li.append(group);
        li.setAttribute('aria-expanded', 'true');
      }
      return li;
    };
    this.tree.replaceChildren(item(chain.tree, [], null));
  }

  renderPalette() {
    const keys = this.host.typeKeys();
    const types = this.host.catalogue.types;
    this.palette.replaceChildren(...(keys.length ? keys.map((key) => {
      const name = types.get(key)?.name ?? key;
      const b = button(`⠿ ${name}`, () => { if (!this.drag) this.addType(key); }, `Add ${name}`);
      b.className = 'palette-item';
      b.addEventListener('pointerdown', (e) => this.pointerDown(e, null, key, b));
      return b;
    }) : [make('p', 'Connect to a pedal to add its effect types.', 'hint')]));
  }

  /** @param {Record<string, any>} chain @param {NodePath} path @param {Record<string, any>} node */
  renderSettings(chain, path, node) {
    const settings = blockSettings(chain, path);
    this.settingsHead.hidden = !settings;
    this.settingsHint.hidden = !settings;
    this.settingsBox.hidden = !settings;
    if (!settings) { this.settingsBox.replaceChildren(); return; }
    const focused = /** @type {HTMLElement | null} */ (document.activeElement);
    const focusId = focused && this.settingsBox.contains(focused) ? focused.dataset.setting : null;
    /** @param {string} text @param {number} id @param {number} value @param {{ min: number, max: number }} range */
    const number = (text, id, value, range) => {
      const label = make('label', `${text} `);
      const input = /** @type {HTMLInputElement} */ (make('input'));
      input.type = 'number';
      input.min = String(range.min);
      input.max = String(range.max);
      input.step = '0.01';
      input.value = String(value);
      input.dataset.setting = String(id);
      // Applied once focus has moved on (Tab), so it stays where it went.
      input.addEventListener('change', () => setTimeout(() => this.changeSetting(id, Number(input.value), text), 0));
      label.append(input, make('span', ` ${range.min} to ${range.max}`, 'hint'));
      return label;
    };
    const rows = [number('Dry level', BlockSetting.DRY_LEVEL, settings.dryLevel, BlockSettingRange.dryLevel)];
    settings.branches.forEach((b, k) => {
      const child = node.parallel[k];
      const box = make('div', undefined, 'entry-fields');
      box.append(make('span', `Branch ${k + 1}, ${child.as ?? this.label(child)}:`));
      box.append(number(`Branch ${k + 1} gain`, BlockSetting.BRANCH_GAIN + k, b.gain, BlockSettingRange.branchGain));
      const label = make('label');
      const check = /** @type {HTMLInputElement} */ (make('input'));
      check.type = 'checkbox';
      check.checked = b.wetOnly;
      check.dataset.setting = String(BlockSetting.WET_ONLY + k);
      check.addEventListener('change', () => this.changeSetting(BlockSetting.WET_ONLY + k, check.checked ? 1 : 0, `Branch ${k + 1} wet only`));
      label.append(check, ` Branch ${k + 1} wet only`);
      box.append(label);
      rows.push(box);
    });
    this.settingsBox.replaceChildren(...rows);
    if (focusId) /** @type {HTMLElement | null} */ (this.settingsBox.querySelector(`[data-setting="${focusId}"]`))?.focus();
  }
}
