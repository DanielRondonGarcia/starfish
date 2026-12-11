const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const html = readFileSync(join(__dirname, '../server/assets/ui.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const valueId = 'estimated-power';
const detailId = 'estimated-power-detail';
const unavailable = ['Unavailable', 'Requires opt-in, a matching profile and a fresh sample.'];
const now = 20000;
const energyIds = ['energy-apl', 'energy-histogram-summary', 'energy-power-state', 'energy-profile', 'energy-normalized-apl'];
const noSignal = ['Unavailable', 'Histogram unavailable.'];
const noEnergy = [...noSignal, 'Unavailable', 'Unavailable', 'Unavailable'];
const active = { raw: 'Active', label: 'On', systemOn: true, screenOn: true };
const bins = Array.from({ length: 32 }, (_, i) => i === 2 ? 10 : i === 31 ? 40 : 0);
const sample = { bins, aplPct: 80.3125, sampledAtMs: now };

// Run the actual inline dashboard script with only browser I/O stubbed.
function dashboard(token = '') {
  const elements = new Map();
  const intervals = new Map();
  const requests = [];
  const settingsRequests = [];
  let settingsReply = { ok: false, status: 503, json: async () => ({ ok: false }) };
  let serial = 0;
  let clock = now;
  let reply = stats(null);
  class DashboardDate extends Date { static now() { return clock; } }

  function element(textContent = '') {
    const classes = new Set();
    const attributes = new Map();
    const handlers = new Map();
    const node = {
      textContent, innerHTML: '',
      focus() {},
      children: [],
      dataset: {}, style: {},
      classList: {
        add: c => classes.add(c), remove: c => classes.delete(c),
        contains: c => classes.has(c),
        toggle: (c, on) => on ? classes.add(c) : classes.delete(c)
      },
      getAttribute: k => attributes.get(k), hasAttribute: k => attributes.has(k),
      setAttribute: (k, v) => attributes.set(k, v), removeAttribute: k => attributes.delete(k),
      addEventListener: (name, handler) => handlers.set(name, handler),
      dispatch: name => handlers.get(name)({ preventDefault() {} }), querySelectorAll: () => []
    };
    return node;
  }

  function register(markup) {
    for (const m of markup.matchAll(/\bid="([^"$]+)"[^>]*>/g)) {
      const tag = markup.slice(markup.lastIndexOf('<', m.index), m.index) + m[0], start = m.index + m[0].length;
      const node = element(markup.slice(start, markup.indexOf('<', start)));
      const value = /\bvalue="([^"]*)"/.exec(tag);
      if (value) node.value = value[1];
      if (/<select\b/.test(tag)) {
        const options = markup.slice(start, markup.indexOf('</select>', start));
        const selected = /<option value="([^"]*)"[^>]*\bselected\b/.exec(options);
        node.value = (selected || /<option value="([^"]*)"/.exec(options) || [])[1];
      }
      elements.set(m[1], node);
    }
  }
  register(html.split('<script>')[0]);
  const body = element();
  const root = element();
  const win = { innerWidth: 1000, addEventListener() {} };
  const state = elements.get('state');
  state.querySelector = () => element();
  elements.get('source').parentElement = element();
  Object.defineProperty(elements.get('readouts'), 'innerHTML', { set: register });
  for (const id of [valueId, detailId, ...energyIds]) {
    const node = elements.get(id);
    if (node) Object.defineProperty(node, 'innerHTML', {
      set() { assert.fail('Render ' + id + ' as text, not HTML'); }
    });
  }

  runInNewContext(script, {
    document: {
      body, documentElement: root, getElementById: id => elements.get(id) || null,
      querySelector: () => null, querySelectorAll: () => [], addEventListener() {}
    },
    window: win,
    location: { href: 'http://dashboard.test/', search: '' }, URL, URLSearchParams,
    sessionStorage: { getItem: () => token },
    localStorage: { getItem: () => null, setItem() {} },
    Date: DashboardDate,
    matchMedia: () => ({ matches: true }),
    setInterval: (run, delay) => { intervals.set(++serial, { run, delay }); return serial; },
    clearInterval: id => intervals.delete(id),
    fetch: async (path, options) => {
      if (path.startsWith('/api/energy-settings')) {
        settingsRequests.push({ path, method: options.method || 'GET', body: options.body });
        if (settingsReply instanceof Error) throw settingsReply;
        return settingsReply;
      }
      requests.push([path, options.cache, options.method || 'GET']);
      if (reply instanceof Error) throw reply;
      return reply;
    }
  }, { filename: 'server/assets/ui.html' });

  const profileRows = elements.get('energy-settings-profiles');
  Object.defineProperty(profileRows, 'innerHTML', {
    set(markup) { for (const id of elements.keys()) if (id.startsWith('ep-')) elements.delete(id); register(markup); },
    get: () => ''
  });
  return {
    elements, intervals, requests, body, settingsRequests, win,
    settingsReply(status, data) {
      settingsReply = { ok: status >= 200 && status < 300, status, json: async () => data };
    },
    read: () => [valueId, detailId].map(id => elements.get(id)?.textContent),
    energy: () => energyIds.map(id => elements.get(id)?.textContent),
    chart: () => elements.get('energy-histogram')?.innerHTML,
    advance: ms => { clock += ms; },
    refresh(response) {
      reply = response;
      assert.equal(intervals.size, 1);
      return intervals.values().next().value.run();
    }
  };
}

