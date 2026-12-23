// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import {
  BlockSetting, BlockSettingRange, SIDE_NAMES, blockSettings, chainProblems, childrenOf, dropPlace, effectNode, insertNode, isEmptyBlock,
  isInsideSplit, isSplitSide, moveNode, nodeAt, nodeKind, renameNode, setBlockKind, setBlockSetting, sharedKnobWarnings,
  splitNode, splitSettings, unwrapNode, walk, whyNotSplit, withNames, wrapNode,
} from '../model/chain-model.js';
import { drawingOfChain } from '../model/chain-drawing.js';
import { ALREADY_THERE, applyDrop, dropOut } from '../model/chain-drop.js';
import { firstOrLast, moveTarget, neighbour } from '../model/chain-keys.js';
import { giveKnob, knobChoices, noteChain } from '../model/chain-notes.js';
import { knobUse } from '../model/chain-panel.js';
import { capacity, editChain, entryKey, entryName, renameEntry } from '../model/config-draft.js';
import { NOT_MEASURED, perMille } from '../model/configuration.js';
import { knobLabel } from '../model/panel.js';
import { isValidKey } from '../link/records.js';
import { MAX_KEY_LENGTH, MAX_NAME_LENGTH, Platform } from '../link/protocol.js';
import { askConfirm } from './dialog.js';
import { button, focusedKey, make, refocus } from './dom.js';
import { ChainDrawingView } from './chain-drawing-view.js';
import { EdgeScroll } from './edge-scroll.js';
import { ControlsPart } from './chain-controls.js';
import { PanelPart } from './chain-panel-part.js';
import { DescriptionPart, ValuesPart } from './chain-values.js';

/** @typedef {import('../model/config-draft.js').Draft} Draft */
/** @typedef {import('../model/chain-model.js').NodePath} NodePath */
/** @typedef {import('../model/chain-model.js').TreeRow} TreeRow */
/** @typedef {import('./config-editor.js').ConfigEditor} ConfigEditor */
/** @typedef {import('../model/chain-model.js').BlockKind} BlockKind */

/** @param {NodePath} a @param {NodePath} b */
const samePath = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** The word for each kind of block, as the tree shows it. */
const BLOCK_LABELS = Object.freeze({ series: 'Series block', parallel: 'Parallel block', split: 'Split' });
/** The palette's entry for a split, in place of an effect type key (which cannot hold a space). */
const SPLIT_ITEM = ' split';

/** The line under the drawing. */
const DRAWING_HINT = 'Drag to rearrange: onto a wire for series, just above or below a block for parallel. Click a block to select it, or use the arrow keys.';

/** @typedef {'after' | 'before' | 'beside'} AddPlace */

/** The palette's choices of where a clicked effect goes. */
const ADD_PLACES = Object.freeze({ after: 'After it', before: 'Before it', beside: 'In parallel with it', left: 'On its left side', right: 'On its right side' });

/** Arrow keys, by the way they go. @type {Record<string, import('../model/chain-keys.js').Direction>} */
const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

/** How far the pointer moves before a press becomes a drag, in pixels. */
const DRAG_THRESHOLD = 5;

