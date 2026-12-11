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
function dashboard() {
  const elements = new Map();
  const intervals = new Map();
  const requests = [];
  let serial = 0;
  let clock = now;
  let reply = stats(null);
  class DashboardDate extends Date { static now() { return clock; } }

  function element(textContent = '') {
    const classes = new Set();
    const attributes = new Map();
    const node = {
      textContent, innerHTML: '',
      dataset: {}, style: {},
      classList: {
        add: c => classes.add(c), remove: c => classes.delete(c),
        contains: c => classes.has(c),
        toggle: (c, on) => on ? classes.add(c) : classes.delete(c)
      },
      getAttribute: k => attributes.get(k), hasAttribute: k => attributes.has(k),
      setAttribute: (k, v) => attributes.set(k, v), removeAttribute: k => attributes.delete(k),
      addEventListener() {}, querySelectorAll: () => []
    };
    return node;
  }

  function register(markup) {
    for (const [, id, content] of markup.matchAll(/\bid="([^"$]+)"[^>]*>([^<]*)/g)) {
      elements.set(id, element(content));
    }
  }
  register(html.split('<script>')[0]);
  const body = element();
  const root = element();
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
    window: { innerWidth: 1000, addEventListener() {} },
    location: { href: 'http://dashboard.test/', search: '' }, URL, URLSearchParams,
    sessionStorage: { getItem: () => null },
    localStorage: { getItem: () => null, setItem() {} },
    Date: DashboardDate,
    matchMedia: () => ({ matches: true }),
    setInterval: (run, delay) => { intervals.set(++serial, { run, delay }); return serial; },
    clearInterval: id => intervals.delete(id),
    fetch: async (path, options) => {
      requests.push([path, options.cache, options.method || 'GET']);
      if (reply instanceof Error) throw reply;
      return reply;
    }
  }, { filename: 'server/assets/ui.html' });

  return {
    elements, intervals, requests, body,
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
