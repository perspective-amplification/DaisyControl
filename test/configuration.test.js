// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Connection } from '../src/model/connection.js';
import { PedalSession } from '../src/model/session.js';
import {
  ConfigurationStore, bytesText, largerCost, chainCostRows, checkConfigurationFile, configurationFileName, cpuLevel,
  PedalChainsWatch, explainUploadError, limitsLines, pedalChainsMark, perMille, soundsChangedText, sourceText, typeCostRows,
} from '../src/model/configuration.js';
import { PedalError } from '../src/link/client.js';
import { ConfigSource, ErrorCode, Mode, MsgType } from '../src/link/protocol.js';
import { decodeConfiguration, encodeConfiguration } from '../src/link/records.js';
import { createMemoryPair } from '../src/transport/memory.js';
import { FakePedal } from '../src/fake/fake-pedal.js';
import { DEMO_CONFIGURATION, DEMO_LIMITS } from '../src/fake/fake-effects.js';
import { restoreConfirmLines, uploadConfirmLines } from '../src/ui/configuration-panel.js';
import { settle } from './helpers.js';

/**
 * A connection, session and configuration store over a fake pedal that
 * survives restarts: reconnecting attaches a new link to the same pedal.
 */
async function setup(pedalOptions = {}) {
  const conn = new Connection({ heartbeatMs: 0, timeoutMs: 200 });
  const session = new PedalSession(conn, { editIntervalMs: 5 });
  const store = new ConfigurationStore(conn, session, { simulated: () => true, restartWaitMs: 2000 });
  const made = { fake: /** @type {FakePedal | null} */ (null) };
  const messages = [];
  store.on('message', (m) => { if (m) messages.push(m); });
  await conn.connect(async () => {
    const { app, pedal } = createMemoryPair();
    await pedal.open();
    if (made.fake) made.fake.attach(pedal);
    else made.fake = new FakePedal(pedal, { restartDelayMs: 5, ...pedalOptions });
    return { transport: app };
  }, 'demo', { patienceMs: 500 });
  await until(() => store.running !== null && store.types !== null && session.state !== null);
  return { conn, session, store, fake: /** @type {FakePedal} */ (made.fake), messages };
}

async function until(cond, tries = 400) {
  for (let i = 0; i < tries && !cond(); i++) await settle(5);
  assert.ok(cond(), 'condition not reached');
}

const types = [
  { key: 'demo_delay', limit: 4, used: 3, heap: 640, external: 288000, defaultCost: 45, maxCost: 60 },
  { key: 'demo_tremolo', limit: 255, used: 2, heap: 220, external: 0, defaultCost: 18, maxCost: 22 },
  { key: 'heavy', limit: 255, used: 0, heap: 1, external: 0, defaultCost: 300, maxCost: 460 },
];
const cfgBytes = (over = {}) => encodeConfiguration({ name: 'Test', chains: [{ kind: 'effect', key: 'demo_delay' }], sounds: [], ...over });
const chainOf = (key, keys) => {
  const base = DEMO_CONFIGURATION.chains[2].chain;
  return {
    ...base, key, tempoControl: 255, envelopeNode: 255, pulseNode: 255, fixed: [], controls: [], mappings: [], starts: [],
    nodes: [{ ...base.nodes[0] }, ...keys.map((k) => ({ ...base.nodes.find((n) => n.kind === 0), parent: 0, key: k }))],
  };
};

test('sources in plain words', () => {
  assert.match(sourceText(ConfigSource.BUILT_IN), /built-in configuration: none is stored/);
  assert.match(sourceText(ConfigSource.STORED), /stored configuration/);
  assert.match(sourceText(ConfigSource.BUILT_IN_FALLBACK), /no stored configuration could be built. The log/);
  assert.match(sourceText(ConfigSource.PREVIOUS), /stored before the newest/);
  assert.match(sourceText(9), /Unknown \(source 9\)/);
});

