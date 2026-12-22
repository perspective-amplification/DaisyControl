// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { shownName } from '../model/sounds.js';
import { askConfirm } from './dialog.js';

/** @typedef {import('../model/session.js').PedalSession} PedalSession */
/** @typedef {import('../model/sounds.js').SoundStore} SoundStore */

/**
 * The pedal's sounds as a list to choose from, numbered as on the pedal. Until
 * the list is read, and for a position it does not have, the number alone.
 * @param {import('../model/sounds.js').Sound[] | null} sounds
 * @param {import('../link/messages.js').EffectListEntry[]} effects
 * @param {number} count How many the pedal says it has
 */
export function soundOptions(sounds, effects, count) {
  return Array.from({ length: count }, (_, i) => {
    const s = sounds?.[i];
    return s ? `${i + 1}. ${shownName(s, effects)}` : `Sound ${i + 1}`;
  });
}

/**
 * Plays a sound the user chose, asking first if that loses unsaved edits.
 * @param {PedalSession} session @param {SoundStore} store
 * @param {number} index Position on the pedal, from 0
 * @returns {Promise<void>}
 */
export async function playSound(session, store, index) {
  const st = session.state;
  if (st?.edited) {
    const answer = await askConfirm({
      title: 'Lose the unsaved edits?',
      lines: [`Sound ${st.soundIndex + 1} has edits that are not saved. Playing another sound loses them, as on the pedal.`],
      confirmLabel: `Play sound ${index + 1}`,
    });
    if (!answer) return;
  }
  await store.select(index);
}

/** The Pedal tab's list of sounds: shows the one playing, and plays the one chosen. */
export class SoundPicker {
  /** @param {HTMLSelectElement} select @param {SoundStore} store @param {PedalSession} session */
  constructor(select, store, session) {
    this.select = select;
    this.store = store;
    this.session = session;
    select.addEventListener('change', () => { void this.choose(); });
    store.on('change', () => this.render());
    session.on('change', ({ what }) => {
      if (what === 'state' || what === 'live' || what === 'effects') this.render();
    });
    this.render();
  }

  async choose() {
    await playSound(this.session, this.store, Number(this.select.value));
    // Back to what the pedal plays, if it was refused or cancelled.
    this.render();
  }

  render() {
    const { select, store, session } = this;
    const st = session.state;
    const names = soundOptions(store.sounds, store.effects, st?.soundCount ?? 0);
    // Rebuilding would close the list while it is open.
    if (names.length !== select.options.length || names.some((n, i) => select.options[i].text !== n)) {
      select.replaceChildren(...names.map((n, i) => new Option(n, String(i))));
    }
    select.value = st ? String(st.soundIndex) : '';
    select.disabled = !store.canAct;
  }
}