function stats(energy_estimate, video_luminance, powerState) {
  const payload = { load: 21, mem: { total: 1024, avail: 512 }, swap: { total: 0 }, energy_estimate, video_luminance, powerState };
  return { ok: true, headers: new Headers({ Date: new Date(now).toUTCString() }), json: async () => payload };
}

function estimate(calibration, watts) {
  return {
    kind: 'experimental_power_estimate', calibration, watts, normalizedApl: 0.5,
    profile: { mode: 'cinema', dynamicRange: 'sdr', energySaving: 'off' }, sampledAtMs: now
  };
}

const experimental = estimate('experimental', 42.267);

test('Metrics renders loading, watts and both calibration labels using the existing stats poll', async () => {
  const page = dashboard();
  const panel = html.match(/<section[^>]*id="tab-metrics"[\s\S]*?(?=<section class="panel")/)[0];
  assert.match(panel, /<div class="lbl">Estimated power<\/div>/);
  for (const id of [valueId, detailId]) assert.ok(panel.includes(`id="${id}"`));
  assert.deepEqual(page.read(), ['Loading…', '']);
  await nextTurn();
  assert.deepEqual(page.read(), unavailable);
  assert.deepEqual(Array.from(page.intervals.values(), poll => poll.delay), [2000]);

  await page.refresh(stats(experimental));
  assert.deepEqual(page.read(), ['42.3 W', 'Experimental profile · Not a meter reading']);
  await page.refresh(stats(estimate('declared_external_meter', 57)));
  assert.deepEqual(page.read(), ['57.0 W', 'Declared external-meter calibration · Not a meter reading']);

  assert.equal(page.body.classList.contains('stale'), false);
  assert.equal(page.elements.get('val-cpu').innerHTML, '21<small>%</small>');
  assert.deepEqual(page.requests, Array.from({ length: 3 }, () => ['/api/stats', 'no-store', 'GET']));
});

