/*
 * Black-box tests for the HTTP API's access gates. Each case starts tvweb.js
 * with its own config on a free port and talks to it over HTTP, so they hold
 * on any machine with node: off the TV every Luna call simply fails, which is
 * enough to tell a refused request from an attempted one.
 *
 * Run: node tests/http.test.js
 */
var assert = require('assert');
var http = require('http');
var fs = require('fs');
var os = require('os');
var path = require('path');
var spawn = require('child_process').spawn;

var SERVER = path.join(__dirname, '..', 'server', 'tvweb.js');
var nextPort = 18900 + Math.floor(Math.random() * 500);

function start(conf, cb) {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marmota-'));
  var file = path.join(dir, 'config.json');
  conf.port = nextPort++;
  conf.host = '127.0.0.1';
  fs.writeFileSync(file, JSON.stringify(conf));
  var fixture = conf.device && conf.device.id || '';
  var stdio = ['ignore', 'pipe', 'pipe'];
  if (fixture === 'fixture_picture_motion_stale_read') stdio.push('ipc');
  var child = spawn(process.execPath, ['-r', path.join(__dirname, 'fixtures', 'tv-telemetry.js'), SERVER, '--config', file], {
    stdio: stdio,
    env: Object.assign({}, process.env, { TV_FIXTURE: fixture })
  });
  var log = '', done = false;
  function onData(d) {
    log += d;
    if (!done && log.indexOf('listening on') !== -1) {
      done = true;
      cb({ port: conf.port, log: function () { return log; }, dir: dir, child: child, stop: function (onStop) {
        if (child.exitCode !== null || child.signalCode !== null) return onStop();
        child.once('exit', onStop);
        child.kill();
      } });
    }
  }
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('exit', function () {
    fs.rmSync(dir, { recursive: true, force: true });
    if (!done) { done = true; throw new Error('server exited before listening:\n' + log); }
  });
}

function req(port, method, p, body, headers, cb) {
  var h = Object.assign({}, headers);
  var data = body === undefined ? null : JSON.stringify(body);
  if (data !== null && !h['Content-Type']) h['Content-Type'] = 'application/json';
  var r = http.request({ host: '127.0.0.1', port: port, method: method, path: p, headers: h }, function (res) {
    var out = '';
    res.on('data', function (d) { out += d; });
    res.on('end', function () {
      var j = null;
      try { j = JSON.parse(out); } catch (e) {}
      cb(res.statusCode, j, out);
    });
  });
  r.on('error', function (e) { throw e; });
  if (data !== null) r.write(data);
  r.end();
}

var cases = [];
function test(name, conf, fn) { cases.push({ name: name, conf: conf, fn: fn }); }

test('fresh install is read-only: control refused with 403, stats readable', {}, function (s, done) {
  req(s.port, 'GET', '/api/caps', undefined, null, function (code, j) {
    assert.equal(code, 200);
    assert.equal(j.allowControl, false);
    assert.equal(j.allowAdmin, false);
    assert.equal(j.allowPower, false);
    req(s.port, 'POST', '/api/control', { action: 'volume', value: 5 }, null, function (code2, j2) {
      assert.equal(code2, 403);
      assert.equal(j2.ok, false);
      assert.equal(j2.error, 'read-only mode: controls are disabled in config');
      req(s.port, 'GET', '/api/stats', undefined, null, function (code3, j3) {
        assert.equal(code3, 200);
        assert.ok(j3 && typeof j3 === 'object');
        done();
      });
    });
  });
});

test('settings stay unwritable in read-only mode', {}, function (s, done) {
  req(s.port, 'POST', '/api/settings', { mqtt: { enabled: false }, device: { id: 'x' } }, null, function (code, j) {
    assert.equal(code, 403);
    assert.equal(j.error, 'read-only mode: controls are disabled in config');
    assert.ok(!fs.existsSync(path.join(s.dir, 'config.json.tmp')));
    done();
  });
});

