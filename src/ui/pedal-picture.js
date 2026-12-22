// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { knobText, pedalView } from '../model/pedal-view.js';

/** @typedef {import('../model/session.js').PedalSession} PedalSession */
/** @typedef {import('../model/pedal-view.js').PedalView} PedalView */
/** @typedef {import('../model/pedal-view.js').ViewParam} ViewParam */

/**
 * @typedef {object} PedalPictureElements
 * @property {HTMLElement} box Holds the picture; hidden when there is nothing to show
 * @property {(key: string) => string | null} rowId The Effect section's element ID for a parameter, if shown
 */

/**
 * "The pedal": a picture of the pedal's controls for the current sound,
 * laid out as DaisyPlatform's mechanical/Panel.dxf places them (K1 to K3
 * above K4 to K6, E1 and E2 below, the footswitch buttons Up, Dn, BP and TT
 * along the bottom). The drawing does not place the display, so it stands
 * beside the controls. Everything is text in lists, so a screen reader
 * reads "K1, Mix 0.54"; pedal-supplied text is set with textContent only.
 */
export class PedalPicture {
  /**
   * @param {PedalPictureElements} els
   * @param {PedalSession} session
   */
  constructor(els, session) {
    this.els = els;
    this.session = session;
    session.on('change', ({ what }) => {
      if (what === 'effect' || what === 'state' || what === 'live' || what === 'loading' || what === 'chain') this.render();
    });
    session.on('values', () => this.render(false));
    session.on('tuner', () => this.showTuner());
    this.render();
  }

  /** The view now, or null when there is no pedal with a panel. */
  view() {
    const s = this.session;
    const panel = s.panel;
    if (!panel || !s.live) return null;
    const effect = s.loadingIndex === null ? s.effect : null;
    return pedalView({ panel, effect, state: s.state, tuner: s.tuner, chain: s.chain?.record ?? null });
  }

  /**
   * Draws the picture. The notes below it hold links, so they are rebuilt
   * only when asked (not for each value), and focus on them stays.
   * @param {boolean} [all]
   */
  render(all = true) {
    const v = this.view();
    const box = this.els.box;
    box.hidden = !v;
    if (!v) return;
    let face = box.querySelector('.pedal-face');
    if (!face) {
      const h = document.createElement('h3');
      h.textContent = 'The pedal';
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = 'What the pedal’s controls do in this sound. It follows the pedal: E1’s selection, editing with E2, and knobs waiting to be picked up.';
      face = document.createElement('div');
      face.className = 'pedal-face';
      const notes = document.createElement('div');
      notes.className = 'pedal-notes';
      box.replaceChildren(h, hint, face, notes);
    }
    face.replaceChildren(this.controls(v), this.display(v));
    if (all) /** @type {HTMLElement} */ (box.querySelector('.pedal-notes')).replaceChildren(...this.notes(v));
  }

  /** Follows the tuner, up to 10 times a second, drawing only the display. */
  showTuner() {
    const v = this.view();
    const old = this.els.box.querySelector('.pedal-display');
    if (v?.tuner && old) old.replaceWith(this.display(v));
  }

  /** @param {PedalView} v */
  controls(v) {
    const side = document.createElement('div');
    side.className = 'pedal-controls';

    const knobs = list('Knobs', 'pedal-knobs');
    for (const k of v.knobs) {
      const li = document.createElement('li');
      li.className = `pedal-knob${k.params.length ? '' : ' unused'}${k.waiting ? ' waiting' : ''}`;
      li.setAttribute('aria-label', knobText(k));
      const dial = document.createElement('span');
      dial.className = 'dial';
      dial.setAttribute('aria-hidden', 'true');
      dial.textContent = k.label;
      const what = document.createElement('span');
      what.className = 'what';
      what.setAttribute('aria-hidden', 'true');
      what.textContent = k.params.length ? k.params.map((p) => `${p.name} ${p.value}`).join(' · ') : '—';
      li.append(dial, what);
      if (k.waiting) {
        const w = document.createElement('span');
        w.className = 'waiting-note';
        w.setAttribute('aria-hidden', 'true');
        w.textContent = 'Waiting for pickup';
        li.append(w);
      }
      knobs.append(li);
    }

    const encoders = list('Encoders', 'pedal-encoders');
    for (const e of v.encoders) {
      const li = document.createElement('li');
      li.className = 'pedal-encoder';
      const dial = document.createElement('span');
      dial.className = 'dial';
      dial.textContent = e.label;
      const what = document.createElement('span');
      what.className = 'what';
      what.textContent = `Turn: ${e.turn ?? '—'}. Push: ${e.press}.`;
      li.append(dial, what);
      encoders.append(li);
    }

    const switches = list('Footswitch buttons', 'pedal-switches');
    for (const f of v.footswitches) {
      const li = document.createElement('li');
      li.className = `pedal-switch${f.lit ? ' lit' : ''}`;
      const name = document.createElement('span');
      name.className = 'switch-name';
      name.textContent = f.short ? `${f.short} (${f.label})` : f.label;
      const what = document.createElement('span');
      what.className = 'what';
      what.textContent = `${f.press}${f.pressOn ? ' (on)' : ''}${f.hold ? `; hold: ${f.hold}${f.holdOn ? ' (on)' : ''}` : ''}`;
      li.append(name, what);
      switches.append(li);
    }

    side.append(knobs, encoders, switches);
    return side;
  }

