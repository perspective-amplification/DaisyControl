// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Connection } from '../src/model/connection.js';
import { Updater, versionChange } from '../src/model/updater.js';
import { APP_ADDRESS, sha256Hex } from '../src/firmware/checks.js';
import { Bootloader, LogLevel, Platform } from '../src/link/protocol.js';
import { createMemoryPair } from '../src/transport/memory.js';
import { FakePedal } from '../src/fake/fake-pedal.js';
import { createFakeDfu } from '../src/fake/fake-dfu.js';
import { makeFirmware, settle } from './helpers.js';

const INDEX_URL = 'https://example.test/DaisyFX/firmware/index.json';

/**
 * A connection to a fake pedal that says it runs DaisyFX v0.3.0, a fake
 * update-mode device and a fake web server with one release. `version` is
 * what the pedal reports after it restarts.
 */
async function setup({ pedal = {}, dfu = {}, release = {} } = {}) {
  const firmware = makeFirmware({ version: 'v0.4.0', platform: release.platform ?? 1 });
  const sha = await sha256Hex(firmware);
  const ampFirmware = makeFirmware({ version: 'v0.4.0', platform: 2 });
  const ampSha = await sha256Hex(ampFirmware);
  const files = new Map([
    [INDEX_URL, { schema: 1, releases: [{ version: 'v0.4.0', files: [
      { platform: 'stereo', platform_id: 1, url: 'v0.4.0/s.bin', size: firmware.length, sha256: release.sha ?? sha },
      { platform: 'amp', platform_id: 2, url: 'v0.4.0/a.bin', size: ampFirmware.length, sha256: ampSha },
    ] }] }],
    ['https://example.test/DaisyFX/firmware/v0.4.0/s.bin', firmware],
    ['https://example.test/DaisyFX/firmware/v0.4.0/a.bin', ampFirmware],
  ]);
  const fetched = [];
  const fetchStub = async (url) => {
    fetched.push(String(url));
    const body = files.get(String(url));
    if (!body) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => body, arrayBuffer: async () => body.slice().buffer };
  };
  const made = { fake: null, version: 'v0.3.0', platform: null, count: 0 };
  const conn = new Connection({ heartbeatMs: 0, timeoutMs: 100 });
  const logs = [];
  conn.on('log', (e) => logs.push(e));
  const factory = async () => {
    const { app, pedal: end } = createMemoryPair();
    await end.open();
    made.fake = new FakePedal(end, { firmwareName: 'DaisyFX', firmwareVersion: made.version, ...pedal, ...(made.platform ? { platform: made.platform } : {}) });
    made.count++;
    return { transport: app };
  };
  const port = createFakeDfu(dfu);
  const updater = new Updater(conn, { dfu: port, fetch: fetchStub, indexUrl: INDEX_URL, deviceWaitMs: 30, restartWaitMs: 300 });
  const updaterLog = [];
  updater.on('log', (t) => updaterLog.push(t));
  await conn.connect(factory, 'serial');
  return { conn, updater, port, made, firmware, fetched, logs, updaterLog };
}

async function until(cond, what = 'condition') {
  for (let i = 0; i < 200 && !cond(); i++) await settle(5);
  assert.ok(cond(), `${what} not reached`);
}

/** The pedal's port comes back after the update, as the browser's connect event would make the app reconnect. */
async function pedalRestarts(conn, made, version) {
  made.version = version;
  await conn.reconnect();
}

test('the index is fetched only when asked, and lists releases for the pedal', async () => {
  const { updater, fetched } = await setup();
  assert.deepEqual(fetched, []);
  await updater.checkForUpdates();
  assert.deepEqual(fetched, [INDEX_URL]);
  assert.deepEqual(updater.releases.map((r) => r.release.version), ['v0.4.0']);
});

test('an amp pedal is offered the amp file, not the stereo one', async () => {
  const { updater } = await setup({ pedal: { platform: Platform.AMP } });
  await updater.checkForUpdates();
  assert.deepEqual(updater.releases.map((r) => r.file.url), ['https://example.test/DaisyFX/firmware/v0.4.0/a.bin']);
});