test('allowControl without a token stays refused', { allowControl: true }, function (s, done) {
  assert.ok(s.log().indexOf('controls need a token') !== -1, 'startup warns about the missing token');
  req(s.port, 'GET', '/api/caps', undefined, null, function (code, j) {
    assert.equal(j.allowControl, false);
    req(s.port, 'POST', '/api/control', { action: 'volume', value: 5 }, null, function (code2, j2) {
      assert.equal(code2, 403);
      assert.equal(j2.error, 'controls need a token: set "token" in config');
      done();
    });
  });
});

test('token is required, in header or query, and a wrong one is refused', { allowControl: true, token: 'sekret-123' }, function (s, done) {
  req(s.port, 'GET', '/api/caps', undefined, null, function (c1, j1) {
    assert.equal(c1, 401);
    assert.equal(j1.error, 'bad or missing token');
    req(s.port, 'GET', '/api/caps', undefined, { 'X-Auth-Token': 'sekret-12' }, function (c2) {
      assert.equal(c2, 401);
      req(s.port, 'GET', '/api/caps', undefined, { 'X-Auth-Token': 'sekret-123' }, function (c3, j3) {
        assert.equal(c3, 200);
        assert.equal(j3.allowControl, true);
        req(s.port, 'GET', '/api/caps?k=sekret-123', undefined, null, function (c4) {
          assert.equal(c4, 200);
          done();
        });
      });
    });
  });
});

test('control with a valid token reaches the action', { allowControl: true, token: 't0k' }, function (s, done) {
  req(s.port, 'POST', '/api/control', { action: 'volume', value: 5 }, { 'X-Auth-Token': 't0k' }, function (code, j) {
    // Off the TV the Luna call fails, but it is attempted rather than refused.
    assert.equal(code, 200);
    assert.notEqual(j.error, 'read-only mode: controls are disabled in config');
    done();
  });
});

var ADMIN = [
  ['serviceMenuLock', { locked: false }],
  ['serviceMenuOpen', { menu: 'inStart' }],
  ['oledProtection', { key: 'gsr', enabled: false }],
  ['screenShift', 'off'],
  ['logoDimming', 'off'],
  ['refresherSchedule', null],
  ['refresherCancel', null],
  ['adblock', 'full'],
  ['consent', { key: 'x', on: true }]
];

test('panel, service-menu, hosts and consent actions need allowAdmin', { allowControl: true, token: 't' }, function (s, done) {
  var i = 0;
  (function next() {
    if (i === ADMIN.length) return done();
    var a = ADMIN[i++];
    req(s.port, 'POST', '/api/control', { action: a[0], value: a[1] }, { 'X-Auth-Token': 't' }, function (code, j) {
      assert.equal(code, 403, a[0]);
      assert.equal(j.error, 'admin actions are disabled (set allowAdmin)', a[0]);
      next();
    });
  })();
});

test('power actions still need allowPower', { allowControl: true, allowAdmin: true, token: 't' }, function (s, done) {
  req(s.port, 'POST', '/api/control', { action: 'reboot' }, { 'X-Auth-Token': 't' }, function (code, j) {
    assert.equal(code, 403);
    assert.equal(j.error, 'power actions disabled (set allowPower)');
    done();
  });
});

test('hosts ad-block needs features.hostsAdblock even with allowAdmin', { allowControl: true, allowAdmin: true, token: 't' }, function (s, done) {
  req(s.port, 'POST', '/api/control', { action: 'adblock', value: 'full' }, { 'X-Auth-Token': 't' }, function (code, j) {
    assert.equal(code, 403);
    assert.equal(j.error, '/etc/hosts ad-block is disabled (set features.hostsAdblock)');
    done();
  });
});

test('cross-origin control is refused', { allowControl: true, token: 't' }, function (s, done) {
  req(s.port, 'POST', '/api/control', { action: 'volume', value: 5 },
      { 'X-Auth-Token': 't', Origin: 'http://evil.example' }, function (code, j) {
    assert.equal(code, 403);
    assert.equal(j.error, 'cross-origin request refused');
    done();
  });
});