  /**
   * The display: the title, a line per parameter row in the view, a scroll
   * bar when there are rows past it (version 17), and the status line. The
   * tuner takes the whole screen, as on the pedal.
   * @param {PedalView} v
   */
  display(v) {
    const box = document.createElement('div');
    box.className = 'pedal-display';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'The pedal’s display');
    if (v.tuner) {
      box.classList.add('tuner');
      box.append(...tunerParts(v.tuner));
      return box;
    }
    const title = document.createElement('p');
    title.className = 'display-title';
    title.textContent = v.playing ? `${v.title}${v.edited ? ' *' : ''}` : 'No sound to show';
    const rows = document.createElement('ol');
    rows.className = 'display-rows';
    rows.setAttribute('aria-label', 'Parameter rows');
    const byRow = new Map(v.rows.map((r) => [r.row, r]));
    for (let i = v.firstRow; i < v.firstRow + v.displayRows; i++) {
      const li = document.createElement('li');
      const r = byRow.get(i);
      if (!r) {
        li.className = 'empty';
        li.setAttribute('aria-label', `Row ${i + 1}, empty`);
      } else {
        li.className = `${r.selected ? 'selected' : ''}${r.editing ? ' editing' : ''}`.trim();
        const name = document.createElement('span');
        name.textContent = r.param.displayName;
        const value = document.createElement('span');
        value.className = 'value';
        value.textContent = r.param.value;
        li.append(name, value);
        if (r.selected) {
          const sel = document.createElement('span');
          sel.className = 'visually-hidden';
          sel.textContent = r.editing ? ' (selected, being edited with E2)' : ' (selected with E1)';
          li.append(sel);
        }
      }
      rows.append(li);
    }
    const view = document.createElement('div');
    view.className = 'display-view';
    view.append(rows);
    if (v.scroll) {
      const { first, visible, total } = v.scroll;
      rows.setAttribute('aria-label', `Parameter rows ${first + 1} to ${first + visible} of ${total}`);
      const bar = document.createElement('div');
      bar.className = 'display-scroll';
      bar.setAttribute('aria-hidden', 'true');
      const thumb = document.createElement('div');
      thumb.className = 'display-scroll-thumb';
      thumb.style.top = `${(100 * first) / total}%`;
      thumb.style.height = `${(100 * visible) / total}%`;
      bar.append(thumb);
      view.append(bar);
    }
    const status = document.createElement('p');
    status.className = 'display-status';
    const on = v.status.filter(Boolean);
    status.setAttribute('aria-label', on.length ? `Status: ${on.join(', ')}` : 'Status line, empty');
    status.setAttribute('role', 'group');
    status.append(...v.status.map((text) => {
      const span = document.createElement('span');
      span.textContent = text;
      return span;
    }));
    box.append(title, view, status);
    return box;
  }

  /** What the picture leaves out, with links to the rows below. @param {PedalView} v */
  notes(v) {
    /** @type {HTMLElement[]} */
    const out = [];
    const line = (/** @type {string} */ text, /** @type {ViewParam[]} */ params) => {
      if (!params.length) return;
      const p = document.createElement('p');
      p.append(text);
      params.forEach((x, i) => {
        if (i) p.append(', ');
        const id = this.els.rowId(x.key);
        if (id) {
          const a = document.createElement('a');
          a.href = `#${id}`;
          a.textContent = `${x.name} (${x.value})`;
          p.append(a);
        } else {
          p.append(`${x.name} (${x.value})`);
        }
      });
      out.push(p);
    };
    line('On rows E1 scrolls to: ', v.offView);
    line('On the expression pedal (EP): ', v.expression);
    line('Only this app reaches: ', v.offPanel);
    if (v.innerCount) {
      const p = document.createElement('p');
      p.textContent = `The chain’s blocks and effects have ${v.innerCount} more parameter${v.innerCount === 1 ? '' : 's'} that only this app reaches; they are below.`;
      out.push(p);
    }
    return out;
  }
}

/**
 * The tuner's screen: the note, a bar either side of the centre line, and
 * the reference, laid out as the pedal's; the cents and frequency are the
 * app's own addition.
 * @param {import('../model/functions.js').TunerView} t
 */
function tunerParts(t) {
  const line = (/** @type {string} */ className, /** @type {string} */ text) => {
    const p = document.createElement('p');
    p.className = className;
    p.textContent = text;
    return p;
  };
  const meter = document.createElement('div');
  meter.className = 'tuner-meter';
  meter.setAttribute('aria-hidden', 'true');
  const bar = document.createElement('div');
  bar.className = `tuner-bar${t.sharp ? ' sharp' : ''}`;
  bar.style.left = `${50 + Math.min(0, t.offset) * 50}%`;
  bar.style.width = `${Math.abs(t.offset) * 50}%`;
  const centre = document.createElement('div');
  centre.className = 'tuner-centre';
  meter.append(bar, centre);
  return [line('tuner-title', 'Tuner'), line('tuner-note', t.note), meter, line('tuner-detail', t.detail), line('tuner-reference', t.reference)];
}

/** @param {string} label @param {string} className */
function list(label, className) {
  const ul = document.createElement('ul');
  ul.className = className;
  ul.setAttribute('aria-label', label);
  return ul;
}