test('null, invalid or failed refreshes clear both the prior value and its provenance', async () => {
  const page = dashboard();
  await nextTurn();
  const badResponses = [
    stats(null), stats(undefined), stats('42.3'), stats(estimate('experimental', '42.3')),
    stats(estimate('experimental', null)), stats(estimate('experimental', 0)),
    stats(estimate('experimental', Infinity)), stats(estimate('experimental', NaN)),
    stats({ ...experimental, kind: 'meter_reading' }),
    stats(estimate('<img src=x onerror=alert(1)>', 42)),
    { ok: false, status: 503 }, { ok: true, json: async () => { throw new SyntaxError('Invalid JSON'); } },
    new Error('Network down')
  ];
  for (const response of badResponses) {
    await page.refresh(stats(experimental, sample, active));
    assert.deepEqual(page.read(), ['42.3 W', 'Experimental profile · Not a meter reading']);
    assert.equal(page.energy()[0], '80.3%');
    await page.refresh(response);
    assert.deepEqual(page.read(), unavailable);
    assert.deepEqual(page.energy(), noEnergy);
    assert.equal(page.chart(), '');
  }
  assert.equal(page.body.classList.contains('stale'), true);
});

test('an older stats reply cannot restore energy telemetry after a newer refresh fails', async () => {
  const page = dashboard();
  await nextTurn();
  await page.refresh(stats(experimental, sample, active));
  assert.deepEqual(page.read(), [
    '42.3 W', 'Experimental profile · Not a meter reading'
  ]);

  let resolve;
  const earlier = page.refresh({
    ok: true,
    json: () => new Promise(r => { resolve = r; })
  });
  await nextTurn();

  await page.refresh({ ok: false, status: 503 });
  assert.deepEqual(page.read(), unavailable);

  assert.deepEqual(page.energy(), noEnergy);
  assert.equal(page.chart(), '');

  resolve(await stats(experimental, sample, active).json());
  await earlier;
  assert.deepEqual(page.read(), unavailable);
  assert.deepEqual(page.energy(), noEnergy);
  assert.equal(page.chart(), '');
});

test('Energy Monitoring groups the existing estimate with live, accessible signal and power readouts', async () => {
  const page = dashboard();
  const group = html.match(/<section class="grp-sec"[^>]*aria-labelledby="energy-heading"[\s\S]*?<\/section>/)?.[0];
  assert.match(group || '', /id="energy-heading">Energy Monitoring</);
  assert.match(group, /id="energy-histogram" aria-hidden="true"/);
  assert.match(group, /Dark \(0\)[\s\S]*Bright \(31\)/);
  for (const id of [valueId, detailId, ...energyIds]) assert.ok(group.includes(`id="${id}"`));
  assert.equal(html.match(/id="estimated-power"/g).length, 1);
  assert.deepEqual(page.energy(), ['Loading…', '', 'Loading…', 'Loading…', 'Loading…']);
  await nextTurn();
  assert.deepEqual(page.energy(), noEnergy);
  await page.refresh(stats(experimental, sample, active));
  const live = ['80.3%', '32 bins · Peak: bin 31 (40 counts)', 'On', 'cinema · SDR · Energy saving: off', '50.0%'];
  assert.deepEqual(page.energy(), live);
  const bars = Array.from(page.chart().matchAll(/style="height:([\d.]+)%"/g), m => Number(m[1]));
  assert.deepEqual(bars, bins.map(n => n / 40 * 100));
  await page.refresh(stats(experimental, sample, active));
  assert.deepEqual(page.energy(), live, 'Identical valid samples are not treated as stuck');
  assert.deepEqual(page.requests, Array.from({ length: 3 }, () => ['/api/stats', 'no-store', 'GET']));
});

