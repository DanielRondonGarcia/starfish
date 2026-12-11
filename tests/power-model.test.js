var assert = require('assert');
var model = require('../server/power-model');
var count = 0;

function test(name, run) {
  try { run(); } catch (e) { e.message = name + ': ' + e.message; throw e; }
  count++;
}

function profile(changes) {
  var p = { mode: 'cinema', dynamicRange: 'sdr', energySaving: 'off',
    baseW: 20, gainW: 80, gamma: 2, aplMinPct: 10, aplMaxPct: 90,
    calibration: 'experimental' };
  Object.keys(changes || {}).forEach(function (key) { p[key] = changes[key]; });
  return p;
}

function create(profiles) { return model.create({ enabled: true, profiles: profiles }); }
var active = { raw: 'Active', systemOn: true, screenOn: true };
var pic = { returnValue: true, dimension: { dynamicRange: 'sdr' },
  settings: { pictureMode: 'cinema', energySaving: 'off', backlight: '50' } };
var now = 10000;
function sample(pct, age) { return { aplPct: pct, sampledAtMs: now - (age || 0) }; }
function estimate(pct) { return create([profile()])(active, pic, sample(pct), now); }

test('strict opt-in and explicit bounded profiles', function () {
  [undefined, null, {}, { enabled: 1, profiles: [profile()] },
    { enabled: false, profiles: [profile()] },
    { enabled: true, profiles: [{}] }].forEach(function (conf) {
    assert.strictEqual(model.create(conf), null);
  });
  var automatic = model.create({ enabled: true });
  var own = automatic(active, { returnValue: true, dimension: { dynamicRange: 'hdr' },
    settings: { pictureMode: 'eco', energySaving: 'auto', backlight: 50 } }, sample(25), now);
  assert.strictEqual(own.kind, 'experimental_power_estimate');
  assert.strictEqual(own.calibration, 'experimental');
  assert.strictEqual(own.source, 'built-in uncalibrated profile');
  assert.strictEqual(own.profile.mode, 'eco');
  assert.strictEqual(own.watts, 55 + 100 * 0.25 * 0.5);
  var profiles = [];
  for (var i = 0; i < 16; i++) profiles.push(profile({ mode: 'mode' + i }));
  assert.strictEqual(typeof create(profiles), 'function');
  assert.strictEqual(create(profiles.concat(profile())), null);
});

test('reject invalid coefficients, endpoints, selectors and calibration', function () {
  [null, {}, profile({ baseW: '20' }), profile({ baseW: 0 }), profile({ gainW: -1 }),
    profile({ gainW: Infinity }), profile({ baseW: 900, gainW: 101 }),
    profile({ gamma: NaN }), profile({ gamma: 0.09 }), profile({ gamma: 5.01 }),
    profile({ aplMinPct: undefined }), profile({ aplMaxPct: undefined }),
    profile({ aplMinPct: -1 }), profile({ aplMaxPct: 101 }),
    profile({ aplMinPct: 90 }), profile({ aplMinPct: 91 }), profile({ mode: '' }),
    profile({ dynamicRange: 'unknown' }), profile({ energySaving: null }),
    profile({ calibration: 'measured' }), profile({ calibration: undefined })].forEach(function (p) {
    assert.strictEqual(create([profile({ mode: 'other' }), p]), null);
  });
});

