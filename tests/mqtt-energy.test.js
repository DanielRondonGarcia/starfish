const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const ids = ['signal_apl', 'normalized_apl', 'estimated_power'];
const profile = {
  mode: 'standard', dynamicRange: 'sdr', energySaving: 'off',
  baseW: 20, gainW: 80, gamma: 2, aplMinPct: 10, aplMaxPct: 90, calibration: 'external-meter'
};
const energy = { enabled: true, profiles: [profile] };
const stateTopic = 'test-tv/energy';
const telemetryTopic = 'test-tv/telemetry';
const statusTopic = 'test-tv/status';
const unavailable = { signal_apl: null, normalized_apl: null, estimated_power: null, energy_estimate: null };

async function start(t, options = {}, variant = '') {
  const dev = 'fixture_energy_mqtt' + variant;
  const packets = [];
  const events = new EventEmitter();
  const sockets = new Set();
  const broker = net.createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    let data = Buffer.alloc(0);
    socket.on('data', chunk => {
      data = Buffer.concat([data, chunk]);
      while (data.length >= 2) {
        let length = 0;
        let pos = 1;
        let digit;
        do {
          if (pos === data.length) return;
          digit = data[pos++];
          length += (digit & 127) * 128 ** (pos - 2);
        } while (digit & 128);
        const end = pos + length;
        if (data.length < end) return;
        const header = data[0];
        const body = data.subarray(pos, end);
        data = data.subarray(end);
        if (header === 0x10) socket.write(Buffer.from([0x20, 2, 0, 0]));
        if (header === 0x82) {
          const size = body.readUInt16BE(2);
          packets.push({ subscription: body.toString('utf8', 4, 4 + size) });
          socket.write(Buffer.from([0x90, 3, body[0], body[1], 0]));
        }
        if (header === 0x30 || header === 0x31) {
          const payloadPos = 2 + body.readUInt16BE(0);
          packets.push({ topic: body.toString('utf8', 2, payloadPos),
            payload: body.toString('utf8', payloadPos), retain: header === 0x31 });
          events.emit('packet');
        }
      }
    });
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marmota-mqtt-'));
  let child;
  let ended;
  let logs = '';
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    if (child) { child.kill(); await ended; }
    if (broker.listening) await new Promise(resolve => broker.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  broker.listen(0, '127.0.0.1');
  await once(broker, 'listening');
  const config = path.join(dir, 'config.json');
  fs.writeFileSync(config, JSON.stringify({
    web: { enabled: false }, panel: 'oled', device: { id: dev },
    mqtt: { enabled: true, host: '127.0.0.1', port: broker.address().port,
      telemetryIntervalMs: 4321, topicPrefix: 'test-tv', discoveryPrefix: 'ha-test' },
    ...options
  }), { mode: 0o600 });
  child = fork(path.join(__dirname, '../server/tvweb.js'), ['--config', config], {
    execArgv: ['-r', path.join(__dirname, 'fixtures/tv-telemetry.js')],
    env: { ...process.env, TV_FIXTURE: dev }, silent: true
  });
  child.stdout.on('data', data => { logs += data; });
  child.stderr.on('data', data => { logs += data; });
  ended = once(child, 'exit');

  const configTopic = (id, kind = 'sensor') => `ha-test/${kind}/${dev}/${id}/config`;
  const messages = (topic, since = 0) => packets.slice(since).filter(packet => packet.topic === topic);
  function waitFor(topic, since = 0) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        events.off('packet', check);
        reject(new Error(`Missing MQTT publication on ${topic}\n${logs}`));
      }, 1500);
      function check() {
        const message = messages(topic, since)[0];
        if (!message) return;
        clearTimeout(timeout);
        events.off('packet', check);
        resolve(message);
      }
      events.on('packet', check);
      check();
    });
  }
  const tick = sample => {
    const since = packets.length;
    child.send(sample);
    return waitFor(stateTopic, since);
  };
  return { dev, packets, configTopic, messages, waitFor, tick };
}

function reading(packet) {
  assert.equal(packet.retain, false);
  return JSON.parse(packet.payload);
}

async function discovery(tv, id) {
  const packet = await tv.waitFor(tv.configTopic(id));
  assert.equal(packet.retain, true);
  return packet.payload ? JSON.parse(packet.payload) : null;
}

function assertSensor(conf, tv, id, unit, device) {
  assert.equal(conf.unique_id, `${tv.dev}_${id}`);
  assert.deepEqual(conf.device, device);
  assert.equal(conf.unit_of_measurement, unit);
  assert.equal(conf.state_topic, stateTopic);
  assert.equal(conf.value_template, `{{ value_json.${id} }}`);
  assert.equal(conf.expire_after, 10);
  assert.equal(conf.availability_mode, 'all');
  assert.equal(conf.availability_topic, undefined);
  assert.deepEqual(conf.availability, [
    { topic: statusTopic, payload_available: 'online', payload_not_available: 'offline' },
    { topic: stateTopic, payload_available: 'online', payload_not_available: 'offline',
      value_template: `{{ 'online' if value_json.${id} is number else 'offline' }}` }
  ]);
}