test('a file is checked against the pedal’s limits and effect types', () => {
  const pedal = { limits: { ...DEMO_LIMITS }, types };
  assert.deepEqual(checkConfigurationFile(cfgBytes(), pedal).problems, []);
  assert.match(checkConfigurationFile(new Uint8Array([9, 0]), pedal).problems[0], /not a configuration file this app can read/);
  assert.match(checkConfigurationFile(cfgBytes({ chains: [] }), pedal).problems[0], /no chains/);
  assert.match(checkConfigurationFile(cfgBytes({ chains: [{ kind: 'effect', key: 'demo_fuzz' }] }), pedal).problems[0], /no effect demo_fuzz/);
  const five = chainOf('five', ['demo_delay', 'demo_delay', 'demo_delay', 'demo_delay', 'demo_delay']);
  assert.ok(checkConfigurationFile(cfgBytes({ chains: [{ kind: 'chain', key: 'five', chain: five }] }), pedal)
    .problems.some((p) => /uses demo_delay 5 times; the pedal has room for 4/.test(p)));
  const small = { limits: { ...DEMO_LIMITS, maxChains: 1, maxConfigurationBytes: 10 }, types };
  const two = checkConfigurationFile(cfgBytes({ chains: [{ kind: 'effect', key: 'demo_delay' }, { kind: 'effect', key: 'demo_tremolo' }] }), small);
  assert.ok(two.problems.some((p) => /2 chains; the pedal takes at most 1/.test(p)));
  assert.ok(two.problems.some((p) => /bytes; the pedal stores at most 10\./.test(p)));
});

test('CPU estimates warn but do not stop the upload', () => {
  const pedal = { limits: { ...DEMO_LIMITS }, types };
  const warm = checkConfigurationFile(cfgBytes({ chains: [{ kind: 'chain', key: 'warm', chain: chainOf('warm', ['heavy', 'demo_delay', 'demo_delay', 'demo_delay', 'demo_delay']) }] }), pedal);
  assert.deepEqual(warm.problems, []);
  assert.match(warm.warnings[0], /warm may need about 70% of the processor; the pedal warns at 70%, and at 85% does not use the configuration\. This is an estimate from its effect types, and a chain usually measures a little more than its parts\./);
  const none = checkConfigurationFile(cfgBytes({ chains: [{ kind: 'chain', key: 'warm', chain: chainOf('warm', ['heavy', 'heavy']) }] }), pedal);
  assert.match(none.warnings[0], /92% of the processor, at or over the 85% at which the pedal leaves out a chain\. If it does, the pedal does not use this configuration at all, and goes back to the one it had\. This is an estimate from its effect types/);
});