test('switching builds: releases and checks follow the build the user chose, and the pedal comes back as it', async () => {
  const { conn, updater, made, fetched } = await setup();
  assert.equal(updater.targetPlatform, null);
  updater.chooseLocal('amp.bin', makeFirmware({ version: 'v0.4.0', platform: Platform.AMP }));
  assert.equal(updater.canUpdate, false, 'refused until the build is chosen');

  updater.setTargetPlatform(Platform.AMP);
  assert.equal(updater.targetPlatform, Platform.AMP);
  assert.deepEqual(updater.check.errors, []);
  assert.match(updater.check.warnings[0], /from the Stereo build to the Amp build/);
  assert.equal(updater.canUpdate, true);
  assert.equal(made.fake.inBootloader, false, 'choosing sends nothing');
  assert.deepEqual(fetched, [], 'choosing fetches nothing');

  await updater.checkForUpdates();
  assert.deepEqual(updater.releases.map((r) => r.file.url), ['https://example.test/DaisyFX/firmware/v0.4.0/a.bin']);
  await updater.chooseRelease(updater.releases[0]);
  assert.equal(updater.canUpdate, true);

  assert.equal(await updater.update(), true);
  await until(() => conn.state === 'lost');
  made.platform = Platform.AMP;
  await pedalRestarts(conn, made, 'v0.4.0');
  await until(() => updater.phase === 'done', 'done');
  assert.match(updater.message, /now runs v0.4.0 on the Amp build/);
  assert.equal(conn.info.platform, Platform.AMP);
});

test('switching builds: choosing the pedal’s own build again, or disconnecting, clears the choice', async () => {
  const { conn, updater } = await setup();
  updater.chooseLocal('amp.bin', makeFirmware({ platform: Platform.AMP }));
  updater.setTargetPlatform(Platform.AMP);
  assert.equal(updater.check.errors.length, 0);
  updater.setTargetPlatform(Platform.STEREO);
  assert.equal(updater.targetPlatform, null);
  assert.equal(updater.check.errors.length, 1);
  updater.setTargetPlatform(Platform.AMP);
  await conn.disconnect();
  assert.equal(updater.targetPlatform, null);
});

test('a switch that comes back on the old build is reported', async () => {
  const { conn, updater, made } = await setup();
  updater.chooseLocal('amp.bin', makeFirmware({ version: 'v0.4.0', platform: Platform.AMP }));
  updater.setTargetPlatform(Platform.AMP);
  await updater.update();
  await until(() => conn.state === 'lost');
  await pedalRestarts(conn, made, 'v0.4.0');
  await until(() => updater.phase === 'failed');
  assert.match(updater.message, /reports DaisyFX v0.4.0 for the Stereo build, not DaisyFX v0.4.0 for the Amp build/);
});

test('a download that fails its hash is not used', async () => {
  const { updater } = await setup({ release: { sha: 'b'.repeat(64) } });
  await updater.checkForUpdates();
  await updater.chooseRelease(updater.releases[0]);
  assert.equal(updater.file, null);
  assert.equal(updater.phase, 'idle');
  assert.match(updater.message, /SHA-256/);
});

test('update: nothing is sent until update(), then bootloader, write and confirm', async () => {
  const { conn, updater, port, made, firmware, logs } = await setup();
  await updater.checkForUpdates();
  await updater.chooseRelease(updater.releases[0]);
  assert.equal(updater.phase, 'ready');
  assert.deepEqual(updater.check, { errors: [], warnings: [] });
  assert.equal(updater.canUpdate, true);
  assert.equal(made.fake.inBootloader, false, 'choosing sends nothing');

  const fake = made.fake;
  assert.equal(await updater.update(), true);
  assert.equal(fake.inBootloader, true);
  assert.equal(port.state.writes.length, 1);
  assert.equal(port.state.writes[0].address, APP_ADDRESS);
  assert.deepEqual(port.state.writes[0].bytes, firmware);
  assert.equal(updater.phase, 'restarting');
  await until(() => conn.state === 'lost', 'port gone');
  const restartLog = logs.find((e) => /restarted into update mode/.test(e.text));
  assert.equal(restartLog.level, LogLevel.INFO, 'the expected restart is not reported as a failure');

  await pedalRestarts(conn, made, 'v0.4.0');
  await until(() => updater.phase === 'done', 'done');
  assert.match(updater.message, /now runs v0.4.0/);
});

test('a pedal that comes back with another version is reported', async () => {
  const { conn, updater, made } = await setup();
  updater.chooseLocal('mine.bin', makeFirmware({ version: 'v0.4.0' }));
  await updater.update();
  await until(() => conn.state === 'lost');
  await pedalRestarts(conn, made, 'v0.3.0');
  await until(() => updater.phase === 'failed');
  assert.match(updater.message, /reports DaisyFX v0.3.0 for the Stereo build, not DaisyFX v0.4.0 for the Stereo build/);
});

test('a pedal that does not come back is reported', async () => {
  const { updater } = await setup();
  updater.chooseLocal('mine.bin', makeFirmware());
  await updater.update();
  await until(() => updater.phase === 'failed');
  assert.match(updater.message, /has not reconnected/);
});