function assertEstimate(state, sample) {
  assert.equal(state.signal_apl, sample.aplPct);
  const normalized = (sample.aplPct - 10) / 80;
  assert.equal(state.normalized_apl, normalized * 100);
  assert.equal(state.estimated_power, 20 + 40 * normalized ** 2);
  assert.deepEqual(state.energy_estimate, {
    kind: 'experimental_power_estimate', calibration: 'declared_external_meter',
    sampledAtMs: sample.sampledAtMs, watts: state.estimated_power, normalizedApl: normalized,
    profile: { mode: 'standard', dynamicRange: 'sdr', energySaving: 'off' }
  });
}

test('discovery joins the existing device; blanking and missing APL invalidate readings without removing entities', async t => {
  const tv = await start(t, { energy });
  const cpu = await discovery(tv, 'cpu_load');
  assert.equal(cpu.state_topic, telemetryTopic);
  assert.equal(cpu.availability_topic, statusTopic);
  assert.deepEqual(await tv.waitFor(statusTopic), { topic: statusTopic, payload: 'online', retain: true });
  for (const id of ids) {
    const conf = await discovery(tv, id);
    assertSensor(conf, tv, id, id === 'estimated_power' ? 'W' : '%', cpu.device);
    if (id === 'estimated_power') {
      assert.match(conf.name, /Estimated/);
      assert.equal(conf.device_class, 'power');
      assert.equal(conf.state_class, 'measurement');
      assert.equal(conf.json_attributes_topic, stateTopic);
      assert.match(conf.json_attributes_template, /value_json\.energy_estimate/);
    }
  }
  const ordinary = reading(await tv.waitFor(telemetryTopic));
  assert.equal(ordinary.video_luminance.bins.length, 32);
  for (const field of [...ids, 'energy_estimate', 'energyEstimate']) assert.equal(field in ordinary, false);
  assertEstimate(reading(await tv.waitFor(stateTopic)), ordinary.video_luminance);
  assert.ok(tv.packets.some(p => p.subscription === 'test-tv/command/#'));
  assert.deepEqual(await tv.waitFor(tv.configTopic('display_panel', 'switch')), {
    topic: tv.configTopic('display_panel', 'switch'), payload: '', retain: true
  });
  assert.deepEqual(await tv.waitFor('test-tv/state/screen'), { topic: 'test-tv/state/screen', payload: 'ON', retain: true });

  assert.deepEqual(reading(await tv.tick('blanked')), unavailable);
  assert.deepEqual(reading(await tv.tick('missing')), unavailable);
  const since = tv.packets.length;
  const recovered = reading(await tv.tick('active'));
  assertEstimate(recovered, reading(await tv.waitFor(telemetryTopic, since)).video_luminance);
  for (const id of ids) assert.ok(tv.messages(tv.configTopic(id)).every(packet => packet.payload));
});

for (const config of [{ enabled: false, profiles: [profile] }, { enabled: true, profiles: [{}] }]) {
  test(`signal APL works with ${config.enabled ? 'invalid' : 'disabled'} estimation; opt-in configs are tombstoned`, async t => {
    const tv = await start(t, { energy: config });
    assert.ok(await discovery(tv, 'signal_apl'));
    assert.equal(await discovery(tv, 'normalized_apl'), null);
    assert.equal(await discovery(tv, 'estimated_power'), null);
    const sample = reading(await tv.waitFor(telemetryTopic)).video_luminance;
    assert.deepEqual(reading(await tv.waitFor(stateTopic)), { ...unavailable, signal_apl: sample.aplPct });
  });
}

test('valid opt-in with an unmatched picture profile keeps discovery and only sends a signal reading', async t => {
  const tv = await start(t, { energy: { enabled: true, profiles: [{ ...profile, mode: 'cinema' }] } });
  for (const id of ids) assert.ok(await discovery(tv, id));
  const ordinary = reading(await tv.waitFor(telemetryTopic));
  assert.deepEqual(reading(await tv.waitFor(stateTopic)), { ...unavailable, signal_apl: ordinary.video_luminance.aplPct });
});

test('samples that expire while stats are being collected are not sent to energy sensors', async t => {
  const tv = await start(t, { energy }, '_stale');
  for (const id of ids) assert.ok(await discovery(tv, id));
  assert.ok(reading(await tv.waitFor(telemetryTopic)).video_luminance.aplPct > 0);
  assert.deepEqual(reading(await tv.waitFor(stateTopic)), unavailable);
});

test('explicitly switching off signal collection tombstones all the energy configs', async t => {
  const tv = await start(t, { energy, features: { videoLuminance: false } });
  for (const id of ids) assert.equal(await discovery(tv, id), null);
  assert.equal(reading(await tv.waitFor(telemetryTopic)).video_luminance, null);
  assert.deepEqual(tv.messages(stateTopic), []);
});