test('limits and costs text', () => {
  assert.equal(perMille(705), '70.5%');
  assert.equal(perMille(0xffff), 'not measured');
  assert.equal(bytesText(900), '900 bytes');
  assert.equal(bytesText(180000), '176 KB');
  assert.equal(cpuLevel(700, DEMO_LIMITS), 'warn');
  assert.equal(cpuLevel(850, DEMO_LIMITS), 'refuse');
  const lines = limitsLines(DEMO_LIMITS);
  assert.match(lines[0], /Heap free: 176 KB, of which 144 KB is above the 32 KB/);
  assert.match(lines[1], /larger of a chain's two figures with its levels: it warns about a chain at 70% of an audio block \(1000 µs\) and leaves one out at 85%, in which case it does not use that configuration and goes back to the one it had\./);
  const rows = chainCostRows(
    [{ heap: 1, external: 0, defaultCost: 100, maxCost: 200 }, { heap: 1, external: 0, defaultCost: 600, maxCost: 860 }],
    [{ index: 0, key: 'demo_delay', name: 'Demo Delay' }], DEMO_LIMITS,
  );
  assert.deepEqual(rows.map((r) => [r.name, r.level]), [['Demo Delay', 'ok'], ['Effect 2', 'refuse']]);
  // Version 18: refuse is for the first build after an upload, keep after
  assert.match(lines[1], /goes back to the one it had\. That is when it first builds an upload\. On later startups it keeps a configuration it has accepted, and leaves a chain out only at 92%/);
  assert.match(rows[1].note, /^Over the 85% the pedal checks an upload against, and kept as the configuration was accepted; uploading it again would leave it out$/);
  const v17 = { ...DEMO_LIMITS, keep: null };
  assert.doesNotMatch(limitsLines(v17)[1], /later startups/);
  assert.match(limitsLines(v17)[1], /goes back to the one it had\.$/);
  const old = chainCostRows([{ heap: 1, external: 0, defaultCost: 600, maxCost: 860 }], [], v17);
  assert.equal(old[0].note, 'At or over the level at which the pedal leaves a chain out');
  const over = chainCostRows([{ heap: 1, external: 0, defaultCost: 600, maxCost: 930 }], [], DEMO_LIMITS);
  assert.equal(over[0].note, 'At or over the level at which the pedal leaves a chain out', 'over keep too');
  assert.deepEqual(typeCostRows(types).map((t) => [t.use, t.full]), [['3 of 4', false], ['2', false], ['0', false]]);
});

test('refusals explained; file names', () => {
  const bad = (code) => new PedalError(code, MsgType.PUT_CONFIGURATION);
  assert.match(explainUploadError(bad(ErrorCode.BAD_PAYLOAD)), /Its log says why. Nothing has changed/);
  assert.match(explainUploadError(bad(ErrorCode.BAD_STATE)), /tuner, settings or sound menu is open/);
  assert.match(explainUploadError(bad(ErrorCode.STORAGE_FAILED)), /could not store/);
  assert.equal(configurationFileName('My rig!', new Date(2026, 11, 10)), 'My-rig-2026-12-10.bin');
  assert.equal(configurationFileName('', new Date(2026, 0, 2)), 'configuration-2026-01-02.bin');
});

test('the confirmation says what is replaced', () => {
  const cfg = decodeConfiguration(cfgBytes());
  const lines = uploadConfirmLines(cfg, 'a.bin', 3);
  assert.match(lines[0], /replaces the pedal’s 3 chains with the 1 in a.bin/);
  assert.match(lines[1], /no sounds, so the pedal’s sound list stays/);
  assert.match(lines[2], /restarts to build it/);
  const withSounds = decodeConfiguration(encodeConfiguration({ ...DEMO_CONFIGURATION }));
  assert.match(uploadConfirmLines(withSounds, 'b.bin', null)[1], new RegExp(`replaces the pedal’s sound list with its ${withSounds.sounds.length} sounds`));
});

test('on connecting: source, limits and both cost tables', async () => {
  const { store, conn } = await setup();
  assert.equal(store.running.source, ConfigSource.BUILT_IN);
  assert.equal(store.limits.refuse, DEMO_LIMITS.refuse);
  assert.deepEqual(store.types.map((t) => t.key), ['demo_delay', 'demo_tremolo']);
  assert.equal(store.chainCosts.length, DEMO_CONFIGURATION.chains.length);
  await conn.disconnect();
  assert.equal(store.running, null);
});

test('read gives the running record, which uploads back unchanged', async () => {
  const { store, fake, conn, session, messages } = await setup({ maxBytesPerPage: 40 });
  const got = await store.read();
  assert.ok(got);
  assert.equal(got.configuration.name, 'Demo');
  assert.equal(got.source, ConfigSource.BUILT_IN);
  assert.equal(store.phase, 'idle');
  assert.ok(await store.upload(got.bytes, got.configuration.name, got.listVersion));
  assert.equal(store.phase, 'restarting');
  await until(() => store.phase === 'idle' && session.state !== null);
  assert.equal(store.running.source, ConfigSource.STORED);
  assert.deepEqual([...fake.stored.current], [...got.bytes]);
  assert.match(messages.at(-1).text, /restarted and is running the configuration “Demo”/);
  assert.equal(messages.at(-1).kind, 'notice');
  await conn.disconnect();
});

test('read again when the sound list changes meanwhile', async () => {
  const { store, fake, conn } = await setup();
  const real = fake.bytePage.bind(fake);
  let changes = 1;
  fake.bytePage = (...args) => {
    if (args[1] === MsgType.CONFIGURATION && changes-- > 0) fake.listVersion = (fake.listVersion + 1) & 0xffff;
    return real(...args);
  };
  const before = fake.sent.filter((m) => m.type === MsgType.CONFIGURATION).length;
  assert.ok(await store.read());
  const pages = fake.sent.filter((m) => m.type === MsgType.CONFIGURATION).length - before;
  assert.ok(pages >= 2, `read ${pages} times`);
  await conn.disconnect();
});

test('an upload the pedal cannot build falls back, and says so', async () => {
  const { store, fake, conn, session, messages } = await setup();
  const bytes = cfgBytes({ name: 'Bad' });
  // Two uploads: the first stores one to fall back to.
  assert.ok(await store.upload(cfgBytes({ name: 'First' }), 'First', await store.listVersion()));
  await until(() => store.phase === 'idle' && session.state !== null);
  fake.faults.nextBuildFails = true;
  assert.ok(await store.upload(bytes, 'Bad', await store.listVersion()));
  await until(() => store.phase === 'idle' && session.state !== null);
  assert.equal(store.running.source, ConfigSource.PREVIOUS);
  assert.match(messages.at(-1).text, /could not build “Bad”, so it is running the configuration stored before it. Its log at startup says why/);
  await conn.disconnect();
});

test('refused uploads change nothing and are explained', async () => {
  const { store, fake, conn, messages } = await setup();
  assert.equal(await store.upload(cfgBytes({ chains: [{ kind: 'effect', key: 'demo_fuzz' }] }), 'x', await store.listVersion()), false);
  assert.match(messages.at(-1).text, /refused the configuration. Its log says why/);
  assert.equal(fake.stored.current ?? null, null);
  assert.equal(store.phase, 'idle');
  assert.equal(conn.restartMessage, null);
  fake.faults.storageFails = true;
  assert.equal(await store.upload(cfgBytes(), 'x', await store.listVersion()), false);
  assert.match(messages.at(-1).text, /could not store/);
  await conn.disconnect();
});

test('restoring the defaults deletes what is stored, and says what the pedal runs', async () => {
  const { store, fake, conn, session, messages } = await setup();
  assert.ok(await store.upload(cfgBytes({ name: 'Mine' }), 'Mine', await store.listVersion()));
  await until(() => store.phase === 'idle' && session.state !== null);
  assert.equal(store.running.source, ConfigSource.STORED);
  assert.ok(await store.restoreDefaults());
  assert.equal(store.phase, 'restarting');
  assert.equal(await store.restoreDefaults(), false, 'not while restarting');
  await until(() => store.phase === 'idle' && session.state !== null);
  assert.equal(store.running.source, ConfigSource.BUILT_IN);
  assert.equal(fake.stored.current, null);
  assert.deepEqual([messages.at(-1).kind, messages.at(-1).text], ['notice', 'The pedal restarted with the chains and sounds built into its firmware.']);
  // An upload after it reports as an upload again
  await until(() => store.canUpload);
  assert.ok(await store.upload(cfgBytes({ name: 'Mine' }), 'Mine', await store.listVersion()));
  await until(() => store.phase === 'idle' && session.state !== null);
  assert.match(messages.at(-1).text, /running the configuration “Mine”/);
  await conn.disconnect();
});

test('a refused restore changes nothing and is explained', async () => {
  const { store, fake, conn, messages } = await setup();
  fake.faults.storageFails = true;
  assert.equal(await store.restoreDefaults(), false);
  assert.match(messages.at(-1).text, /could not write to its storage/);
  assert.deepEqual([store.phase, conn.restartMessage], ['idle', null]);
  await conn.disconnect();
  assert.equal(await store.restoreDefaults(), false, 'nothing is sent when not connected');
});

test('the restore confirmation says what goes and what stays', () => {
  const text = restoreConfirmLines(26, 1).join(' ');
  assert.match(text, /replaces the pedal’s 26 chains and 1 sound with the ones built into its firmware/);
  assert.match(text, /deleted, and cannot be brought back unless you have it in a file/);
  assert.match(text, /settings and cab impulse responses stay as they are/);
});

test('version 16: read says which sound list version its sounds come from', async () => {
  const { store, fake, conn } = await setup({ listVersionStart: () => 4321 });
  const got = await store.read();
  assert.equal(got?.listVersion, 4321);
  assert.equal(await store.listVersion(), fake.listVersion);
  await conn.disconnect();
});

test('version 16: sounds changed during the confirmation refuse the upload, and say so', async () => {
  const { store, fake, conn, messages } = await setup();
  const asked = await store.listVersion();
  fake.saveOnPedal();
  const withSounds = cfgBytes({ sounds: [{ chain: 'demo_delay', name: 'Mine', flags: 0, schemaVersion: 1, values: [] }] });
  assert.equal(await store.upload(withSounds, 'x', asked), false);
  assert.match(messages.at(-1).text, /sounds changed while the question was open.*Nothing has changed/);
  assert.equal(fake.stored.current ?? null, null);
  assert.equal(store.phase, 'idle');
  assert.equal(conn.restartMessage, null, 'no restart expected');
  await conn.disconnect();
});

test('version 16: what the editor’s confirmation says about the pedal’s sounds', () => {
  assert.equal(soundsChangedText(null, 7), null, 'sounds not from the pedal');
  assert.equal(soundsChangedText(7, 7), null, 'unchanged');
  assert.match(soundsChangedText(6, 7) ?? '', /changed since the editor read them.*is lost/);
  assert.match(soundsChangedText('lost', 7) ?? '', /disconnected or restarted since the editor read its sounds/);
});

test('an open configuration is known to be out of date once the pedal’s chains change', async () => {
  const { session, store, conn } = await setup();
  const watch = new PedalChainsWatch();
  const mark = () => pedalChainsMark(store.running, session.effects, conn.info?.firmwareVersion ?? '');
  store.on('change', () => watch.look(store.running, mark()));
  /** Waits for the pedal to be back after a restart. @param {() => Promise<unknown>} act */
  const restarted = async (act) => {
    const before = store.running;
    assert.equal(await act(), true);
    return () => until(() => store.running !== null && store.running !== before && store.canRead && store.types !== null);
  };
  const upload = async () => store.upload(cfgBytes(), 'Test', await store.listVersion());

  assert.equal(watch.changed, false, 'nothing open');
  await store.read();
  watch.opened(store.running, mark());
  await store.refreshCosts();
  assert.equal(watch.changed, false, 'just read');

  // The open one uploaded: the pedal's chains change, to these
  let running = store.running;
  let back = await restarted(upload);
  watch.sent(running);
  assert.equal(watch.changed, false, 'while it restarts');
  await back();
  assert.equal(watch.changed, false, 'the pedal runs what was sent');

  // The defaults restored, not from this editor
  back = await restarted(() => store.restoreDefaults());
  await back();
  assert.equal(watch.changed, true);

  // Read again, it is up to date; one from a file is never the pedal's
  await store.read();
  watch.opened(store.running, mark());
  assert.equal(watch.changed, false);
  watch.forget();
  back = await restarted(upload);
  await back();
  assert.equal(watch.changed, false);
  await conn.disconnect();
});

test('what identifies a pedal’s chains', () => {
  const effects = [{ key: 'a', name: 'A', schemaVersion: 1 }];
  const built = { source: ConfigSource.BUILT_IN };
  const stored = { source: ConfigSource.STORED };
  assert.equal(pedalChainsMark(null, effects, 'v1'), null);
  assert.equal(pedalChainsMark(built, null, 'v1'), null);
  assert.equal(pedalChainsMark(built, effects, 'v1'), pedalChainsMark({ ...built }, [{ ...effects[0] }], 'v1'));
  assert.notEqual(pedalChainsMark(built, effects, 'v1'), pedalChainsMark(stored, effects, 'v1'));
  assert.notEqual(pedalChainsMark(built, effects, 'v1'), pedalChainsMark(built, effects, 'v2'), 'built in to another firmware');
  assert.equal(pedalChainsMark(stored, effects, 'v1'), pedalChainsMark(stored, effects, 'v2'), 'a stored one is kept');
  assert.notEqual(pedalChainsMark(stored, effects, 'v1'), pedalChainsMark(stored, [{ ...effects[0], schemaVersion: 2 }], 'v1'));
});

test('no upload in the tuner', async () => {
  const { store, fake, conn } = await setup();
  fake.setMode(Mode.TUNER);
  fake.tick();
  await until(() => !store.canUpload);
  assert.equal(await store.upload(cfgBytes(), 'x', await store.listVersion()), false);
  assert.equal(fake.stored.current ?? null, null);
  await conn.disconnect();
});

test('the pedal compares the larger of a chain’s two figures', () => {
  assert.equal(largerCost({ defaultCost: 700, maxCost: 600 }), 700);
  assert.equal(largerCost({ defaultCost: 100, maxCost: 0xffff }), 0xffff);
  const rows = chainCostRows([{ heap: 0, external: 0, defaultCost: 720, maxCost: 650 }], [], DEMO_LIMITS);
  assert.equal(rows[0].level, 'warn', 'at defaults over the level, at maximum under it');
});
