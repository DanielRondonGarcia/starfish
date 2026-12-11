const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const status = 'lifecycle/status';
const unavailable = { signal_apl: null, normalized_apl: null, estimated_power: null, energy_estimate: null };

if (process.env.TV_FIXTURE === 'fixture_energy_lifecycle' && process.send) installFixture();
else registerTests();

function installFixture() {
  require('./fixtures/tv-telemetry');
  const cp = require('node:child_process');
  const mockLuna = cp.execFile;
  cp.execFile = (file, args, options, cb) => file === '/usr/bin/luna-send'
    ? mockLuna(file, args, options, cb)
    : process.nextTick(cb, new Error('unsupported fixture command'));
  const read = fs.readFile;
  let hold = process.env.HOLD_HISTOGRAM === 'yes';
  const pendingReads = [];
  fs.readFile = (file, encoding, cb) => {
    if (file !== '/proc/lg/pe/histo0' || !hold) return read(file, encoding, cb);
    pendingReads.push(() => read(file, encoding, cb));
    process.send('held histogram');
  };
  fs.writeFile = (file, data, cb) => {
    assert.equal(file, '/var/run/marmota-tv.beat');
    process.nextTick(cb);
  };

  let clock = 1700000000000;
  let random = 0.5;
  let telemetry;
  const timers = new Map();
  Date.now = () => clock;
  Math.random = () => random;
  function schedule(fn, delay, interval) {
    const timer = { fn, at: clock + delay, interval };
    if (delay === 4321 && interval) telemetry = fn;
    else timers.set(timer, timer);
    if (!interval) process.send({ delay });
    return timer;
  }
  global.setTimeout = (fn, delay) => schedule(fn, delay, 0);
  global.setInterval = (fn, delay) => schedule(fn, delay, delay);
  global.clearTimeout = global.clearInterval = timer => timers.delete(timer);
  function advance(ms) {
    const end = clock + ms;
    for (;;) {
      const next = [...timers.values()].filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      clock = next.at;
      if (next.interval) next.at += next.interval;
      else timers.delete(next);
      next.fn();
    }
    clock = end;
  }
  process.on('message', ({ id, ms, sample, jitter, signal }) => {
    if (ms !== undefined) advance(ms);
    if (jitter !== undefined) random = jitter;
    if (sample === 'hold') hold = true;
    if (sample === 'tick') telemetry();
    if (sample === 'release') {
      hold = false;
      pendingReads.splice(0).forEach(finish => finish());
    }
    if (signal) process.emit(signal);
    process.send({ id });
  });
}

function frames(socket, onPacket) {
  let pending = Buffer.alloc(0);
  socket.on('data', chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      let size = 0, pos = 1, digit;
      do {
        if (pos === pending.length) return;
        digit = pending[pos++];
        size += (digit & 127) * 128 ** (pos - 2);
      } while (digit & 128);
      if (pos + size > pending.length) return;
      onPacket({ header: pending[0], body: pending.subarray(pos, pos + size) });
      pending = pending.subarray(pos + size);
    }
  });
}

function strings(buf) {
  const out = [];
  while (buf.length) {
    const end = 2 + buf.readUInt16BE(0);
    assert.ok(end <= buf.length);
    out.push(buf.toString('utf8', 2, end));
    buf = buf.subarray(end);
  }
  return out;
}

function publication(packet, topic) {
  if (!packet || (packet.header !== 0x30 && packet.header !== 0x31)) return;
  const end = 2 + packet.body.readUInt16BE(0);
  if (packet.body.toString('utf8', 2, end) === topic) return packet.body.toString('utf8', end);
}