test('asset traversal is refused', {}, function (s, done) {
  req(s.port, 'GET', '/assets/..%2f..%2ftvweb.js', undefined, null, function (code) {
    assert.equal(code, 404);
    done();
  });
});

function statsCase(name, fixture, check) {
  test(name, { device: { id: fixture } }, function (s, done) {
    req(s.port, 'GET', '/api/stats', undefined, null, function (code, stats) {
      assert.equal(code, 200);
      check(stats, s);
      done();
    });
  });
}

statsCase('Screen Off preserves a running TV', 'fixture_screen_off', function (stats) {
  assert.deepStrictEqual(stats.powerState, {
    raw: 'Screen Off', label: 'Screen off', systemOn: true, screenOn: false
  });
  assert.strictEqual(stats.screenSaver, false);
  assert.strictEqual(stats.video_luminance, null);
});
statsCase('failed Luna response does not imply a lit screen', 'fixture_failed', function (stats) {
  assert.deepStrictEqual(stats.powerState, {
    raw: null, label: 'Unknown', systemOn: null, screenOn: null
  });
});
statsCase('screen saver remains a distinct active state', 'fixture_saver', function (stats) {
  assert.strictEqual(stats.powerState.systemOn, true);
  assert.strictEqual(stats.powerState.screenOn, true);
  assert.strictEqual(stats.screenSaver, true);
});
statsCase('AVS parameters are not reported as dynamic current', 'fixture_screen_off', function (stats) {
  assert.strictEqual(stats.power, undefined);
  assert.deepStrictEqual(stats.avs, { cpu_parameter_ma: 71, core_parameter_ma: 177 });
});
statsCase('picture settings come from the primary settings service', 'fixture_picture_primary', function (stats) {
  assert.strictEqual(stats.picture.backlight, 70);
});
statsCase('picture settings fall back to com.webos.settingsservice', 'fixture_picture_fallback', function (stats) {
  assert.strictEqual(stats.picture.backlight, 80);
  assert.strictEqual(stats.picture.mode_raw, 'cinema');
});
function processingCase(name, scenario, checks) {
  test(name, { allowControl: true, token: 't', device: { id: 'fixture_picture_motion_' + scenario } }, function (s, done) {
    var i = 0;
    function next() {
      if (i === checks.length) return done();
      var step = checks[i++];
      var control = typeof step[0] === 'string';
      req(s.port, control ? 'POST' : 'GET', control ? '/api/control' : '/api/picture-processing',
        control ? { action: step[0], value: step[1] } : undefined, { 'X-Auth-Token': 't' }, function (code, result) {
          assert.strictEqual(code, 200);
          if (control) {
            assert.deepStrictEqual(result, step[2] ? { ok: false, error: step[2] } : { ok: true });
            if (step[3]) assert.ok(!s.log().includes('set {'), s.log());
          } else {
            assert.deepStrictEqual(result, step[0]);
          }
          next();
        });
    }
    next();
  });
}

var tmModes = ['off', 'cinemaClear', 'natural', 'smooth', 'user'];
var srModes = ['off', 'low', 'medium', 'high'];
processingCase('picture processing exposes only readable, selectable options', 'app', [
  [{ truMotion: { value: null, options: [], reason: 'Current setting unavailable' },
     superResolution: { value: 'low', options: srModes, reason: '' } }],
  ['truMotion', 'smooth', 'Current setting unavailable', true]
]);
processingCase('each picture processing control can be enabled and turned off', 'cinema', [
  [{ truMotion: { value: 'off', options: tmModes, reason: '' },
     superResolution: { value: 'low', options: srModes, reason: '' } }],
  ['truMotion', 'natural'], ['superResolution', 'high'],
  [{ truMotion: { value: 'natural', options: tmModes, reason: '' },
     superResolution: { value: 'high', options: srModes, reason: '' } }],
  ['truMotion', 'off'], ['superResolution', 'off'],
  [{ truMotion: { value: 'off', options: tmModes, reason: '' },
     superResolution: { value: 'off', options: srModes, reason: '' } }]
]);
processingCase('Game mode blocks picture processing without writing', 'game', [
  ['truMotion', 'smooth', 'Unavailable in Game mode', true],
  ['superResolution', 'high', 'Unavailable in Game mode', true]
]);
processingCase('unselectable and unknown settings do not write', 'cinema', [
  ['truMotion', 'clear', 'Option unavailable for the active picture profile', true],
  ['superResolution', 'ultra', 'Invalid picture processing value', true]
]);
processingCase('an acknowledged but unapplied picture setting is not a success', 'ignored', [
  ['truMotion', 'smooth', 'The TV did not confirm the change']
]);

