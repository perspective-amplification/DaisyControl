// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/** @typedef {import('../model/connection.js').ConnectionState} ConnectionState */

/**
 * The status line for a connection state.
 * @param {ConnectionState} state
 * @param {string | null} kind 'serial' or 'demo'
 */
export function statusText(state, kind) {
  const what = kind === 'demo' ? 'the demo pedal' : 'the pedal';
  switch (state) {
    case 'disconnected': return 'Not connected.';
    case 'connecting': return `Connecting to ${what}…`;
    case 'connected': return `Connected to ${what}.`;
    case 'unresponsive': return `Connected to ${what}, but it is not answering.`;
    case 'lost': return 'Connection lost.';
    default: return '';
  }
}

/**
 * The short status at the end of the tab bar, seen on every tab; the
 * Pedal tab has the full line.
 * @param {ConnectionState} state
 * @param {string | null} kind 'serial' or 'demo'
 */
export function shortStatus(state, kind) {
  switch (state) {
    case 'disconnected': return 'Not connected';
    case 'connecting': return 'Connecting…';
    case 'connected': return kind === 'demo' ? 'Demo pedal' : 'Connected';
    case 'unresponsive': return 'Not answering';
    case 'lost': return 'Connection lost';
    default: return '';
  }
}

/**
 * Which buttons are usable in each state.
 * @param {ConnectionState} state
 * @param {boolean} serialAvailable
 */
export function buttonStates(state, serialAvailable) {
  const idle = state === 'disconnected' || state === 'lost';
  return {
    connect: serialAvailable && idle,
    choosePort: serialAvailable && idle,
    demo: idle,
    // While connecting, Disconnect cancels the wait for the pedal.
    disconnect: state !== 'disconnected',
  };
}

/**
 * @typedef {object} ConnectPanelElements
 * @property {HTMLElement} status
 * @property {HTMLElement} message
 * @property {HTMLElement} demoBanner
 * @property {HTMLButtonElement} connect
 * @property {HTMLButtonElement} choosePort
 * @property {HTMLButtonElement} demo
 * @property {HTMLButtonElement} disconnect
 */

/**
 * Shows a connection state in the panel.
 * @param {ConnectPanelElements} els
 * @param {{ state: ConnectionState, message: string | null, kind: string | null }} conn
 * @param {boolean} serialAvailable
 */
export function updateConnectPanel(els, conn, serialAvailable) {
  els.status.textContent = statusText(conn.state, conn.kind);
  els.message.textContent = conn.message ?? '';
  els.message.hidden = !conn.message;
  els.demoBanner.hidden = !(conn.kind === 'demo' && conn.state !== 'disconnected');
  const b = buttonStates(conn.state, serialAvailable);
  els.connect.disabled = !b.connect;
  els.choosePort.disabled = !b.choosePort;
  els.demo.disabled = !b.demo;
  els.disconnect.disabled = !b.disconnect;
}