test('invalid and stale samples clear the chart and raw APL without fabricating zero or power state', async () => {
  const page = dashboard();
  await nextTurn();
  for (const bad of [
    undefined, null, { ...sample, sampledAtMs: now - 5000 }, { ...sample, sampledAtMs: now + 1000 },
    { ...sample, sampledAtMs: String(now) }, { ...sample, aplPct: -1 }, { ...sample, aplPct: 101 },
    { ...sample, aplPct: '80' }, { ...sample, aplPct: NaN }, { ...sample, bins: bins.slice(1) },
    { ...sample, bins: [...bins, 0] }, ...[-1, 0.5, Infinity, '2', '<svg>', 2 ** 32].map(n => ({ ...sample, bins: [n, ...bins.slice(1)] })),
    { ...sample, bins: Array(32).fill(0) }
  ]) {
    await page.refresh(stats(null, sample, active));
    assert.equal(page.energy()[0], '80.3%');
    await page.refresh(stats(null, bad, active));
    assert.deepEqual(page.energy(), [...noSignal, 'On', 'Unavailable', 'Unavailable']);
    assert.equal(page.chart(), '');
  }
  await page.refresh(stats(null, { ...sample, sampledAtMs: now - 4999 }, active));
  assert.equal(page.energy()[0], '80.3%');
  await page.refresh(stats(null, sample, { raw: 'ScreenOff', label: 'Screen off', systemOn: true, screenOn: false }));
  assert.deepEqual(page.energy(), [...noSignal, 'Screen off', 'Unavailable', 'Unavailable']);
  assert.equal(page.chart(), '');
});

test('estimate details are optional, validated and cleared independently of raw signal', async () => {
  const page = dashboard();
  await nextTurn();
  const unknown = '<img src=x onerror=alert(1)>';
  await page.refresh(stats({ ...experimental, profile: { ...experimental.profile, dynamicRange: 'dolbyHdr' }, normalizedApl: 0 }, sample, active));
  assert.deepEqual(page.energy().slice(3), ['cinema · Dolby Vision · Energy saving: off', '0.0%']);
  for (const normalizedApl of [undefined, '0.5', -1, 1.01]) {
    await page.refresh(stats({ ...experimental, normalizedApl }, sample, active));
    assert.deepEqual(page.energy().slice(3), ['cinema · SDR · Energy saving: off', 'Unavailable']);
  }
  await page.refresh(stats({ ...experimental, profile: { ...experimental.profile, mode: unknown } }, sample, { label: unknown }));
  assert.deepEqual(page.energy().slice(2), [unknown, 'Unavailable', '50.0%']);
  for (const estimate of [null, { ...experimental, sampledAtMs: now - 5000 }]) {
    await page.refresh(stats(experimental, sample, active));
    await page.refresh(stats(estimate, sample, active));
    assert.deepEqual(page.read(), unavailable);
    assert.deepEqual(page.energy(), ['80.3%', '32 bins · Peak: bin 31 (40 counts)', 'On', 'Unavailable', 'Unavailable']);
  }
});

test('an unanswered refresh does not keep old energy telemetry visible indefinitely', async () => {
  const page = dashboard();
  await nextTurn();
  page.advance(60000); // Browser and TV clocks need not agree.
  await page.refresh(stats(experimental, sample, active));
  assert.equal(page.energy()[0], '80.3%');
  page.advance(5000);
  let resolve;
  const pending = page.refresh({ ok: true, json: () => new Promise(r => { resolve = r; }) });
  await nextTurn();
  assert.deepEqual(page.read(), unavailable);
  assert.deepEqual(page.energy(), noEnergy);
  assert.equal(page.chart(), '');
  resolve(await stats(null).json());
  await pending;
});

test('expired stats cannot revive energy readings when response headers arrive late', async () => {
  const page = dashboard();
  await nextTurn();
  await page.refresh(stats(experimental, sample, active));

  let releaseOlder;
  const older = page.refresh(new Promise(resolve => { releaseOlder = resolve; }));
  for (let i = 0; i < 2; i++) {
    page.advance(2000);
    void page.refresh(new Promise(() => {}));
  }

  page.advance(2000);
  let releaseNewer;
  const newer = page.refresh(new Promise(resolve => { releaseNewer = resolve; }));
  assert.deepEqual(page.energy(), noEnergy);

  releaseOlder(stats(experimental, sample, active));
  await older;
  const afterLateReply = [page.read(), page.energy(), page.chart()];

  releaseNewer({ ok: false, status: 503 });
  await newer;
  assert.deepEqual(afterLateReply, [unavailable, noEnergy, '']);
});