function processingWrites(s) {
  return s.log().split('\n').filter(function (line) { return line.indexOf('set {') === 0; }).map(function (line) {
    return JSON.parse(line.slice(4));
  });
}

function gameProcessing(truMotion) {
  return { truMotion: { value: truMotion, options: [], reason: 'Unavailable in Game mode' },
    superResolution: { value: 'low', options: [], reason: 'Unavailable in Game mode' } };
}

test('a picture read held across a confirmed write cannot repopulate the cache', {
  allowControl: true, token: 't', device: { id: 'fixture_picture_motion_stale_read' }
}, function (s, done) {
  var auth = { 'X-Auth-Token': 't' };
  s.child.once('message', function (message) {
    assert.strictEqual(message, 'processing read held');
    req(s.port, 'POST', '/api/control', { action: 'truMotion', value: 'smooth' }, auth, function (code, result) {
      assert.strictEqual(code, 200);
      assert.deepStrictEqual(result, { ok: true });
      s.child.send('release processing read');
    });
  });
  req(s.port, 'GET', '/api/picture-processing', undefined, auth, function (heldCode, held) {
    assert.strictEqual(heldCode, 200);
    assert.strictEqual(held.truMotion.value, 'off');
    req(s.port, 'GET', '/api/picture-processing', undefined, auth, function (code, current) {
      assert.strictEqual(code, 200);
      assert.deepStrictEqual(current, { truMotion: { value: 'smooth', options: tmModes, reason: '' },
        superResolution: { value: 'low', options: srModes, reason: '' } });
      assert.deepStrictEqual(processingWrites(s), [{ category: 'picture', settings: { truMotionMode: 'smooth' },
        dimension: { pictureMode: 'cinema', input: 'hdmi2', dynamicRange: 'sdr' } }]);
      req(s.port, 'POST', '/api/control', { action: 'pictureMode', value: 'game' }, auth, function (modeCode, result) {
        assert.strictEqual(modeCode, 200);
        assert.deepStrictEqual(result, { ok: true });
        req(s.port, 'GET', '/api/picture-processing', undefined, auth, function (gameCode, game) {
          assert.strictEqual(gameCode, 200);
          assert.deepStrictEqual(game, gameProcessing('smooth'));
          done();
        });
      });
    });
  });
});

test('a switch to Game mode during option discovery prevents the picture write', {
  allowControl: true, token: 't', device: { id: 'fixture_picture_motion_profile_race' }
}, function (s, done) {
  var auth = { 'X-Auth-Token': 't' };
  req(s.port, 'POST', '/api/control', { action: 'truMotion', value: 'smooth' }, auth, function (code, result) {
    req(s.port, 'GET', '/api/picture-processing', undefined, auth, function (getCode, current) {
      assert.deepStrictEqual({ code: code, result: result, getCode: getCode, current: current, writes: processingWrites(s) }, {
        code: 200, result: { ok: false, error: 'The active picture profile changed or could not be confirmed' },
        getCode: 200, current: gameProcessing('off'), writes: []
      });
      done();
    });
  });
});

test('startup leaves foreign mounts and legacy staging alone', {
  device: { id: 'fixture_foreign_mounts' }, features: { hostsAdblock: true }
}, function (s, done) {
  req(s.port, 'GET', '/api/stats', undefined, null, function (code) {
    assert.strictEqual(code, 200);
    assert.ok(!/unexpected mount mutation/.test(s.log()), s.log());
    done();
  });
});