async function start(t, { tls = false, hold = false } = {}) {
  const events = new EventEmitter();
  const connections = [];
  const messages = [];
  const broker = net.createServer(socket => {
    const conn = { socket, closed: false, packets: [] };
    connections.push(conn);
    socket.on('error', () => {});
    socket.on('close', () => { conn.closed = true; events.emit('update'); });
    if (tls) socket.resume(); // Consume ClientHello without completing the handshake.
    else frames(socket, packet => { conn.packets.push(packet); events.emit('update'); });
    events.emit('update');
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marmota-lifecycle-'));
  let child, exited;
  let stdout = '', stderr = '';
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    if (exited) await exited;
    for (const conn of connections) conn.socket.destroy();
    if (broker.listening) await new Promise(resolve => broker.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  broker.listen(0, '127.0.0.1');
  await once(broker, 'listening');
  const config = path.join(dir, 'config.json');
  fs.writeFileSync(config, JSON.stringify({
    web: { enabled: false }, panel: 'oled', device: { id: 'fixture' },
    mqtt: { enabled: true, host: '127.0.0.1', port: broker.address().port, tls,
      telemetryIntervalMs: 4321, topicPrefix: 'lifecycle', username: 'fixture', password: 'mock' },
    energy: { enabled: true, profiles: [{ mode: 'standard', dynamicRange: 'sdr', energySaving: 'off',
      baseW: 20, gainW: 80, gamma: 2, aplMinPct: 10, aplMaxPct: 90, calibration: 'experimental' }] }
  }), { mode: 0o600 });
  child = fork(path.join(__dirname, '../server/tvweb.js'), ['--config', config], {
    execArgv: ['-r', __filename], silent: true,
    env: { ...process.env, TV_FIXTURE: 'fixture_energy_lifecycle', HOLD_HISTOGRAM: hold ? 'yes' : 'no' }
  });
  exited = once(child, 'close');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.on('message', msg => { messages.push(msg); events.emit('update'); });
  function wait(check, description) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        events.off('update', update);
        reject(new Error(`Missing ${description}\n${stdout}${stderr}`));
      }, 750);
      function update() {
        const value = check();
        if (!value) return;
        clearTimeout(timeout);
        events.off('update', update);
        resolve(value);
      }
      events.on('update', update);
      update();
    });
  }
  let id = 0;
  async function act(command) {
    const key = ++id;
    child.send({ ...command, id: key });
    if (!command.signal) await wait(() => messages.find(msg => msg.id === key), 'clock acknowledgement');
  }
  const packet = (conn, header) => wait(() => conn.packets.find(p => p.header === header), `packet 0x${header.toString(16)}`);
  const pubs = (conn, topic) => conn.packets.map(p => publication(p, topic)).filter(value => value !== undefined);
  const pub = (conn, topic, n = 1) => wait(() => pubs(conn, topic)[n - 1], `publication ${n} on ${topic}`);
  async function connect(n) {
    const conn = await wait(() => connections[n - 1], `connection ${n}`);
    if (!tls) await packet(conn, 0x10);
    return conn;
  }
  const mark = () => messages.length;
  const timer = (delay, since = 0) => wait(() => messages.slice(since).some(msg => msg.delay === delay), `timer at ${delay}ms`);
  const closed = conn => wait(() => conn.closed, 'socket close');
  return { act, packet, pub, pubs, connect, mark, timer, closed, exited, connections,
    held: () => wait(() => messages.includes('held histogram'), 'pending histogram read'),
    stderr: () => stderr };
}

const ack = (conn, code = 0) => conn.socket.write(Buffer.from([0x20, 2, 0, code]));
const pingresp = conn => conn.socket.write(Buffer.from([0xd0, 0]));