const editorProfile = { mode: 'cinema', dynamicRange: 'sdr', energySaving: 'off',
  baseW: 20, gainW: 80, gamma: 2, aplMinPct: 0, aplMaxPct: 100, calibration: 'experimental' };

function editor(page) {
  const get = id => page.elements.get('energy-' + id);
  const disclosure = get('settings');
  return {
    fields: get('settings-fields'), enabled: get('settings-enabled'), rows: get('settings-profiles'),
    add: get('settings-add'), empty: get('settings-empty'), button: get('settings-save'), status: get('settings-status'),
    field(i, name) { return page.elements.get('ep-' + i + '-' + name); },
    picture(picture) {
      const base = stats(experimental, sample, active);
      return page.refresh({ ...base, json: async () => ({ ...base.json(), picture }) });
    },
    toggle(open) { disclosure.open = open; return disclosure.dispatch('toggle'); },
    submit: () => get('settings-form').dispatch('submit')
  };
}

function editorResponse(writable, enabled, pendingRestart) {
  return { ok: true, writable, pendingRestart, energy: { enabled, profiles: [editorProfile] } };
}

test('energy editor opens on demand, remains unavailable or read-only without write capability', async () => {
  const page = dashboard();
  assert.deepEqual(page.settingsRequests, []);
  assert.match(html, /<label[^>]*for="energy-settings-enabled"[^>]*>Enable experimental power estimate/);
  assert.doesNotMatch(html.split('<script>')[0], /<textarea/);
  assert.match(html, /<button[^>]*type="button"[^>]*id="energy-settings-add"[^>]*disabled/);
  assert.match(html, /<button[^>]*id="energy-settings-save"[^>]*disabled/);
  const form = editor(page);
  await form.toggle(true);
  assert.equal(form.status.textContent, 'Could not load energy settings.');
  assert.equal(form.fields.disabled, true);
  assert.equal(form.button.disabled, true);
  await form.submit();
  assert.deepEqual(page.settingsRequests.map(r => r.method), ['GET']);
  page.settingsReply(200, editorResponse(false, false, true));
  await form.toggle(false);
  await form.toggle(true);
  assert.equal(form.status.textContent, 'Read-only. Saved settings apply after restart.');
  assert.equal(form.field(0, 'mode').value, 'cinema');
  assert.equal(form.field(0, 'dynamicRange').value, 'sdr');
  assert.equal(form.field(0, 'baseW').value, '20');
  assert.equal(form.field(0, 'calibration').value, 'experimental');
  assert.equal(form.empty.hidden, true);
  assert.equal(form.enabled.checked, false);
  assert.equal(form.add.disabled, true);
  assert.equal(form.fields.disabled, true);
  assert.equal(form.button.disabled, true);
  await form.submit();
  assert.deepEqual(page.settingsRequests.map(r => r.method), ['GET', 'GET']);
  assert.equal(page.intervals.size, 1);
});