test('refused files cannot be written', async () => {
  const { updater, made } = await setup();
  updater.chooseLocal('amp.bin', makeFirmware({ platform: 2 }));
  assert.equal(updater.phase, 'ready');
  assert.equal(updater.check.errors.length, 1);
  assert.equal(updater.canUpdate, false);
  assert.equal(await updater.update(), false);
  assert.equal(made.fake.inBootloader, false);
  updater.chooseLocal('junk.bin', new Uint8Array(100));
  assert.equal(updater.file, null);
  assert.match(updater.message, /no identity record/);
});

test('a pedal without a bootloader is not asked', async () => {
  const { updater } = await setup({ pedal: { bootloader: Bootloader.NONE } });
  updater.chooseLocal('mine.bin', makeFirmware());
  assert.match(updater.check.errors[0], /no Daisy bootloader/);
  assert.equal(updater.canUpdate, false);
});

test('an old bootloader is warned about', async () => {
  const { updater } = await setup({ pedal: { bootloader: Bootloader.BEFORE_V6 } });
  updater.chooseLocal('mine.bin', makeFirmware());
  assert.match(updater.check.warnings.at(-1), /older than v6/);
  assert.equal(updater.canUpdate, true);
});

test('first update: the user chooses the device in the browser', async () => {
  const { updater, port } = await setup({ dfu: { allowed: false } });
  updater.chooseLocal('mine.bin', makeFirmware());
  const done = updater.update();
  await until(() => updater.phase === 'select', 'select');
  assert.equal(port.state.writes.length, 0);
  await updater.selectDevice();
  assert.equal(await done, true);
  assert.equal(port.state.requests, 1);
  assert.equal(port.state.writes.length, 1);
});

test('missing driver: no device appears, the chooser lists nothing; stopping writes nothing', async () => {
  const { updater, port } = await setup({ dfu: { allowed: false, present: false } });
  updater.chooseLocal('mine.bin', makeFirmware());
  const done = updater.update();
  await until(() => updater.driverHelp, 'driver help after the wait');
  await updater.selectDevice();
  assert.match(updater.message, /Windows driver/);
  assert.equal(updater.phase, 'select');
  updater.cancel();
  assert.equal(await done, false);
  assert.equal(updater.phase, 'failed');
  assert.match(updater.message, /Nothing was written/);
  assert.equal(port.state.writes.length, 0);
});

test('access denied when opening the device suggests the driver', async () => {
  const { updater } = await setup({ dfu: { fail: 'access' } });
  updater.chooseLocal('mine.bin', makeFirmware());
  assert.equal(await updater.update(), false);
  assert.equal(updater.phase, 'failed');
  assert.equal(updater.driverHelp, true);
});

test('a failed write points to recovery', async () => {
  const { updater } = await setup({ dfu: { fail: 'write' } });
  updater.chooseLocal('mine.bin', makeFirmware());
  assert.equal(await updater.update(), false);
  assert.match(updater.message, /Recover a pedal/);
});

test('recovery: only while not connected, against the build the user chose', async () => {
  const { conn, updater, port } = await setup();
  updater.chooseLocal('mine.bin', makeFirmware({ platform: 1 }));
  updater.setRecovery(true, Platform.STEREO);
  assert.equal(updater.canRecover, false, 'not while connected');
  await conn.disconnect();
  updater.setRecovery(true, Platform.AMP);
  assert.match(updater.check.errors[0], /not the Amp build/);
  assert.equal(updater.canRecover, false);
  updater.setRecovery(true, Platform.STEREO);
  assert.equal(updater.canRecover, true);
  assert.equal(await updater.recover(), true);
  assert.equal(port.state.writes.length, 1);
  assert.equal(updater.phase, 'done');
});

test('recovery can stop waiting without writing', async () => {
  const { conn, updater, port } = await setup({ dfu: { allowed: false } });
  await conn.disconnect();
  updater.chooseLocal('mine.bin', makeFirmware());
  updater.setRecovery(true, Platform.STEREO);
  const done = updater.recover();
  await until(() => updater.phase === 'waiting');
  updater.cancelRecovery();
  assert.equal(await done, false);
  assert.equal(port.state.writes.length, 0);
  assert.match(updater.message, /Nothing was written/);
});

test('version change text', () => {
  assert.equal(versionChange('v0.3.0', 'v0.4.0'), 'v0.3.0 → v0.4.0 (newer)');
  assert.equal(versionChange('v0.4.0-1-g8e30c4b', 'v0.4.0'), 'v0.4.0-1-g8e30c4b → v0.4.0 (older)');
  assert.equal(versionChange('abc', 'v0.4.0'), 'abc → v0.4.0 (cannot tell which is newer)');
});