test('opt-in hosts control refuses a foreign mount', {
  device: { id: 'fixture_foreign_mounts' }, features: { hostsAdblock: true },
  allowControl: true, allowAdmin: true, token: 't'
}, function (s, done) {
  req(s.port, 'POST', '/api/control', { action: 'adblock', value: 'full' },
    { 'X-Auth-Token': 't' }, function (code, result) {
      assert.strictEqual(code, 200);
      assert.deepStrictEqual(result, { ok: false, error: '/etc/hosts is managed by another mount or ownership is unknown' });
      assert.ok(!/unexpected mount mutation/.test(s.log()), s.log());
      done();
    });
});

test('dashboard describes diagnostics as observation only', {}, function (s, done) {
  req(s.port, 'GET', '/', undefined, null, function (code, json, html) {
    assert.strictEqual(code, 200);
    assert.ok(html.indexOf('Marmota reports diagnostics status and does not stop these services at boot.') >= 0);
    assert.ok(!/kept stopped at boot|Switching one off here keeps it off across reboots/.test(html));
    done();
  });
});

statsCase('active signal includes the sampled APL and histogram', 'fixture_apl', function (stats) {
  assert.strictEqual(stats.video_luminance.aplPct.toFixed(2), '56.31');
  assert.strictEqual(stats.video_luminance.bins.length, 32);
  assert.ok(stats.video_luminance.sampledAtMs > 0);
});
statsCase('missing histogram is unavailable on active screens', 'fixture_apl_missing', function (stats) {
  assert.strictEqual(stats.video_luminance, null);
});
test('disabled APL never reads the histogram', {
  device: { id: 'fixture_apl' }, features: { videoLuminance: false }
}, function (s, done) {
  req(s.port, 'GET', '/api/stats', undefined, null, function (code, stats) {
    assert.strictEqual(code, 200);
    assert.strictEqual(stats.video_luminance, null);
    assert.ok(!/histogram read/.test(s.log()));
    done();
  });
});

var energyProfile = { mode: 'standard', dynamicRange: 'sdr', energySaving: 'off',
  baseW: 20, gainW: 80, gamma: 2, aplMinPct: 0, aplMaxPct: 100, calibration: 'external-meter' };

function energyCase(name, variant, energy, check) {
  test(name, { device: { id: 'fixture_energy_' + variant }, energy: energy }, function (s, done) {
    req(s.port, 'GET', '/api/stats', undefined, null, function (code, stats) {
      assert.strictEqual(code, 200);
      assert.strictEqual((s.log().match(/power state read/g) || []).length, 1);
      check(stats);
      done();
    });
  });
}

function noEstimate(stats) { assert.strictEqual(stats.energy_estimate, null); }
energyCase('energy estimate defaults off with otherwise usable inputs', 'complete', undefined, function (stats) {
  assert.ok(stats.video_luminance);
  noEstimate(stats);
});
energyCase('opt-in alone estimates with the built-in uncalibrated profile', 'complete', { enabled: true }, function (stats) {
  assert.strictEqual(stats.energy_estimate.kind, 'experimental_power_estimate');
  assert.strictEqual(stats.energy_estimate.source, 'built-in uncalibrated profile');
  assert.ok(stats.energy_estimate.watts > 0);
});
var energyEnabled = { enabled: true, profiles: [energyProfile] };
energyCase('opt-in exposes a declared meter-calibrated estimate, not a reading', 'complete',
  energyEnabled, function (stats) {
    var apl = stats.video_luminance.aplPct / 100;
    assert.deepStrictEqual(stats.energy_estimate, { kind: 'experimental_power_estimate',
      calibration: 'declared_external_meter', sampledAtMs: stats.video_luminance.sampledAtMs,
      watts: 20 + 80 * Math.pow(apl, 2) * 0.5, normalizedApl: apl,
      profile: { mode: 'standard', dynamicRange: 'sdr', energySaving: 'off' } });
  });
