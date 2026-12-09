// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { Connection } from './model/connection.js';
import { WebSerialTransport, knownPorts, requestPort, webSerial } from './transport/web-serial.js';
import { createDemoLink } from './fake/demo.js';
import { checkSupport, showSupport } from './ui/support.js';
import { updateConnectPanel } from './ui/connect-panel.js';
import { renderInfo } from './ui/info-panel.js';
import { LogPanel } from './ui/log-panel.js';
import { LogLevel } from './link/protocol.js';

/**
 * Entry point: wires the page to the connection. Connecting needs a click
 * (Web Serial requires a user gesture); nothing is sent on page load. The only
 * automatic action is reconnecting, with HELLO and the log level, when a port
 * the user already chose comes back after being lost.
 */

/** @param {string} id */
function el(id) {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing element #${id}`);
  return e;
}

function main() {
  const checks = checkSupport(window);
  showSupport(el('support-summary'), el('support-list'), checks);
  const serial = webSerial();
  const serialAvailable = serial !== null && window.isSecureContext;

  const conn = new Connection();
  const logPanel = new LogPanel(el('log-list'));
  const panel = {
    status: el('connection-status'),
    message: el('connection-message'),
    demoBanner: el('demo-banner'),
    connect: /** @type {HTMLButtonElement} */ (el('connect')),
    choosePort: /** @type {HTMLButtonElement} */ (el('choose-port')),
    demo: /** @type {HTMLButtonElement} */ (el('demo')),
    disconnect: /** @type {HTMLButtonElement} */ (el('disconnect')),
  };
  const firmwareInfo = el('firmware-info');
  const firmwareEmpty = el('firmware-empty');
  const logLevel = /** @type {HTMLSelectElement} */ (el('log-level'));

  const refresh = () => updateConnectPanel(panel, conn, serialAvailable);
  refresh();

  conn.on('state', ({ state }) => {
    if (state === 'disconnected') {
      renderInfo(firmwareInfo, null);
      firmwareEmpty.hidden = false;
    }
    refresh();
  });
  conn.on('info', (info) => {
    renderInfo(firmwareInfo, info);
    firmwareEmpty.hidden = true;
  });
  conn.on('log', (entry) => logPanel.add(entry));

  /**
   * @param {import('./transport/web-serial.js').SerialPortLike} port
   * @param {number} [patienceMs] How long to wait for the pedal to answer
   */
  const connectTo = (port, patienceMs) =>
    conn.connect(() => ({ transport: new WebSerialTransport(port) }), 'serial', { patienceMs })
      .catch(() => { /* reported through the state and the log */ });

  const choose = async () => {
    if (!serial) return;
    let port;
    try {
      port = await requestPort(serial);
    } catch (err) {
      // NotFoundError: the user closed the chooser without picking a port.
      if (/** @type {Error} */ (err).name !== 'NotFoundError') {
        logPanel.add({ source: 'app', level: LogLevel.ERROR, time: null, dropped: 0, text: `Could not choose a port: ${/** @type {Error} */ (err).message}` });
      }
      return;
    }
    await connectTo(port);
  };

  panel.connect.addEventListener('click', async () => {
    if (!serial) return;
    const ports = await knownPorts(serial);
    // Use the port the user already allowed, if there is exactly one.
    if (ports.length === 1) await connectTo(ports[0]);
    else await choose();
  });
  panel.choosePort.addEventListener('click', choose);
  panel.demo.addEventListener('click', () => {
    conn.connect(() => createDemoLink(), 'demo').catch(() => {});
  });
  panel.disconnect.addEventListener('click', () => { void conn.disconnect(); });

  logLevel.value = String(conn.logLevel);
  logLevel.addEventListener('change', () => { void conn.setLogLevel(Number(logLevel.value)); });
  el('log-clear').addEventListener('click', () => logPanel.clear());

  // A port the user chose came back (plugged in again, or the pedal restarted).
  const events = /** @type {EventTarget | null} */ (/** @type {unknown} */ (serial));
  events?.addEventListener('connect', (event) => {
    if (conn.state !== 'lost' || conn.kind !== 'serial') return;
    const port = /** @type {import('./transport/web-serial.js').SerialPortLike} */ (/** @type {unknown} */ (event.target));
    // The pedal has only just started, so give it longer to answer.
    void connectTo(port, 10000);
  });
}

main();
