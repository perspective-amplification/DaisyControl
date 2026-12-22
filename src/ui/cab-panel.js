// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { CAB_IR_RATE } from '../link/protocol.js';
import { cabIrName, cabIrNameProblem, channelName, msText, prepareCabIr, preparedText } from '../model/cab-ir.js';
import { MAX_WAV_BYTES, WavError, readWav } from '../model/wav.js';
import { askConfirm } from './dialog.js';
import { button, focusedKey, make, refocus } from './dom.js';

/** @typedef {import('../model/cab-irs.js').CabIrStore} CabIrStore */
/** @typedef {import('../model/cab-irs.js').CabSlot} CabSlot */

/**
 * @typedef {object} CabPanelElements
 * @property {HTMLElement} section
 * @property {HTMLElement} build What this build does with them
 * @property {HTMLElement} playing
 * @property {HTMLButtonElement} filters
 * @property {HTMLElement} note
 * @property {HTMLElement} message
 * @property {HTMLTableSectionElement} rows
 * @property {HTMLInputElement} file
 */

/**
 * What the cab is playing through, in words.
 * @param {number | null} chosen The Cab setting
 * @param {CabSlot[]} slots
 */
export function playingText(chosen, slots) {
  if (chosen === null) return '';
  const slot = chosen > 0 ? slots[chosen - 1] : null;
  if (!slot) return 'The cab is playing through its filters.';
  if (!slot.samples) return `Slot ${chosen} is chosen but empty, so the cab is playing through its filters.`;
  return `The cab is playing through “${slot.name}” (slot ${chosen}).`;
}

/** @param {CabSlot} slot */
export function lengthText(slot) {
  return slot.samples ? msText(slot.samples / CAB_IR_RATE) : '';
}

/**
 * The Cab impulse responses section: what each slot holds, loading a .wav file
 * into one, deleting one, and choosing which the cab plays. Loading and
 * deleting ask first.
 */
export class CabPanel {
  /** @param {CabPanelElements} els @param {CabIrStore} store */
  constructor(els, store) {
    this.els = els;
    this.store = store;
    /** The slot the file chooser was opened for. */
    this.slot = 0;
    els.filters.addEventListener('click', () => store.use(null));
    els.file.addEventListener('change', () => void this.chooseFile());
    store.on('change', () => this.render());
    store.on('message', (m) => {
      els.message.textContent = m?.text ?? '';
      els.message.hidden = !m;
      els.message.classList.toggle('problem', m?.kind === 'problem');
    });
    this.render();
  }

  render() {
    const { els, store } = this;
    const { slots, chosen } = store;
    els.section.hidden = !slots;
    if (!slots) {
      els.rows.replaceChildren();
      return;
    }
    els.build.textContent = store.hasCab
      ? 'With an impulse response, Cab level still works; Cab rolloff and Cab presence belong to the filters and do nothing.'
      : 'This is the stereo build, which has no cab simulator: it keeps impulse responses for the amp build but does not play them.';
    els.playing.textContent = playingText(chosen, slots);
    els.playing.hidden = chosen === null;
    els.filters.hidden = chosen === null;
    els.filters.disabled = !store.settings.canEdit || chosen === 0;
    const note = store.busy ? null : store.note;
    els.note.textContent = note ?? '';
    els.note.hidden = !note;

    const focus = focusedKey(els.rows);
    els.rows.replaceChildren(...slots.map((slot, i) => this.row(slot, i, chosen)));
    refocus(els.rows, focus);
  }

  /** @param {CabSlot} slot @param {number} i @param {number | null} chosen */
  row(slot, i, chosen) {
    const { store } = this;
    const row = make('tr');
    const head = make('th', String(i + 1));
    head.setAttribute('scope', 'row');
    const actions = make('td');
    const box = make('div', undefined, 'buttons');
    /** @param {string} key @param {string} text @param {string} label @param {boolean} on @param {() => void} action */
    const add = (key, text, label, on, action) => {
      const b = button(text, action, label);
      b.dataset.focus = `${key}-${i}`;
      b.disabled = !on;
      box.append(b);
    };
    if (chosen !== null && slot.samples) {
      add('use', chosen === i + 1 ? 'In use' : 'Use', `Use slot ${i + 1}, ${slot.name}`, store.settings.canEdit && chosen !== i + 1, () => store.use(i));
    }
    add('load', slot.samples ? 'Replace…' : 'Load…', `${slot.samples ? 'Replace' : 'Load a .wav file into'} slot ${i + 1}`, store.canChange, () => {
      this.slot = i;
      this.els.file.click();
    });
    if (slot.samples) add('delete', 'Delete…', `Delete slot ${i + 1}, ${slot.name}`, store.canChange, () => void this.remove(i));
    actions.append(box);
    const name = make('td', slot.samples ? slot.name : 'Empty');
    if (slot.samples) name.append(' ', make('span', lengthText(slot), 'hint'));
    row.append(head, name, actions);
    return row;
  }

  async chooseFile() {
    const { els, store, slot } = this;
    const file = els.file.files?.[0];
    els.file.value = '';
    if (!file) return;
    store.message(null);
    let wav;
    try {
      if (file.size > MAX_WAV_BYTES) throw new WavError('The file is too large to be a cabinet impulse response.');
      wav = readWav(new Uint8Array(await file.arrayBuffer()));
    } catch (err) {
      store.message(err instanceof WavError ? `${file.name}: ${err.message}` : `Could not read ${file.name}: ${/** @type {Error} */ (err).message}`);
      return;
    }
    const name = cabIrName(file.name.replace(/\.wave?$/i, '')) || 'Cab';
    // Each channel, so a silent one is not offered
    const usable = wav.channels
      .map((_, channel) => ({ channel, prepared: prepareCabIr(wav, channel, { name, maxSamples: store.maxSamples }) }))
      .filter((c) => c.prepared !== null);
    if (!usable.length) {
      store.message(`${file.name}: the file is silent.`);
      return;
    }
    const old = store.slots?.[slot];
    const answer = await askConfirm({
      title: `Load an impulse response into slot ${slot + 1}?`,
      lines: [
        preparedText(wav, /** @type {import('../model/cab-ir.js').PreparedIr} */ (usable[0].prepared)),
        ...(old?.samples ? [`It replaces “${old.name}”, which the pedal cannot send back: load its file again if you want it back.`] : []),
        'The pedal passes audio through dry for a moment while it stores it.',
      ],
      input: { label: 'Name', value: name, problem: cabIrNameProblem },
      choice: usable.length > 1
        ? { label: 'Channel', options: usable.map((c) => ({ value: String(c.channel), label: channelName(c.channel, wav.channels.length) })) }
        : undefined,
      confirmLabel: 'Load into the pedal',
    });
    if (!answer) return;
    const picked = usable.find((c) => String(c.channel) === answer.choice) ?? usable[0];
    const { ir } = /** @type {import('../model/cab-ir.js').PreparedIr} */ (picked.prepared);
    await store.store(slot, { ...ir, name: cabIrName(answer.value) });
  }

  /** @param {number} i */
  async remove(i) {
    const { store } = this;
    const slot = store.slots?.[i];
    if (!slot) return;
    const answer = await askConfirm({
      title: `Delete “${slot.name}”?`,
      lines: [
        `Empties slot ${i + 1}. The pedal cannot send it back: load its file again if you want it back.`,
        ...(store.chosen === i + 1 ? ['The cab is playing through it, and goes back to its filters.'] : []),
      ],
      confirmLabel: 'Delete',
    });
    if (answer) await store.remove(i);
  }
}