['backlight', 'mode', 'range', 'saving'].forEach(function (field) {
  energyCase('display defaults do not substitute for missing energy input: ' + field,
    field, energyEnabled, function (stats) {
      assert.ok(stats.picture && stats.video_luminance);
      noEstimate(stats);
    });
});
energyCase('opt-in still leaves a blanked screen without a power estimate', 'blanked', energyEnabled, function (stats) {
  assert.strictEqual(stats.powerState.screenOn, false);
  assert.strictEqual(stats.video_luminance, null);
  noEstimate(stats);
});

var energySettings = '/api/energy-settings';
var energyAuth = { 'X-Auth-Token': 'energy-test-token' };
var energyOff = { enabled: false, profiles: [] };

function energyRequests(s, checks, done) {
  var file = path.join(s.dir, 'config.json');
  var before = fs.readFileSync(file);
  (function next(i) {
    if (i === checks.length) return done(file, before);
    var c = checks[i];
    req(s.port, c[0], c[1] || energySettings, c[2], c[3], function (status, result, raw) {
      assert.strictEqual(status, c[4], raw);
      assert.deepStrictEqual(result, c[5]);
      if (c[0] === 'POST' && status !== 200) {
        assert.deepStrictEqual(fs.readFileSync(file), before);
        assert.deepStrictEqual(fs.readdirSync(s.dir), ['config.json']);
      }
      next(i + 1);
    });
  })(0);
}

function energyError(error) { return { ok: false, error: error }; }
function energyResponse(energy, writable, pendingRestart) {
  return { ok: true, energy: energy, writable: writable, pendingRestart: pendingRestart };
}

test('fresh energy settings are off and read-only', {}, function (s, done) {
  energyRequests(s, [
    ['GET', null, undefined, null, 200, energyResponse(energyOff, false, false)],
    ['POST', null, energyEnabled, null, 403, energyError('read-only mode: controls are disabled in config')]
  ], function () { done(); });
});

test('a valid token with control access saves energy settings without admin access', {
  allowControl: true, token: 'energy-test-token'
}, function (s, done) {
  energyRequests(s, [
    ['GET', null, undefined, energyAuth, 200, energyResponse(energyOff, true, false)],
    ['POST', null, energyEnabled, energyAuth, 200, energyResponse(energyEnabled, true, true)]
  ], function () { done(); });
});

test('energy settings require the API token and reject cross-origin, non-JSON and oversized saves', {
  allowControl: true, allowAdmin: true, token: 'energy-test-token'
}, function (s, done) {
  var badToken = energyError('bad or missing token');
  var badOrigin = energyError('cross-origin request refused');
  energyRequests(s, [
    ['GET', null, undefined, null, 401, badToken],
    ['POST', null, energyEnabled, null, 401, badToken],
    ['POST', null, energyEnabled, { 'X-Auth-Token': 'wrong' }, 401, badToken],
    ['POST', null, energyEnabled, Object.assign({ Origin: 'http://elsewhere.test' }, energyAuth), 403, badOrigin],
    ['POST', null, energyEnabled, Object.assign({ Origin: 'https://127.0.0.1:' + s.port }, energyAuth), 403, badOrigin],
    ['POST', null, energyEnabled, Object.assign({ 'Content-Type': 'application/jsonp' }, energyAuth), 415,
      energyError('Content-Type must be application/json')],
    ['POST', null, { enabled: false, profiles: [], extra: 'é'.repeat(9000) }, energyAuth, 413,
      energyError('energy settings exceed 16384 bytes')]
  ], function () { done(); });
});