/**
 * The chain structure editor (phase 7d), shown in the configuration editor's
 * section in place of the configuration's list. It edits one chain of the
 * draft: its tree of series, parallel and split blocks and effects,
 * a parallel or split block's settings, its name, key, schema version and LED nodes. Every edit
 * goes through the draft's history, so undo and redo cover it, and sounds'
 * values follow their nodes (editChain). Text from the pedal or a file is set
 * with textContent.
 *
 * The tree follows the ARIA tree pattern: one node is selected and holds the
 * focus; Up and Down, Home and End move the selection; Alt+Up and Alt+Down
 * move the node; Delete deletes it. A toolbar acts on the selected node.
 * The chain's drawing, above it, is edited by dragging (chain-drop.js).
 * In the tree, nodes can also be dragged by their handles with a mouse, pen or touch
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
    /** @type {{ from: NodePath | null, key: string | null, knob: number | null, place: ReturnType<typeof dropPlace>, pointerId: number, x: number, y: number, started: boolean, source: Element } | null} */
    this.drag = null;
    /** The draft's chain with every node named, kept while it is the same. @type {{ json: any, chain: any } | null} */
    this.named = null;
    /** Whether the drawing had the focus after the list did. */
    this.usedDrawing = true;
    /** Where a clicked effect goes, by the selected node. @type {AddPlace} */
    this.addPlace = 'after';
    /** The split side it goes on instead, while a split is selected. @type {'left' | 'right' | null} */
    this.addSide = null;
    /** The selection the side was offered for. */
    this.sideFor = '';
    /** Whether the click that ends a drag is still to come, and is not to count as one. */
    this.swallowClick = false;
    this.build();
  }

  get isOpen() { return this.index >= 0; }

  /**
   * The chain being edited, or null if it is no longer in the draft as JSON.
   * A chain file may leave nodes unnamed: here they have the names an edit
   * would give them, as nodes are found by name.
   */
  get chain() {
    const e = this.host.draft.entries[this.index];
    if (!e || e.kind !== 'chain') return null;
    if (this.named?.json !== e.json) this.named = { json: e.json, chain: withNames(e.json) };
    return this.named.chain;
  }

  build() {
    const c = this.container;
    this.heading = make('h3', '', undefined);
    this.heading.tabIndex = -1;
    this.back = button('Show in the configuration', () => this.close());
    const top = make('div', undefined, 'buttons');
    top.append(this.back);
    const help = make('details', undefined, 'help');
    const helpList = make('ul');
    for (const line of [
      'In the drawing, drag an effect with a mouse, pen or touch to move it, or drag one in from the list above. Drop it on a wire, or on the end of a block, to put it in series there. Drop it just above or below a block to put it in parallel with it. An amber mark shows where it will go. Esc cancels a drag.',
      'In the drawing, Left and Right follow the signal, Up and Down go between lanes, and Home and End go to its ends. With Alt they move the selected block: Alt+Left and Alt+Right along its lane or out of it, Alt+Up and Alt+Down to the next lane, or into parallel with the block before it. Delete deletes it, and F2 renames it.',
      'Under each effect are the knobs that work it and what it costs the processor, and in it the first parameter on its display, with its value when the chain starts. Double wires carry stereo; single ones, inside a split and on the amp build, carry one channel.',
      'Drag a knob from the strip under the drawing onto a block, or select the block and click the knob, to choose what it works there. A parameter the chain fixes gets a control that starts at the fixed value.',
      'Save the drawing makes a picture of the chain as it stands, for a document, a web page or printing. It cannot be opened here again: Save this chain, at the top, saves the chain itself.',
      'Without dragging: select a block, choose above the drawing where the next effect goes, and click the effect.',
      'The Σ bar of a parallel block and the L and R bars of a split stand for the whole block: drag one to move the block, or click it to see its settings.',
      'A parallel block made by dropping one effect beside another starts with its dry level at 0, so only the two effects are heard. A parallel block left with one branch goes, unless its dry signal or a setting of its own can be heard.',
      'In the list view, Up and Down, Home and End select a node; Alt+Up and Alt+Down move it; Delete deletes it; F2 renames it. Nodes can be dragged there too, by the handle (⠿). The buttons under the drawing act on the selected node.',
      'A split runs its left side on the left channel and its right side on the right, each in mono. An empty side passes its channel through dry. With one output plugged in, the pedal mixes both sides; on the amp build it always does.',
      'A split block always has two sides: Move up and Move down swap them with their levels, and Move into the block above, from the first place on the right side, goes to the left.',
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

    const treeHead = make('h4', 'Signal path');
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
      toggle: button('Change to parallel', () => this.changeKind(this.otherKind())),
      split: button('Change to a split', () => this.changeKind('split')),
      rename: button('Rename…', () => void this.rename()),
      remove: button('Delete', () => this.remove()),
    };
    this.toolbar.append(...Object.values(this.tools));
    this.drawing = new ChainDrawingView((id) => { this.selected = id; this.render(); }, (e, id, source) => {
      const { path } = this.entryNamed(id);
      if (path.length) this.pointerDown(e, path, null, source);
    });
    this.drawing.root.addEventListener('keydown', (e) => this.onDrawingKey(e));
    this.drawing.root.addEventListener('focusin', () => { this.usedDrawing = true; });
    // The line under the drawing: a hint, and while a node is dragged a bin.
    this.bin = make('p', DRAWING_HINT, 'hint drop-bin');
    this.costText = make('p', '', 'hint');
    this.saveDrawing = button('Save the drawing (SVG)', () => {
      const file = this.drawing.save(this.chain?.name || this.chain?.key || '');
      if (file) this.host.say(`Saved the drawing as ${file}.`);
    });
    const saveRow = make('div', undefined, 'buttons');
    saveRow.append(this.saveDrawing);
    this.knobStrip = make('div', undefined, 'knob-strip');
    this.knobStrip.setAttribute('role', 'group');
    this.knobStrip.setAttribute('aria-label', 'Knobs, to put on a block');
    this.ghost = make('div', '', 'drag-ghost');
    this.ghost.setAttribute('aria-hidden', 'true');
    this.ghost.hidden = true;
    this.selectedText = make('p', '', 'hint');
    this.treeBox = make('div', undefined, 'chain-tree');
    this.tree = make('ul');
    this.tree.setAttribute('role', 'tree');
    this.tree.addEventListener('keydown', (e) => this.onTreeKey(e));
    this.tree.addEventListener('focusin', () => { this.usedDrawing = false; });
    this.marker = make('div', undefined, 'drop-marker');
    this.marker.hidden = true;
    this.treeBox.append(this.tree, this.marker);
    const dragHint = make('p', 'Drag a node by its handle (⠿), or an effect or split from the list above, to move or add it. Esc cancels a drag.', 'hint');

    const paletteHead = make('h4', 'Add an effect or a split');
    this.palette = make('div', undefined, 'palette');
    const paletteHint = make('p', 'Drag one into the drawing, or select a block there, choose where the effect goes, and click it.', 'hint');
    this.places = make('fieldset', undefined, 'add-places');
    this.placesFor = make('legend');
    this.places.append(this.placesFor);
    /** @type {Map<string, { label: HTMLElement, input: HTMLInputElement }>} */
    this.placeInputs = new Map(Object.entries(ADD_PLACES).map(([value, text]) => {
      const label = make('label');
      const input = /** @type {HTMLInputElement} */ (make('input'));
      input.type = 'radio';
      input.name = 'chain-add-place';
      input.value = value;
      input.addEventListener('change', () => {
        if (value === 'left' || value === 'right') this.addSide = value;
        else { this.addSide = null; this.addPlace = /** @type {AddPlace} */ (value); }
      });
      label.append(input, ` ${text}`);
      this.places.append(label);
      return [value, { label, input }];
    }));
    this.list = /** @type {HTMLDetailsElement} */ (make('details', undefined, 'list-view'));
    this.list.append(make('summary', 'List view'), this.treeBox, dragHint);

    this.settingsHead = make('h4', 'Parallel block settings');
    this.settingsBox = make('div');
    this.settingsHint = make('p', '', 'hint');

    const checksHead = make('h4', 'Checks for this chain');
    this.checks = make('ul');
    this.panel = new PanelPart(this);
    this.controls = new ControlsPart(this);
    this.values = new ValuesPart(this);
    this.description = new DescriptionPart(this);
    c.append(this.heading, top, help, this.fields, schemaHint, paletteHead, paletteHint, this.places, this.palette,
      treeHead, this.drawing.root, this.bin, this.knobStrip, this.costText, saveRow, this.selectedText, this.toolbar, this.settingsHead, this.settingsHint, this.settingsBox, this.list, this.ghost, this.panel.root, this.controls.root, this.values.root, this.description.root, checksHead, this.checks);

    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', () => this.endDrag(null));
    this.edge = new EdgeScroll((x, y) => this.onPointerMove(/** @type {PointerEvent} */ (/** @type {unknown} */ ({ pointerId: this.drag?.pointerId, clientX: x, clientY: y, preventDefault() {} }))));
    window.addEventListener('pointerdown', () => { this.swallowClick = false; }, true);
    window.addEventListener('click', (e) => {
      // A drag released where it began, or with its source captured, ends in
      // a click there, which would select or add. The keyboard's have detail 0.
      if (!this.swallowClick || !e.detail) return;
      this.swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
    }, true);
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

  /** @param {number} index @param {{ focus?: boolean }} [options] */
  open(index, { focus = true } = {}) {
    this.index = index;
    this.selected = 'root';
    Object.assign(this.controls, { openId: null, pending: null, problems: [] });
    this.container.hidden = false;
    this.render();
    if (focus) this.heading.focus();
  }

  /** Shows no chain: the draft was closed or replaced, or the chain has gone. */
  shut() {
    this.endDrag(null);
    this.index = -1;
    this.container.hidden = true;
  }

  /** Goes to the chain's place in the configuration; it stays open here. */
  close() {
    this.host.showConfiguration(this.index);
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
    if (active && this.toolbar.contains(active) && /** @type {HTMLButtonElement} */ (active).disabled) this.focusSelected();
    return true;
  }

  /** Puts the focus on the selected node, in the drawing or the list, whichever had it last. */
  focusSelected() {
    const row = /** @type {HTMLElement | null} */ (this.tree.querySelector('[aria-selected="true"]'));
    if (this.list.open && row && !this.usedDrawing) row.focus();
    else this.drawing.focus();
  }

  /** The place of a node of the chain, the root if none has the name. @param {string} name */
  entryNamed(name) {
    const entries = walk(/** @type {Record<string, any>} */ (this.chain));
    return entries.find((e) => e.name === name) ?? entries[0];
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
    if (kind !== 'effect') return BLOCK_LABELS[kind];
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
      isSplitSide(/** @type {any} */ (this.chain), path) ? `Swapped the split’s sides, with their levels: ${name} is now on the ${SIDE_NAMES[i + by].toLowerCase()}.`
        : `Moved ${name} ${by < 0 ? 'up' : 'down'}, to place ${i + by + 1} of ${count} in its block.`, { select: name, dropped: () => dropped });
  }

  /**
   * The block a node leaves when it moves out: its own, or the whole split
   * when that is a side of one, as a split holds nothing but its sides. Null
   * if there is nowhere for it to go.
   * @param {NodePath} path
   */
  blockToLeave(path) {
    const chain = /** @type {Record<string, any>} */ (this.chain);
    let block = path.slice(0, -1);
    if (path.length && isSplitSide(chain, block)) block = block.slice(0, -1);
    return block.length && !this.isDrySide(path) ? block : null;
  }

  /** Whether a path is a split's empty side, which can be filled but not moved or deleted. @param {NodePath} path */
  isDrySide(path) {
    const chain = /** @type {Record<string, any>} */ (this.chain);
    return isSplitSide(chain, path) && isEmptyBlock(nodeAt(chain, path));
  }

  moveOut() {
    const { path, name } = this.selection();
    const parentPath = this.blockToLeave(path);
    if (!parentPath) return;
    /** @type {string[]} */
    let dropped = [];
    this.edit((c) => { const r = moveNode(c, path, parentPath.slice(0, -1), parentPath[parentPath.length - 1] + 1); dropped = r.dropped; return r.chain; },
      `Moved ${name} out of ${nodeKind(nodeAt(/** @type {any} */ (this.chain), parentPath)) === 'split' ? 'the split' : 'its block'}, to just after it.`, { select: name, dropped: () => dropped });
  }

  moveInto() {
    const { path, name } = this.selection();
    const prev = this.previousBlock(path);
    if (!prev) return;
    const chain = /** @type {Record<string, any>} */ (this.chain);
    const target = nodeAt(chain, prev);
    const place = isSplitSide(chain, prev) ? `the ${SIDE_NAMES[prev[prev.length - 1]].toLowerCase()} side of the split` : target.as;
    /** @type {string[]} */
    let dropped = [];
    this.edit((c) => { const r = moveNode(c, path, prev, childrenOf(target)?.length ?? 1); dropped = r.dropped; return r.chain; },
      `Moved ${name} into ${place}, at its end.`, { select: name, dropped: () => dropped });
  }

  /**
   * Where Move into the block above puts a node: the sibling block just above
   * it, or a side of a split: the right one for a split above, and the left
   * one from the right side or its first place. Null if there is none.
   * @param {NodePath} path
   */
  previousBlock(path) {
    const chain = /** @type {any} */ (this.chain);
    if (!path.length || this.isDrySide(path)) return null;
    const parent = path.slice(0, -1);
    const i = path[path.length - 1];
    if (i === 0) return isSplitSide(chain, parent) && parent[parent.length - 1] === 1 ? [...parent.slice(0, -1), 0] : null;
    const prev = [...parent, i - 1];
    if (nodeKind(nodeAt(chain, parent)) === 'split') return prev;
    const kind = nodeKind(nodeAt(chain, prev));
    return kind === 'effect' ? null : kind === 'split' ? [...prev, 1] : prev;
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

  /** The kind the first change button gives: series and parallel in turn, and series for a split. */
  otherKind() {
    return nodeKind(this.selection().node) === 'series' ? 'parallel' : 'series';
  }

  /** @param {BlockKind} kind */
  changeKind(kind) {
    const { path, name } = this.selection();
    /** @type {string[]} */
    let dropped = [];
    this.edit((c) => { const r = setBlockKind(c, path, kind); dropped = r.dropped; return r.chain; },
      `${name} is now a ${kind} block.${kind === 'split' ? ' Its first node runs on the left channel and its second on the right, each in mono.' : ''}`, { select: name, dropped: () => dropped });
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
    if (!path.length || this.isDrySide(path)) return;
    const chain = /** @type {Record<string, any>} */ (this.chain);
    const side = isSplitSide(chain, path);
    const siblings = /** @type {any[]} */ (childrenOf(nodeAt(chain, path.slice(0, -1))));
    const i = path[path.length - 1];
    const next = siblings[i + 1]?.as ?? siblings[i - 1]?.as ?? (path.length > 1 ? nodeAt(chain, path.slice(0, -1)).as : 'root');
    /** @type {string[]} */
    let dropped = [];
    this.edit((c) => { const r = dropOut(c, /** @type {string} */ (name)); dropped = r.dropped; return r.chain; },
      `Deleted ${name}.${side ? ` The split’s ${SIDE_NAMES[i].toLowerCase()} side is now dry.` : ''}`, { select: next, dropped: () => dropped });
  }

  /**
   * Adds an effect of a type, or a split, at a place in the tree, or by the
   * selected node, where the choices above the palette say.
   * @param {string} key @param {{ parent: NodePath, index: number } | null} [place]
   */
  addType(key, place) {
    if (!place) {
      const { node, name } = this.selection();
      const side = this.addSide && nodeKind(node) === 'split' ? node.split[this.addSide === 'left' ? 0 : 1].as : null;
      this.drop(side ? { where: 'after', id: side } : { where: this.addPlace === 'beside' ? 'below' : this.addPlace, id: /** @type {string} */ (name) },
        { add: key === SPLIT_ITEM ? splitNode() : effectNode(key) });
      return;
    }
    const to = place;
    /** @type {string | undefined} */
    let added;
    this.edit((c) => {
      const out = insertNode(c, to.parent, to.index, key === SPLIT_ITEM ? splitNode() : effectNode(key));
      added = /** @type {any[]} */ (childrenOf(nodeAt(out, to.parent)))[to.index].as;
      return out;
    }, key === SPLIT_ITEM ? 'Added a split. Both sides are empty, so it passes the signal through dry: select a side to add effects to it.'
      : `Added ${this.host.catalogue.types.get(key)?.name ?? key}.`, {});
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
    const shown = id >= BlockSetting.WET_ONLY || id === BlockSetting.MIX_TO_MONO ? (value ? 'on' : 'off') : String(value);
    this.edit((c) => setBlockSetting(c, path, id, value), `${what} of ${name}: ${shown}.`, { renumber: false, select: name });
  }

  // ------------------------------------------------------------ keyboard

  /** The chain as its drawing has it. */
  drawnChain() {
    const { types } = this.host.catalogue;
    const chain = /** @type {Record<string, any>} */ (this.chain);
    return noteChain(drawingOfChain(chain, (key) => types.get(key)?.name ?? key), chain, { types, costs: this.host.pedalFacts()?.types ?? null });
  }

  // ------------------------------------------------------------ knobs on the drawing

  /** The strip of the pedal's knobs under the drawing, each with what is on it. */
  renderKnobs() {
    const found = this.panel.panel();
    this.knobStrip.hidden = !found;
    if (!found) return;
    const focused = focusedKey(this.knobStrip);
    const use = knobUse(/** @type {any} */ (this.chain));
    const controls = /** @type {any[]} */ (this.chain?.controls ?? []);
    const { node, name } = this.selection();
    this.knobStrip.replaceChildren(...Array.from({ length: found.panel.knobs }, (_, k) => {
      const on = (use.get(k) ?? []).map((id) => controls.find((c) => c.id === id)?.name).join(', ');
      const b = button('', () => { if (!this.drag) void this.knobOn(k, /** @type {string} */ (name)); }, `${knobLabel(k)}, ${on ? `with ${on}` : 'free'}: put it on ${this.label(node)}`);
      b.className = 'knob-chip';
      b.dataset.focus = `knob ${k}`;
      b.append(make('strong', knobLabel(k)), make('span', on || 'free', on ? '' : 'hint'));
      b.addEventListener('pointerdown', (e) => this.pointerDown(e, null, null, b, k));
      return b;
    }));
    refocus(this.knobStrip, focused);
  }

  /** What the chain costs in all, as the configuration's table has it. */
  renderCost() {
    const pedal = this.host.pedalFacts();
    const est = pedal && capacity(this.host.draft, pedal).chains[this.index];
    this.costText.hidden = !est;
    if (!est) return;
    const word = { ok: '', warn: ' This is over the pedal’s warning level.', refuse: ' The pedal leaves a chain out at this level.', unmeasured: '' }[est.level];
    this.costText.textContent = est.cpu === NOT_MEASURED ? 'Processor: not known for every effect.'
      : `Processor: ${est.measured ? '' : 'about '}${perMille(est.cpu)} for the whole chain (${est.measured ? 'measured' : 'an estimate'}).${word}`;
    this.costText.classList.toggle('problem', est.level === 'refuse');
  }

  /** Asks what a knob is to work in a node, and gives it that. @param {number} knob @param {string} name The node's */
  async knobOn(knob, name) {
    const { node, path } = this.entryNamed(name);
    const label = nodeKind(node) === 'effect' || path.length ? this.label(node) : `the ${BLOCK_LABELS[nodeKind(node)].toLowerCase()}`;
    const { types } = this.host.catalogue;
    const chain = /** @type {any} */ (this.chain);
    const choices = knobChoices(chain, name, types, knob);
    this.selected = name;
    this.render();
    if (!choices.length) {
      const unknown = nodeKind(node) === 'effect' && !types.has(node.effect);
      this.host.say(`${knobLabel(knob)} not put on ${label}: ${nodeKind(node) === 'series' ? 'a series block has no settings of its own. Select an effect.'
        : unknown ? 'its parameters are not known until the pedal has described it.' : 'there is nothing more in it for this knob to work.'}`);
      return;
    }
    const on = (knobUse(chain).get(knob) ?? []).map((id) => chain.controls.find((/** @type {any} */ c) => c.id === id).name);
    const answer = await askConfirm({
      title: `Put ${knobLabel(knob)} on ${label}`,
      lines: on.length ? [`${on.join(' and ')} will come off ${knobLabel(knob)}, and stay in the chain as ${on.length > 1 ? 'controls' : 'a control'} on no knob, unless you choose what is on it now.`] : [],
      confirmLabel: `Put ${knobLabel(knob)} on it`,
      choice: { label: 'What it works', options: choices },
    });
    this.drawing.focus();
    const choice = answer && choices.find((c) => c.value === answer.value);
    if (!choice || this.chain !== chain) return;
    const done = giveKnob(chain, name, choice, knob);
    this.edit(() => done.chain, `Put “${done.control}” on ${knobLabel(knob)}${done.off.length ? `, and took ${done.off.join(' and ')} off it` : ''}.`, { select: name });
  }

  /** @param {KeyboardEvent} e */
  onDrawingKey(e) {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    const direction = ARROWS[e.key];
    const root = this.drawnChain();
    const at = /** @type {SVGElement | null} */ (/** @type {Element} */ (e.target).closest('[data-node]'))?.dataset.node ?? this.selected;
    if (e.altKey) {
      if (!direction) return;
      e.preventDefault();
      const target = moveTarget(root, at, direction);
      if (!target) { this.host.say(at === 'root' ? 'Not moved: it is the whole chain.' : 'Not moved: there is nowhere further that way.'); return; }
      try {
        applyDrop(/** @type {any} */ (this.chain), { move: at }, target);
      } catch (err) {
        this.host.say(`Not moved: ${/** @type {Error} */ (err).message}.`);
        return;
      }
      this.drop(target, { move: at });
      return;
    }
    const go = direction ? neighbour(root, at, direction) : e.key === 'Home' || e.key === 'End' ? firstOrLast(root, e.key === 'End') : null;
    if (direction || e.key === 'Home' || e.key === 'End' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (this.selected !== (go ?? at)) { this.selected = go ?? at; this.render(); }
    } else if (e.key === 'Delete' || e.key === 'F2') {
      e.preventDefault();
      this.selected = at;
      if (e.key === 'F2') void this.rename(); else this.remove();
    }
  }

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

  /** @param {PointerEvent} e @param {NodePath | null} from @param {string | null} key @param {Element} source @param {number | null} [knob] */
  pointerDown(e, from, key, source, knob = null) {
    if (e.button !== 0) return;
    this.drag = { from, key, knob, place: null, pointerId: e.pointerId, x: e.clientX, y: e.clientY, started: false, source };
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
      document.body.classList.add('chain-dragging');
      this.swallowClick = true;
      const node = d.from && nodeAt(/** @type {any} */ (this.chain), d.from);
      this.ghost.textContent = d.knob !== null ? knobLabel(d.knob) : node ? this.label(node) : d.key === SPLIT_ITEM ? 'Split' : this.host.catalogue.types.get(d.key ?? '')?.name ?? d.key;
      this.ghost.hidden = false;
      if (node) {
        this.drawing.fade(node.as);
        this.bin.textContent = `Drop here to delete ${this.ghost.textContent}`;
        this.bin.classList.add('ready');
      }
    }
    e.preventDefault();
    this.edge.move(e.clientX, e.clientY);
    this.ghost.style.left = `${e.clientX + 14}px`;
    this.ghost.style.top = `${e.clientY + 14}px`;
    this.bin.classList.toggle('over', this.overBin(e));
    if (this.drawing.contains(e.clientX, e.clientY)) this.drawing.scrollNear(e.clientX);
    if (d.knob !== null) {
      this.drawing.aim(this.drawing.nodeAt(e.clientX, e.clientY));
      return;
    }
    const drop = this.dropOnDrawing(e);
    this.drawing.mark(drop && !drop.why ? drop.place : null);
    this.ghost.classList.toggle('refused', !!drop?.why && drop.why !== ALREADY_THERE);
    const rows = this.layout();
    d.place = this.overTree(e) ? dropPlace(rows, e.clientY, d.from) : null;
    this.showMarker(rows, d.place);
  }

  /** Whether a drag of a node is over the bin. @param {PointerEvent} e */
  overBin(e) {
    const r = this.bin.getBoundingClientRect();
    return !!this.drag?.from && e.clientX >= r.left && e.clientX <= r.right && e.clientY > r.top && e.clientY <= r.bottom;
  }

  /** @param {PointerEvent} e */
  overTree(e) {
    const box = this.treeBox.getBoundingClientRect();
    return this.list.open && e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top - 20 && e.clientY <= box.bottom + 20;
  }

  /**
   * What releasing the drag here would do in the drawing, or null if it is
   * not over a place there.
   * @param {PointerEvent} e
   * @returns {{ place: import('../model/chain-drawing.js').Place, what: import('../model/chain-drop.js').Dropped, why: string | null } | null}
   */
  dropOnDrawing(e) {
    const d = this.drag;
    if (!d || !this.drawing.contains(e.clientX, e.clientY)) return null;
    const place = this.drawing.placeAt(e.clientX, e.clientY);
    if (!place) return null;
    const chain = /** @type {Record<string, any>} */ (this.chain);
    const what = d.from ? { move: /** @type {string} */ (nodeAt(chain, d.from).as) } : { add: d.key === SPLIT_ITEM ? splitNode() : effectNode(/** @type {string} */ (d.key)) };
    try {
      applyDrop(chain, what, place);
      return { place, what, why: null };
    } catch (err) {
      return { place, what, why: /** @type {Error} */ (err).message };
    }
  }

  /** Puts a node somewhere in the drawing, as one edit. @param {import('../model/chain-drop.js').DropTarget} place @param {import('../model/chain-drop.js').Dropped} what */
  drop(place, what) {
    const { node, path } = this.entryNamed(place.id);
    const target = path.length || nodeKind(node) !== 'series' ? this.label(node) : 'the chain';
    const label = this.label('move' in what ? this.entryNamed(what.move).node : what.add);
    const empty = isEmptyBlock(node);
    const where = empty ? (path.length ? `on the split’s ${SIDE_NAMES[path[path.length - 1]]?.toLowerCase()} side` : 'in the chain')
      : place.where === 'first' ? `in ${target}, as its first branch`
        : place.where === 'above' || place.where === 'below' ? `in parallel with ${target}` : `${place.where} ${target}`;
    /** @type {string[]} */
    let dropped = [];
    let name = '';
    const done = this.edit((c) => { const r = applyDrop(c, what, place); ({ dropped, name } = r); return r.chain; },
      `Put ${label} ${where}.`, { dropped: () => dropped });
    if (done) { this.selected = name; this.render(); }
  }

  /** @param {PointerEvent} e */
  onPointerUp(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.started) { this.drag = null; return; }
    if (d.knob !== null) {
      const name = this.drawing.nodeAt(e.clientX, e.clientY);
      this.endDrag(name ? null : 'Not dropped: drop the knob on an effect, or on the bars of a parallel block or split.');
      if (name) void this.knobOn(d.knob, name);
      return;
    }
    if (this.overBin(e)) {
      const name = nodeAt(/** @type {any} */ (this.chain), /** @type {NodePath} */ (d.from)).as;
      this.endDrag(null);
      this.selected = name;
      this.remove();
      return;
    }
    if (this.drawing.contains(e.clientX, e.clientY)) {
      const drop = this.dropOnDrawing(e);
      this.endDrag(!drop ? 'Not dropped: drop it on a wire, or on, above or below a block.' : drop.why ? `Not dropped: ${drop.why}.` : null);
      if (drop && !drop.why) this.drop(drop.place, drop.what);
      return;
    }
    const inside = this.overTree(e);
    // Where it is released decides, whether or not a move arrived there first.
    const place = inside ? dropPlace(this.layout(), e.clientY, d.from) : null;
    this.endDrag(place ? null : inside ? 'Not moved: it is already there, that place is inside it, or it is a split, which takes nodes only on its sides.' : 'Not dropped: drop it on the drawing.');
    if (!place) return;
    if (d.key) { this.addType(d.key, place); return; }
    const from = /** @type {NodePath} */ (d.from);
    const chain = /** @type {any} */ (this.chain);
    const name = nodeAt(chain, from).as;
    const target = !place.parent.length ? 'the root'
      : isSplitSide(chain, place.parent) ? `the ${SIDE_NAMES[place.parent[place.parent.length - 1]].toLowerCase()} side of the split` : nodeAt(chain, place.parent).as;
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
    document.body.classList.remove('chain-dragging');
    this.ghost.hidden = true;
    this.ghost.classList.remove('refused');
    this.bin.textContent = DRAWING_HINT;
    this.bin.classList.remove('ready', 'over');
    this.drawing.mark(null);
    this.drawing.aim(null);
    this.drawing.fade(null);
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
      return { path: entry.path, kind: nodeKind(entry.node), side: isSplitSide(chain, entry.path), childCount: childrenOf(entry.node)?.length ?? 0, top: rect.top, bottom: rect.bottom };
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
    if (!chain) { this.shut(); return; }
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
    this.drawing.show(this.drawnChain(), sel.name ?? 'root', this.host.conn.info?.platform !== Platform.AMP);
    this.renderKnobs();
    this.renderCost();
    const { path, node } = sel;
    const kind = nodeKind(node);
    const parent = path.length ? nodeAt(chain, path.slice(0, -1)) : null;
    const count = parent ? /** @type {any[]} */ (childrenOf(parent)).length : 0;
    const i = path[path.length - 1] ?? 0;
    const side = isSplitSide(chain, path);
    const dry = this.isDrySide(path);
    this.selectedText.textContent = `Selected: ${path.length ? sel.name : 'the root block'}, ${this.label(node)}${!parent ? '' : side ? `, the ${SIDE_NAMES[i].toLowerCase()} side of ${path.length > 1 ? parent.as : 'the root'}${dry ? ', empty, so dry' : ''}` : `, place ${i + 1} of ${count} in ${path.length > 1 ? parent.as : 'the root'}`}.${isInsideSplit(chain, path) ? ' It runs in mono.' : ''}`;
    const t = this.tools;
    t.up.disabled = !path.length || i === 0;
    t.down.disabled = !path.length || i === count - 1;
    t.out.disabled = !this.blockToLeave(path);
    t.into.disabled = !this.previousBlock(path);
    t.wrapSeries.disabled = dry;
    t.wrapParallel.disabled = dry;
    const inner = childrenOf(node) ?? [];
    t.unwrap.disabled = kind === 'effect' || dry || (side && kind !== 'split' && inner.length !== 1)
      || (kind === 'split' && inner.every(isEmptyBlock)) || (!path.length && !(inner.length === 1 && nodeKind(inner[0]) !== 'effect'));
    t.toggle.disabled = kind === 'effect' || dry || (kind === 'split' && inner.every(isEmptyBlock));
    t.toggle.textContent = kind === 'parallel' || kind === 'split' ? 'Change to series' : 'Change to parallel';
    const noSplit = kind === 'split' ? 'it is a split already' : whyNotSplit(chain, path);
    t.split.disabled = noSplit !== null;
    t.split.title = noSplit ? `Not possible: ${noSplit}` : '';
    t.rename.disabled = !path.length;
    t.remove.disabled = !path.length || dry;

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
      this.focusSelected();
    }
  }

  /** @param {Record<string, any>} chain @param {string} selected */
  renderTree(chain, selected) {
    this.tree.setAttribute('aria-label', `Blocks and effects of ${chain.name}`);
    /** @param {Record<string, any>} node @param {NodePath} path @param {string | null} branch Its place in a parallel or split block, in words */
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
      const dry = this.isDrySide(path);
      if (path.length && !dry) handle.addEventListener('pointerdown', (e) => this.pointerDown(e, path, null, handle));
      else handle.classList.add('fixed');
      const text = make('span');
      text.append(make('strong', this.label(node)));
      const kind = nodeKind(node);
      if (kind === 'effect') text.append(` (${node.effect})`);
      if (path.length) text.append(`, ${name}`);
      else text.append(', the root');
      if (branch !== null) text.append(make('span', ` ${branch}${dry ? ', dry: nothing on it yet' : ''}`, 'hint'));
      row.append(handle, text);
      row.addEventListener('click', () => { this.selected = name; this.focusTree = true; this.render(); });
      li.append(row);
      const children = childrenOf(node);
      if (children) {
        const group = make('ul');
        group.setAttribute('role', 'group');
        children.forEach((c, k) => group.append(item(c, [...path, k], kind === 'parallel' ? `branch ${k + 1}` : kind === 'split' ? `${SIDE_NAMES[k] ?? 'extra'} side` : null)));
        li.append(group);
        li.setAttribute('aria-expanded', 'true');
      }
      return li;
    };
    this.tree.replaceChildren(item(chain.tree, [], null));
  }

  /** Offers the places a clicked effect can go: a split's sides too, an empty one first, while one is selected. */
  renderPlaces() {
    const { node, name, path } = this.selection();
    const isSplit = nodeKind(node) === 'split';
    const dry = isSplit ? node.split.findIndex(isEmptyBlock) : -1;
    const now = `${this.index} ${name} ${isSplit} ${dry}`;
    if (now !== this.sideFor) {
      this.sideFor = now;
      this.addSide = dry < 0 ? null : dry === 0 ? 'left' : 'right';
    }
    this.placesFor.textContent = `Where a clicked effect goes, by ${path.length || nodeKind(node) !== 'series' ? `${this.label(node)}${path.length && this.label(node) !== name ? ` (${name})` : ''}` : 'the whole chain'}:`;
    for (const [value, { label, input }] of this.placeInputs) {
      label.hidden = !isSplit && (value === 'left' || value === 'right');
      input.checked = value === (this.addSide ?? this.addPlace);
    }
  }

  renderPalette() {
    this.renderPlaces();
    const focused = focusedKey(this.palette);
    const keys = this.host.typeKeys();
    const types = this.host.catalogue.types;
    /** @param {string} key */
    const item = (key) => {
      const name = key === SPLIT_ITEM ? 'Split (left and right)' : types.get(key)?.name ?? key;
      const b = button(`⠿ ${name}`, () => { if (!this.drag) this.addType(key); }, `Add ${name}`);
      b.className = 'palette-item';
      b.dataset.focus = key;
      b.addEventListener('pointerdown', (e) => this.pointerDown(e, null, key, b));
      return b;
    };
    this.palette.replaceChildren(item(SPLIT_ITEM), ...(keys.length ? keys.map(item) : [make('p', 'Connect to a pedal to add its effect types.', 'hint')]));
    refocus(this.palette, focused);
  }

  /** @param {Record<string, any>} chain @param {NodePath} path @param {Record<string, any>} node */
  renderSettings(chain, path, node) {
    const settings = blockSettings(chain, path);
    const split = splitSettings(chain, path);
    const any = settings !== null || split !== null;
    this.settingsHead.textContent = split ? 'Split settings' : 'Parallel block settings';
    this.settingsHint.textContent = split
      ? 'Each side runs in mono, and its level is applied before any mix. Mix to mono puts the average of the two sides on both channels, so what follows gets the same signal on each. With one output plugged in, the pedal mixes both sides anyway, and so does the amp build.'
      : 'The dry level is how much of the block’s input is added to its branches’ outputs.';
    this.settingsHead.hidden = !any;
    this.settingsHint.hidden = !any;
    this.settingsBox.hidden = !any;
    if (!any) { this.settingsBox.replaceChildren(); return; }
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
    /** @param {string} text @param {number} id @param {boolean} on */
    const tick = (text, id, on) => {
      const label = make('label');
      const check = /** @type {HTMLInputElement} */ (make('input'));
      check.type = 'checkbox';
      check.checked = on;
      check.dataset.setting = String(id);
      check.addEventListener('change', () => this.changeSetting(id, check.checked ? 1 : 0, text));
      label.append(check, ` ${text}`);
      return label;
    };
    const rows = [];
    if (split) {
      const box = make('div', undefined, 'entry-fields');
      box.append(...split.levels.map((v, k) => number(`${SIDE_NAMES[k]} level`, BlockSetting.BRANCH_GAIN + k, v, BlockSettingRange.branchGain)),
        tick('Mix to mono', BlockSetting.MIX_TO_MONO, split.mixToMono));
      rows.push(box);
    }
    if (settings) rows.push(number('Dry level', BlockSetting.DRY_LEVEL, settings.dryLevel, BlockSettingRange.dryLevel));
    settings?.branches.forEach((b, k) => {
      const child = node.parallel[k];
      const box = make('div', undefined, 'entry-fields');
      box.append(make('span', `Branch ${k + 1}, ${child.as ?? this.label(child)}:`));
      box.append(number(`Branch ${k + 1} gain`, BlockSetting.BRANCH_GAIN + k, b.gain, BlockSettingRange.branchGain));
      box.append(tick(`Branch ${k + 1} wet only`, BlockSetting.WET_ONLY + k, b.wetOnly));
      rows.push(box);
    });
    this.settingsBox.replaceChildren(...rows);
    if (focusId) /** @type {HTMLElement | null} */ (this.settingsBox.querySelector(`[data-setting="${focusId}"]`))?.focus();
  }
}
