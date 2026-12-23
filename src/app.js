// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { Connection } from './model/connection.js';
import { PedalSession } from './model/session.js';
import { SoundStore } from './model/sounds.js';
import { SettingsStore } from './model/settings.js';
import { CabIrStore } from './model/cab-irs.js';
import { ConfigurationStore } from './model/configuration.js';
import { WebSerialTransport, knownPorts, requestPort, webSerial } from './transport/web-serial.js';
import { PEDAL_USB, WebUsbTransport, knownPedalDevices, requestPedalDevice, webUsb } from './transport/web-usb.js';
import { createDemoLink, demoControls, demoFirmware } from './fake/demo.js';
import { EffectPanel } from './ui/effect-panel.js';
import { PedalPicture } from './ui/pedal-picture.js';
import { rememberPanel } from './model/chain-panel.js';
import { SoundPicker } from './ui/sound-picker.js';
import { SoundsPanel } from './ui/sounds-panel.js';
import { SettingsPanel } from './ui/settings-panel.js';
import { CabPanel } from './ui/cab-panel.js';
import { ConfigurationPanel } from './ui/configuration-panel.js';
import { ConfigEditor } from './ui/config-editor.js';
import { TypeCatalogue } from './model/type-catalogue.js';
import { describeType } from './link/paging.js';
import { Updater } from './model/updater.js';
import { FirmwarePanel } from './ui/firmware-panel.js';
import { webUsbDfu } from './firmware/dfu.js';
import { createFakeDfu } from './fake/fake-dfu.js';
import { startAppUpdate } from './ui/app-update.js';
import { startTheme } from './ui/theme.js';
import { LINK_KEY, browserReport, checkSupport, chooseLink, connectNote, linkText, osFamily, showSupport, storedLinkChoice } from './ui/support.js';
import { shortStatus, updateConnectPanel } from './ui/connect-panel.js';
import { Tabs, unseenText } from './ui/tabs.js';
import { renderInfo } from './ui/info-panel.js';
import { LogPanel } from './ui/log-panel.js';
import { LogLevel } from './link/protocol.js';
import { APP_NAME, APP_VERSION } from './version.js';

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
  el('support-browser').textContent = browserReport(window) || 'Nothing.';
  el('support-app').textContent = `${APP_NAME} ${APP_VERSION}`;
  el('app-version').textContent = `${APP_NAME} ${APP_VERSION}`;
  // The Windows driver help applies only to Windows (and is kept if unsure).
  const os = osFamily(window);
  el('driver-help').hidden = os !== 'windows' && os !== 'unknown';
  const serial = webSerial();
  const usb = webUsb();
  // Web Serial on a computer, WebUSB on Android (support.js chooseLink)
  const linkChoice = storedLinkChoice(safeStorage());
  const link = chooseLink({ secure: window.isSecureContext, hasSerial: serial !== null, hasUsb: usb !== null, os, choice: linkChoice });
  const serialAvailable = link !== null;
  el('support-link').textContent = linkText(link, linkChoice);
  const linkSelect = /** @type {HTMLSelectElement} */ (el('link-choice'));
  linkSelect.value = linkChoice;
  linkSelect.addEventListener('change', () => {
    // Connect's wiring is set up once, so the page reloads to use the choice;
    // only when not connected, so a connection is never dropped by surprise.
    const busy = conn.state !== 'disconnected' && conn.state !== 'lost' && conn.kind !== 'demo';
    if (busy) {
      linkSelect.value = linkChoice;
      addLog({ source: 'app', level: LogLevel.WARN, time: null, dropped: 0, text: 'Disconnect from the pedal before changing Connect with.' });
      return;
    }
    try { safeStorage()?.setItem(LINK_KEY, linkSelect.value); } catch { /* refused */ }
    window.location.reload();
  });
  // In the Pedal section, so a browser that cannot connect says so where Connect is.
  const supportNote = el('support-note');
  const note = connectNote(window.isSecureContext, link, os);
  supportNote.hidden = note === null;
  supportNote.textContent = note ?? '';

  const conn = new Connection();
  const session = new PedalSession(conn);
  const tabs = new Tabs({ bar: el('tabs'), location: window.location, history: window.history, window });
  const logPanel = new LogPanel(el('log-list'));
  // New warnings and errors are counted on the Log tab while another is open.
  const unseen = el('log-unseen');
  let unseenCount = 0;
  const showUnseen = () => {
    unseen.hidden = unseenCount === 0;
    const count = document.createElement('span');
    count.setAttribute('aria-hidden', 'true');
    count.textContent = unseenText(unseenCount);
    const words = document.createElement('span');
    words.className = 'visually-hidden';
    words.textContent = unseenCount === 1 ? ', 1 new warning or error' : `, ${unseenCount} new warnings or errors`;
    unseen.replaceChildren(...(unseenCount ? [count, words] : []));
  };
  /** @param {import('./model/connection.js').LogEntry} entry */
  const addLog = (entry) => {
    logPanel.add(entry);
    if (entry.level <= LogLevel.WARNING && tabs.current !== 'log') {
      unseenCount++;
      showUnseen();
    }
  };
  tabs.onOpen((id) => {
    if (id === 'log' && unseenCount) {
      unseenCount = 0;
      showUnseen();
    }
  });
  addLog({ source: 'app', level: LogLevel.INFO, time: null, dropped: 0, text: `${APP_NAME} ${APP_VERSION}.` });
  new EffectPanel({
    section: el('effect-section'),
    mode: el('pedal-mode'),
    note: el('effect-note'),
    message: el('effect-message'),
    bypass: /** @type {HTMLButtonElement} */ (el('bypass')),
    tuner: /** @type {HTMLButtonElement} */ (el('tuner')),
    metronome: /** @type {HTMLButtonElement} */ (el('metronome')),
    volume: /** @type {HTMLButtonElement} */ (el('expression-volume')),
    functions: el('function-notes'),
    chain: el('effect-chain'),
    tree: el('effect-tree'),
  }, session);
  new PedalPicture({
    box: el('pedal-picture'),
    // The Effect section's control for a parameter, as effect-panel.js names it.
    rowId: (key) => {
      const index = session.effect?.index;
      const id = index === undefined ? '' : `param-${index}-${key.replace(':', '-')}`;
      return id && document.getElementById(id) ? id : null;
    },
  }, session);
  const sounds = new SoundStore(conn, session);
  new SoundPicker(/** @type {HTMLSelectElement} */ (el('pedal-sound')), sounds, session);
  new SoundsPanel({
    section: el('sounds-section'),
    status: el('sounds-status'),
    message: el('sounds-message'),
    draft: el('sounds-draft'),
    draftText: el('sounds-draft-text'),
    rows: /** @type {HTMLTableSectionElement} */ (el('sound-rows')),
    save: /** @type {HTMLButtonElement} */ (el('sounds-save')),
    add: /** @type {HTMLButtonElement} */ (el('sounds-add')),
    full: el('sounds-full'),
    refresh: /** @type {HTMLButtonElement} */ (el('sounds-refresh')),
    backup: /** @type {HTMLButtonElement} */ (el('sounds-backup')),
    restore: /** @type {HTMLButtonElement} */ (el('sounds-restore')),
    file: /** @type {HTMLInputElement} */ (el('sounds-file')),
    write: /** @type {HTMLButtonElement} */ (el('sounds-write')),
    discard: /** @type {HTMLButtonElement} */ (el('sounds-discard')),
  }, sounds, session, conn);
  const settings = new SettingsStore(conn, session);
  new SettingsPanel({
    section: el('settings-section'),
    note: el('settings-note'),
    message: el('settings-message'),
    list: el('settings-list'),
  }, settings);

  const cabIrs = new CabIrStore(conn, session, settings);
  new CabPanel({
    section: el('cab-section'),
    playing: el('cab-playing'),
    filters: /** @type {HTMLButtonElement} */ (el('cab-filters')),
    note: el('cab-note'),
    message: el('cab-message'),
    rows: /** @type {HTMLTableSectionElement} */ (el('cab-rows')),
    file: /** @type {HTMLInputElement} */ (el('cab-file')),
  }, cabIrs);
  cabIrs.on('change', () => tabs.setShown('cab', cabIrs.available));
  const configurationStore = new ConfigurationStore(conn, session, { simulated: (c) => c.kind === 'demo' });
  new ConfigurationPanel({
    section: el('configuration-section'),
    source: el('configuration-source'),
    status: el('configuration-status'),
    message: el('configuration-message'),
    download: /** @type {HTMLButtonElement} */ (el('configuration-download')),
    upload: /** @type {HTMLButtonElement} */ (el('configuration-upload')),
    file: /** @type {HTMLInputElement} */ (el('configuration-file')),
    restore: /** @type {HTMLButtonElement} */ (el('configuration-restore')),
    refresh: /** @type {HTMLButtonElement} */ (el('configuration-refresh')),
    limits: el('configuration-limits'),
    chains: el('configuration-chains'),
    types: el('configuration-types'),
  }, configurationStore, session);
  const catalogue = new TypeCatalogue((key) => {
    if (!conn.client) return Promise.reject(new Error('not connected'));
    return describeType(conn.client, key);
  });
  conn.on('info', (info) => catalogue.setFirmware(info));
  new ConfigEditor({
    section: el('editor-section'),
    source: el('editor-source'),
    outdated: { box: el('editor-outdated'), text: el('editor-outdated-text'), open: /** @type {HTMLButtonElement} */ (el('editor-outdated-open')) },
    status: el('editor-status'),
    chainView: el('editor-chain'),
    name: /** @type {HTMLInputElement} */ (el('editor-name')),
    entries: el('editor-entries'),
    addRows: [el('editor-add-top'), el('editor-add-bottom')],
    chainFile: /** @type {HTMLInputElement} */ (el('editor-chain-file')),
    undo: /** @type {HTMLButtonElement} */ (el('editor-undo')),
    redo: /** @type {HTMLButtonElement} */ (el('editor-redo')),
    saveJson: /** @type {HTMLButtonElement} */ (el('editor-save-json')),
    saveBin: /** @type {HTMLButtonElement} */ (el('editor-save-bin')),
    upload: /** @type {HTMLButtonElement} */ (el('editor-upload')),
    close: /** @type {HTMLButtonElement} */ (el('editor-close')),
    problems: el('editor-problems'),
    heap: el('editor-heap'),
    chains: el('editor-chains'),
    types: el('editor-types'),
    sounds: el('editor-sounds'),
    openRunning: /** @type {HTMLButtonElement} */ (el('editor-open-running')),
    openNew: /** @type {HTMLButtonElement} */ (el('editor-open-new')),
    openFile: /** @type {HTMLButtonElement} */ (el('editor-open-file')),
    file: /** @type {HTMLInputElement} */ (el('editor-file')),
    chainsTab: {
      section: el('chains-section'),
      source: el('chains-source'),
      outdated: { box: el('chains-outdated'), text: el('chains-outdated-text'), open: /** @type {HTMLButtonElement} */ (el('chains-outdated-open')) },
      openers: el('chains-openers'),
      openRunning: /** @type {HTMLButtonElement} */ (el('chains-open-running')),
      tools: el('chains-tools'),
      undo: /** @type {HTMLButtonElement} */ (el('chains-undo')),
      redo: /** @type {HTMLButtonElement} */ (el('chains-redo')),
      saveChain: /** @type {HTMLButtonElement} */ (el('chains-save-chain')),
      saveConfiguration: /** @type {HTMLButtonElement} */ (el('chains-save-json')),
      upload: /** @type {HTMLButtonElement} */ (el('chains-upload')),
      close: /** @type {HTMLButtonElement} */ (el('chains-close')),
      status: el('chains-status'),
      pick: el('chains-pick'),
      chain: /** @type {HTMLSelectElement} */ (el('chains-chain')),
      empty: el('chains-empty'),
      type: /** @type {HTMLSelectElement} */ (el('chains-type')),
      newChain: /** @type {HTMLButtonElement} */ (el('chains-new')),
      newHint: el('chains-new-hint'),
      add: el('chains-add'),
    },
  }, { store: configurationStore, session, conn, catalogue, storage: safeStorage(), tabs });

  const updater = new Updater(conn, {
    dfu: webUsbDfu,
    simulated: (c) => c.kind === 'demo',
    // Demo: a fake update-mode device that writes nothing, slowly enough to watch.
    simulatedDfu: createFakeDfu({ stepMs: 100 }),
    simulatedFirmwareName: 'DaisyFX',
    onSimulatedWrite: (version, platform) => {
      demoFirmware.version = version;
      demoFirmware.platform = platform;
    },
  });
  updater.on('log', (text) => addLog({ source: 'app', level: LogLevel.INFO, time: null, dropped: 0, text }));
  /** @param {string} id */
  const button = (id) => /** @type {HTMLButtonElement} */ (el(id));
  new FirmwarePanel({
    update: el('update-area'),
    platform: /** @type {HTMLSelectElement} */ (el('update-platform')),
    check: button('update-check'),
    chooseFile: button('update-choose-file'),
    file: /** @type {HTMLInputElement} */ (el('firmware-file')),
    releases: el('update-releases'),
    chosen: el('update-chosen'),
    start: button('update-start'),
    status: el('update-status'),
    progress: /** @type {HTMLProgressElement} */ (el('update-progress')),
    select: button('update-select'),
    stop: button('update-stop'),
    driver: /** @type {HTMLDetailsElement} */ (el('driver-help')),
    recovery: /** @type {HTMLDetailsElement} */ (el('recovery')),
    recoveryPlatform: /** @type {HTMLSelectElement} */ (el('recovery-platform')),
    recoveryCheck: button('recovery-check'),
    recoveryChooseFile: button('recovery-choose-file'),
    recoveryReleases: el('recovery-releases'),
    recoveryChosen: el('recovery-chosen'),
    recoveryStart: button('recovery-start'),
    recoverySelect: button('recovery-select'),
    recoveryStop: button('recovery-stop'),
    recoveryStatus: el('recovery-status'),
  }, updater, conn);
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

  // The short status in the tab bar, read out only while the Pedal tab, with
  // its own status line, is not open.
  const barStatus = el('bar-status');
  const liveBarStatus = () => barStatus.setAttribute('aria-live', tabs.current === 'pedal' ? 'off' : 'polite');
  liveBarStatus();
  tabs.onOpen(liveBarStatus);
  const refresh = () => {
    updateConnectPanel(panel, conn, serialAvailable);
    barStatus.textContent = shortStatus(conn.state, conn.kind);
  };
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
  conn.on('log', addLog);

  /**
   * @param {import('./transport/web-serial.js').SerialPortLike} port
   * @param {number} [patienceMs] How long to wait for the pedal to answer
   */
  const connectTo = (port, patienceMs) =>
    conn.connect(() => ({ transport: new WebSerialTransport(port) }), 'serial', { patienceMs })
      .catch(() => { /* reported through the state and the log */ });

  /**
   * A connection over WebUSB to the pedal chosen, or, when the pedal has
   * restarted (a new device object), to the one the user allowed.
   * @param {import('./transport/web-usb.js').UsbDeviceLike} chosen
   * @param {number} [patienceMs]
   */
  const connectToUsb = (chosen, patienceMs) =>
    conn.connect(async () => {
      if (!usb) throw new Error('This browser has no WebUSB.');
      const known = await knownPedalDevices(usb);
      const device = known.includes(chosen) ? chosen : known[0];
      if (!device) throw new Error('The pedal is not available. Plug it in, then use Choose device….');
      return { transport: new WebUsbTransport(device, usb) };
    }, 'serial', { patienceMs })
      .catch(() => { /* reported through the state and the log */ });

  const chooseUsb = async () => {
    if (!usb) return;
    let device;
    try {
      device = await requestPedalDevice(usb);
    } catch (err) {
      // NotFoundError: the user closed the chooser without picking a device.
      if (/** @type {Error} */ (err).name !== 'NotFoundError') {
        addLog({ source: 'app', level: LogLevel.ERROR, time: null, dropped: 0, text: `Could not choose a device: ${/** @type {Error} */ (err).message}` });
      }
      return;
    }
    await connectToUsb(device);
  };

  const choose = async () => {
    if (link === 'usb') return chooseUsb();
    if (!serial) return;
    let port;
    try {
      port = await requestPort(serial);
    } catch (err) {
      // NotFoundError: the user closed the chooser without picking a port.
      if (/** @type {Error} */ (err).name !== 'NotFoundError') {
        addLog({ source: 'app', level: LogLevel.ERROR, time: null, dropped: 0, text: `Could not choose a port: ${/** @type {Error} */ (err).message}` });
      }
      return;
    }
    await connectTo(port);
  };

  panel.connect.addEventListener('click', async () => {
    if (link === 'usb' && usb) {
      // Use the pedal the user already allowed, if there is exactly one.
      const devices = await knownPedalDevices(usb);
      if (devices.length === 1) await connectToUsb(devices[0]);
      else await chooseUsb();
      return;
    }
    if (!serial) return;
    const ports = await knownPorts(serial);
    // Use the port the user already allowed, if there is exactly one.
    if (ports.length === 1) await connectTo(ports[0]);
    else await choose();
  });
  panel.choosePort.addEventListener('click', () => { void choose(); });
  if (link === 'usb') panel.choosePort.textContent = 'Choose device…';
  /** Controls of the demo pedal, while connected to it. @type {ReturnType<typeof demoControls> | null} */
  let demo = null;
  const demoPanel = el('demo-controls');
  const showDemoPanel = () => { demoPanel.hidden = !(demo && conn.kind === 'demo' && conn.isConnected); };
  conn.on('state', showDemoPanel);
  // The chain editor shows the last real pedal's panel when none is connected.
  session.on('change', ({ what }) => {
    const p = session.panel;
    if (what === 'live' && p && conn.kind !== 'demo') rememberPanel(window.localStorage, p);
  });
  panel.demo.addEventListener('click', () => {
    /** The demo pedal, kept when it restarts so what it stored stays. @type {import('./fake/fake-pedal.js').FakePedal | undefined} */
    let fake;
    conn.connect(async () => {
      const link = await createDemoLink({ fake });
      fake = link.fake;
      demo = demoControls(link.fake);
      return link;
    }, 'demo').catch(() => {}).finally(showDemoPanel);
  });
  el('demo-knob-1').addEventListener('click', () => demo?.turnKnob(0));
  el('demo-knob-2').addEventListener('click', () => demo?.turnKnob(1));
  el('demo-e1-turn').addEventListener('click', () => demo?.turnE1());
  el('demo-e1-push').addEventListener('click', () => demo?.pushE1());
  el('demo-e2-turn').addEventListener('click', () => demo?.turnE2());
  el('demo-next').addEventListener('click', () => demo?.nextSound());
  el('demo-tuner').addEventListener('click', () => demo?.toggleTuner());
  el('demo-expression').addEventListener('click', () => demo?.toggleExpressionPedal());
  el('demo-menu').addEventListener('click', () => demo?.toggleSoundMenu());
  el('demo-save').addEventListener('click', () => demo?.saveOnPedal());
  el('demo-settings').addEventListener('click', () => demo?.toggleSettingsMenu());
  el('demo-build-fails').addEventListener('click', () => demo?.failNextBuild());
  el('demo-setting').addEventListener('click', () => demo?.changeSetting());
  panel.disconnect.addEventListener('click', () => { void conn.disconnect(); });

  logLevel.value = String(conn.logLevel);
  logLevel.addEventListener('change', () => { void conn.setLogLevel(Number(logLevel.value)); });
  el('log-clear').addEventListener('click', () => logPanel.clear());

  // A port the user chose came back (plugged in again, or the pedal restarted).
  const events = /** @type {EventTarget | null} */ (/** @type {unknown} */ (serial));
  events?.addEventListener('connect', (event) => {
    if (link !== 'serial' || conn.state !== 'lost' || conn.kind !== 'serial') return;
    const port = /** @type {import('./transport/web-serial.js').SerialPortLike} */ (/** @type {unknown} */ (event.target));
    // The pedal has only just started, so give it longer to answer.
    void connectTo(port, 10000);
  });
  // The same over WebUSB: the pedal, in its serial mode, came back
  usb?.addEventListener('connect', (event) => {
    if (link !== 'usb' || conn.state !== 'lost' || conn.kind !== 'serial') return;
    const d = event.device;
    if (d.vendorId !== PEDAL_USB.vendorId || d.productId !== PEDAL_USB.productId) return;
    void connectToUsb(d, 10000);
  });
}

startTheme(/** @type {HTMLSelectElement} */ (el('theme')), document.documentElement, safeStorage());
main();
startAppUpdate({
  box: el('app-update'),
  text: el('app-update-text'),
  reload: /** @type {HTMLButtonElement} */ (el('app-update-reload')),
});

/** The page's local storage, or null where the browser refuses it. */
function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