function registerTests() {
  const { test } = require('node:test');

  test('CONNACK refusals grow to a bounded jittered retry; successful CONNACK resets it', async t => {
    const tv = await start(t);
    let conn = await tv.connect(1);
    for (const [index, delay] of [750, 1500, 3000, 6000, 12000, 22500, 22500].entries()) {
      const mark = tv.mark();
      ack(conn, 5);
      await tv.closed(conn);
      assert.deepEqual(conn.packets.map(p => p.header), [0x10]);
      await tv.timer(delay, mark);
      await tv.act({ ms: delay - 1 });
      assert.equal(tv.connections.length, index + 1);
      await tv.act({ ms: 1 });
      conn = await tv.connect(index + 2);
    }
    ack(conn);
    await tv.pub(conn, status);
    await tv.act({ jitter: 0 });
    const mark = tv.mark();
    conn.socket.destroy();
    await tv.timer(500, mark);
    await tv.act({ ms: 500 });
    await tv.connect(9);
  });

  test('a stalled TCP/TLS handshake is closed before retry', async t => {
    const tv = await start(t, { tls: true });
    const first = await tv.connect(1);
    await tv.act({ ms: 9999 });
    assert.equal(first.closed, false);
    await tv.act({ ms: 1 });
    await tv.closed(first);
    await tv.timer(750);
    await tv.act({ ms: 750 });
    await tv.connect(2);
  });

  test('missing CONNACK is timed out; partial bytes do not reach the next session', async t => {
    const tv = await start(t);
    const first = await tv.connect(1);
    first.socket.write(Buffer.from([0x20, 2, 0]));
    await tv.act({ ms: 9999 });
    assert.equal(first.closed, false);
    await tv.act({ ms: 1 });
    await tv.closed(first);
    await tv.timer(750);
    await tv.act({ ms: 750 });
    const second = await tv.connect(2);
    ack(second);
    assert.equal(await tv.pub(second, status), 'online');
  });

  test('a PINGRESP cancels its deadline; a missing response reconnects without DISCONNECT', async t => {
    const tv = await start(t);
    const first = await tv.connect(1);
    ack(first);
    await tv.pub(first, 'lifecycle/energy');
    await tv.act({ ms: 30000 });
    assert.equal((await tv.packet(first, 0xc0)).body.length, 0);
    pingresp(first);
    // An inbound PUBLISH after PINGRESP gives an application-level round trip
    // before advancing the clock (read-only MQTT rejects this command).
    const topic = Buffer.from('lifecycle/command/mute');
    first.socket.write(Buffer.concat([Buffer.from([0x30, 2 + topic.length + 2, 0, topic.length]), topic, Buffer.from('ON')]));
    await tv.timer(400);
    await tv.act({ ms: 400 });
    await tv.pub(first, 'lifecycle/energy', 2);
    await tv.act({ ms: 29600 });
    await tv.act({ ms: 9999 });
    assert.equal(first.closed, false);
    assert.equal(first.packets.filter(p => p.header === 0xc0).length, 2);
    await tv.act({ ms: 1 });
    await tv.closed(first);
    assert.equal(first.packets.some(p => p.header === 0xe0), false);
    assert.ok(tv.pubs(first, status).every(value => value === 'online'));
    await tv.timer(750);
    await tv.act({ ms: 750 });
    const second = await tv.connect(2);
    ack(second);
    await tv.pub(second, 'lifecycle/energy');
    await tv.act({ signal: 'SIGINT' });
    await tv.exited;
    assert.equal(second.packets.filter(p => p.header === 0x82).length, 1);
  });

  test('authenticated CONNECT keeps the retained will; graceful shutdown sends retained offline before DISCONNECT', async t => {
    const tv = await start(t);
    const conn = await tv.connect(1);
    const { body } = await tv.packet(conn, 0x10);
    assert.deepEqual([...body.subarray(0, 10)], [0, 4, 77, 81, 84, 84, 4, 0xe6, 0, 60]);
    assert.deepEqual(strings(body.subarray(10)), ['fixture_tvweb', status, 'offline', 'fixture', 'mock']);
    ack(conn);
    const discoveryTopic = 'homeassistant/sensor/fixture/estimated_power/config';
    const config = JSON.parse(await tv.pub(conn, discoveryTopic));
    assert.equal(config.state_topic, 'lifecycle/energy');
    assert.equal(config.device_class, 'power');
    assert.equal(config.availability[0].topic, status);
    const ordinary = JSON.parse(await tv.pub(conn, 'lifecycle/telemetry'));
    const energy = JSON.parse(await tv.pub(conn, 'lifecycle/energy'));
    assert.equal(ordinary.video_luminance.aplPct, energy.signal_apl);
    assert.equal('energyEstimate' in ordinary, false);
    assert.equal(energy.estimated_power, energy.energy_estimate.watts);
    assert.ok(energy.estimated_power > 0);
    await tv.act({ signal: 'SIGTERM' });
    assert.deepEqual(await tv.exited, [0, null]);
    await tv.closed(conn);
    assert.equal(conn.packets.find(p => publication(p, discoveryTopic)).header, 0x31);
    assert.equal(conn.packets.find(p => publication(p, 'lifecycle/energy')).header, 0x30);
    const last = conn.packets.slice(-2);
    assert.equal(last[0].header, 0x31);
    assert.equal(publication(last[0], status), 'offline');
    assert.deepEqual(last[1], { header: 0xe0, body: Buffer.alloc(0) });
    assert.equal(tv.stderr(), '');
  });

  test('a late collection remains usable as ordinary telemetry but not as MQTT energy', async t => {
    const tv = await start(t, { hold: true });
    const conn = await tv.connect(1);
    ack(conn);
    await tv.held();
    await tv.act({ ms: 4500 });
    assert.deepEqual(JSON.parse(await tv.pub(conn, 'lifecycle/telemetry')), { ok: false, error: 'timeout' });
    assert.deepEqual(JSON.parse(await tv.pub(conn, 'lifecycle/energy')), unavailable);
    await tv.act({ sample: 'release' });
    await tv.act({ sample: 'tick' });
    assert.ok(JSON.parse(await tv.pub(conn, 'lifecycle/telemetry', 2)).video_luminance.aplPct > 0);
    assert.deepEqual(JSON.parse(await tv.pub(conn, 'lifecycle/energy', 2)), unavailable);
    await tv.act({ ms: 5000, sample: 'tick' });
    assert.ok(JSON.parse(await tv.pub(conn, 'lifecycle/energy', 3)).estimated_power > 0);
  });

  test('a pending collection from the old socket cannot publish across reconnect', async t => {
    const tv = await start(t, { hold: true });
    const first = await tv.connect(1);
    ack(first);
    await tv.held();
    const mark = tv.mark();
    first.socket.destroy();
    await tv.timer(750, mark);
    await tv.act({ ms: 750 });
    const second = await tv.connect(2);
    ack(second);
    await tv.pub(second, status, 2);
    await tv.act({ sample: 'release' });
    assert.deepEqual(JSON.parse(await tv.pub(second, 'lifecycle/energy')), unavailable);
    await tv.act({ signal: 'SIGTERM' });
    assert.deepEqual(await tv.exited, [0, null]);
    await tv.closed(second);
    assert.equal(tv.pubs(second, 'lifecycle/telemetry').length, 1);
    assert.equal(tv.pubs(second, 'lifecycle/energy').length, 1);
  });
}