test('duplicate tuples invalidate the list; exact tuple selects its own coefficients', function () {
  assert.strictEqual(create([profile(), profile({ baseW: 35 })]), null);
  var other = profile({ mode: 'standard', dynamicRange: 'hdr', energySaving: 'auto',
    baseW: 35, calibration: 'external-meter' });
  var run = create([other, profile()]);
  assert.strictEqual(run(active, pic, sample(50), now).watts, 30);
  var hdr = { returnValue: true, dimension: { dynamicRange: 'hdr' },
    settings: { pictureMode: 'standard', energySaving: 'auto', backlight: 50 } };
  var result = run(active, hdr, sample(50), now);
  assert.strictEqual(result.watts, 45);
  assert.strictEqual(result.calibration, 'declared_external_meter');
  assert.deepStrictEqual(result.profile, { mode: 'standard', dynamicRange: 'hdr', energySaving: 'auto' });
  hdr.dimension.dynamicRange = 'dolbyHdr';
  assert.strictEqual(run(active, hdr, sample(50), now), null);
  assert.strictEqual(create([profile({ mode: 'standard', dynamicRange: 'dolbyHdr', energySaving: 'auto' })])(
    active, hdr, sample(50), now).watts, 30);
});

test('file profiles can carry extra metadata without changing the estimate', function () {
  var run = create([profile({ note: { meter: 'fixture' } })]);
  assert.deepStrictEqual(run(active, pic, sample(50), now), estimate(50));
});

test('formula, metadata, and clipped limited-domain endpoints', function () {
  assert.deepStrictEqual(estimate(50), { kind: 'experimental_power_estimate', calibration: 'experimental',
    sampledAtMs: now, watts: 30, normalizedApl: 0.5,
    profile: { mode: 'cinema', dynamicRange: 'sdr', energySaving: 'off' } });
  [0, 10].forEach(function (pct) {
    assert.strictEqual(estimate(pct).normalizedApl, 0);
    assert.strictEqual(estimate(pct).watts, 20);
  });
  [90, 100].forEach(function (pct) {
    assert.strictEqual(estimate(pct).normalizedApl, 1);
    assert.strictEqual(estimate(pct).watts, 60);
  });
  var full = create([profile({ aplMinPct: 0, aplMaxPct: 100 })]);
  assert.strictEqual(full(active, pic, sample(25), now).watts, 22.5);
});

test('only finite, recent APL is usable; static content is not a fault', function () {
  var run = create([profile()]);
  [null, sample(101), sample(-1), sample(NaN), sample('50'), sample(50, -1), sample(50, 5000),
    { aplPct: 50 }, { aplPct: 50, sampledAtMs: 0 }].forEach(function (apl) {
    assert.strictEqual(run(active, pic, apl, now), null);
  });
  var fresh = run(active, pic, sample(50, 4999), now);
  assert.strictEqual(fresh.sampledAtMs, 5001);
  assert.deepStrictEqual(fresh, run(active, pic, sample(50, 4999), now));
});

test('only trusted active visible state and complete raw picture settings qualify', function () {
  var run = create([profile()]);
  [null, { raw: 'Screen Off', systemOn: true, screenOn: false },
    { raw: 'Standby', systemOn: false, screenOn: false },
    { raw: 'Screen Saver', systemOn: true, screenOn: true },
    { raw: 'Active', systemOn: true, screenOn: null }].forEach(function (state) {
    assert.strictEqual(run(state, pic, sample(50), now), null);
  });
  [null, {}, { returnValue: false, dimension: pic.dimension, settings: pic.settings },
    { returnValue: true, settings: pic.settings }].forEach(function (reply) {
    assert.strictEqual(run(active, reply, sample(50), now), null);
  });
  [[undefined, 'cinema', 'off'], ['50px', 'cinema', 'off'], [101, 'cinema', 'off'],
    [false, 'cinema', 'off'], [50, undefined, 'off'], [50, 'cinema', undefined],
    [50, 'Cinema', 'off']].forEach(function (values) {
    var reply = { returnValue: true, dimension: pic.dimension,
      settings: { backlight: values[0], pictureMode: values[1], energySaving: values[2] } };
    assert.strictEqual(run(active, reply, sample(50), now), null);
  });
  var black = { returnValue: true, dimension: pic.dimension,
    settings: { backlight: 0, pictureMode: 'cinema', energySaving: 'off' } };
  assert.strictEqual(run(active, black, sample(50), now).watts, 20);
});

console.log(count + '/' + count + ' power-model cases passed');