test('energy editor preserves drafts on failure and reports a save without updating live telemetry', async () => {
  const page = dashboard('fixture token');
  const form = editor(page);
  page.settingsReply(200, editorResponse(true, false, false));
  await form.toggle(true);
  assert.equal(form.enabled.checked, false);
  assert.equal(form.button.disabled, false);
  assert.equal(form.fields.disabled, false);
  await page.refresh(stats(experimental, sample, active));
  const live = page.energy();
  form.enabled.checked = true;
  form.field(0, 'aplMinPct').value = '100';
  await form.submit();
  assert.match(form.status.textContent, /^Profile 1: The two APL values/);
  assert.equal(page.settingsRequests.length, 1);
  assert.equal(form.field(0, 'aplMinPct').value, '100');
  form.field(0, 'aplMinPct').value = '0';
  page.settingsReply(400, { ok: false, error: 'Profile rejected by server.' });
  await form.submit();
  assert.equal(form.status.textContent, 'Profile rejected by server.');
  assert.equal(form.button.disabled, false);
  assert.equal(form.enabled.checked, true);
  assert.equal(form.field(0, 'gainW').value, '80');
  page.settingsReply(200, editorResponse(true, true, true));
  await form.submit();
  assert.equal(form.status.textContent, 'Saved. Applies after restart.');
  assert.equal(form.button.disabled, false);
  assert.deepEqual(page.energy(), live);
  assert.equal(page.intervals.size, 1);
  assert.deepEqual(page.settingsRequests.map(({ path, method, body }) => [path, method, body && JSON.parse(body)]), [
    ['/api/energy-settings?k=fixture%20token', 'GET', undefined],
    ['/api/energy-settings?k=fixture%20token', 'POST', { enabled: true, profiles: [editorProfile] }],
    ['/api/energy-settings?k=fixture%20token', 'POST', { enabled: true, profiles: [editorProfile] }]
  ]);
});

test('profiles are added from the current picture mode without JSON and removed on request', async () => {
  const page = dashboard('fixture token');
  const form = editor(page);
  page.settingsReply(200, editorResponse(true, true, false));
  await form.toggle(true);
  await form.picture({ mode_raw: 'eco', dynamicRange: 'SDR', energySaving: 'auto', backlight: 80 });
  assert.equal(form.add.disabled, false);
  await form.add.dispatch('click');
  assert.equal(form.status.textContent, 'Profile 2 added for eco with uncalibrated starting values. Save to keep it.');
  assert.equal(form.field(1, 'mode').value, 'eco');
  assert.equal(form.field(1, 'dynamicRange').value, 'sdr');
  assert.equal(form.field(1, 'energySaving').value, 'auto');
  assert.equal(form.field(1, 'baseW').value, '55');
  assert.equal(form.field(1, 'gamma').value, '1');
  assert.equal(form.field(1, 'aplMaxPct').value, '100');
  assert.equal(form.field(1, 'calibration').value, 'experimental');
  assert.equal(page.requests.filter(([path]) => path.startsWith('/api/stats')).length, 2, 'no extra poll');

  await form.add.dispatch('click');
  assert.match(form.status.textContent, /^Profile 2 already covers/);
  assert.equal(form.field(2, 'mode'), undefined);

  await form.picture({ mode_raw: 'expert1', dynamicRange: 'HDR10', energySaving: 'off' });
  assert.equal(form.add.disabled, true, 'an unrecognised dynamic range is not guessed');
  assert.match(form.add.title, /does not recognise \(HDR10\)/);

  page.win.marmotaEnergyRemove(0);
  assert.equal(form.status.textContent, 'Profile removed. Save to keep the change.');
  assert.equal(form.field(0, 'mode').value, 'eco');
  assert.equal(form.field(1, 'mode'), undefined);
});

test('adding a profile waits for the TV to report its picture settings', async () => {
  const page = dashboard('fixture token');
  const form = editor(page);
  page.settingsReply(200, { ok: true, writable: true, pendingRestart: false, energy: { enabled: false, profiles: [] } });
  await form.toggle(true);
  assert.equal(form.empty.hidden, false);
  assert.equal(form.field(0, 'mode'), undefined);
  await page.refresh(stats(experimental, sample, active));
  assert.equal(form.add.disabled, true);
  await form.picture({ mode_raw: 'cinema', dynamicRange: 'Dolby Vision', energySaving: 'auto' });
  await form.add.dispatch('click');
  assert.equal(form.field(0, 'mode').value, 'cinema');
  assert.equal(form.field(0, 'dynamicRange').value, 'dolbyHdr');
  assert.equal(form.empty.hidden, true);
});