test('invalid energy settings never write even when disabled', {
  allowControl: true, allowAdmin: true, token: 'energy-test-token'
}, function (s, done) {
  var bad = energyError('invalid energy settings: use a boolean enabled and 0–16 valid, unique profiles (an empty list selects the built-in profile)');
  var inputs = [null, {}, { enabled: 'true', profiles: [energyProfile] },
    { enabled: true, profiles: [{}] }, { enabled: true, profiles: [energyProfile, energyProfile] },
    { enabled: false, profiles: [Object.assign({}, energyProfile, { gamma: 0 })] },
    { enabled: false, profiles: [Object.assign({}, energyProfile, { mode: { nested: 'standard' } })] }];
  energyRequests(s, inputs.map(function (body) {
    return ['POST', null, body, energyAuth, 400, bad];
  }), function () { done(); });
});

test('energy save projects only supported fields, preserves other settings and does not apply live', {
  allowControl: true, allowAdmin: true, token: 'energy-test-token',
  device: { id: 'fixture_energy_complete', nested: { saved: ['unchanged'] } },
  mqtt: { enabled: false, password: 'fixture-only' },
  futureSetting: { enabled: true, values: [null, 'TV', 12] },
  energy: { enabled: false, profiles: [Object.assign({ extra: { private: 'discard' } }, energyProfile)],
    extra: { private: 'discard' } }
}, function (s, done) {
  var disabledWithProfiles = { enabled: false, profiles: [energyProfile] };
  var submitted = { enabled: true, profiles: [Object.assign({ extra: { credential: 'discard' } }, energyProfile)],
    token: 'ignored', mqtt: { enabled: true }, device: { id: 'ignored' } };
  var sameOrigin = { Origin: 'http://127.0.0.1:' + s.port, 'Content-Type': 'application/json; charset=utf-8' };
  var withToken = energySettings + '?k=energy-test-token';
  energyRequests(s, [
    ['GET', withToken, undefined, null, 200, energyResponse(disabledWithProfiles, true, false)],
    ['POST', withToken, submitted, sameOrigin, 200, energyResponse(energyEnabled, true, true)],
    ['GET', withToken, undefined, null, 200, energyResponse(energyEnabled, true, true)]
  ], function (file, before) {
    var expected = JSON.parse(before);
    expected.energy = energyEnabled;
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file)), expected);
    assert.deepStrictEqual(fs.readdirSync(s.dir), ['config.json']);
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 511, 384);
    req(s.port, 'GET', '/api/stats?k=energy-test-token', undefined, null, function (status, result) {
      assert.strictEqual(status, 200);
      assert.ok(result.video_luminance);
      noEstimate(result);
      energyRequests(s, [
        ['POST', null, disabledWithProfiles, energyAuth, 200, energyResponse(disabledWithProfiles, true, false)]
      ], function () {
        expected.energy = disabledWithProfiles;
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(file)), expected);
        done();
      });
    });
  });
});

test('energy saves refuse invalid existing config files without replacing them', {
  allowControl: true, allowAdmin: true, token: 'energy-test-token'
}, function (s, done) {
  var file = path.join(s.dir, 'config.json');
  var bad = energyError('energy settings unavailable: existing configuration is missing, invalid or unreadable');
  fs.writeFileSync(file, '{"malformed"');
  energyRequests(s, [
    ['GET', null, undefined, energyAuth, 409, bad],
    ['POST', null, energyEnabled, energyAuth, 409, bad]
  ], function () {
    fs.writeFileSync(file, '[]');
    energyRequests(s, [['POST', null, energyEnabled, energyAuth, 409, bad]], function () { done(); });
  });
});

var failed = 0, idx = 0;
(function run() {
  if (idx === cases.length) {
    console.log((cases.length - failed) + '/' + cases.length + ' passed');
    process.exit(failed ? 1 : 0);
  }
  var c = cases[idx++];
  start(c.conf, function (s) {
    var finished = false;
    function finish(err) {
      if (finished) return;
      finished = true;
      s.stop(function () {
        if (err) { failed++; console.log('FAIL ' + c.name + '\n  ' + (err.message || err)); }
        else console.log('ok   ' + c.name);
        run();
      });
    }
    var d = require('domain').create();
    d.on('error', finish);
    d.run(function () { c.fn(s, function () { finish(); }); });
    setTimeout(function () { finish(new Error('timeout')); }, 8000);
  });
})();
