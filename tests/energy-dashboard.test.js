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

// Run the actual inline dashboard script with only browser I/O stubbed.
function dashboard() {
  const elements = new Map();
  const intervals = new Map();
  const requests = [];
  let serial = 0;
  let reply = stats(null);

  function element(textContent = '') {
    const classes = new Set();
    const attributes = new Map();
    const node = {
      textContent,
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
  for (const id of [valueId, detailId]) {
    const node = elements.get(id);
    if (node) Object.defineProperty(node, 'innerHTML', {
      set() { assert.fail('Render the estimate as text, not HTML'); }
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
    read: () => [valueId, detailId].map(id => {
      assert.ok(elements.has(id), 'Missing Metrics readout: ' + id);
      return elements.get(id).textContent;
    }),
    refresh(response) {
      reply = response;
      assert.equal(intervals.size, 1);
      return intervals.values().next().value.run();
    }
  };
}

function stats(energy_estimate) {
  const payload = { load: 21, mem: { total: 1024, avail: 512 }, swap: { total: 0 }, energy_estimate };
  return { ok: true, json: async () => payload };
}

function estimate(calibration, watts) {
  return {
    kind: 'experimental_power_estimate', calibration, watts, normalizedApl: 0.5,
    profile: { mode: 'cinema', dynamicRange: 'sdr', energySaving: 'off' }, sampledAtMs: 10000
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
    await page.refresh(stats(experimental));
    assert.deepEqual(page.read(), ['42.3 W', 'Experimental profile · Not a meter reading']);
    await page.refresh(response);
    assert.deepEqual(page.read(), unavailable);
  }
  assert.equal(page.body.classList.contains('stale'), true);
});

test('an older stats reply cannot restore an estimate after a newer refresh fails', async () => {
  const page = dashboard();
  await nextTurn();
  await page.refresh(stats(experimental));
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

  resolve(await stats(experimental).json());
  await earlier;
  assert.deepEqual(page.read(), unavailable);
});
