var assert = require('assert');
var path = require('path');
var fs = require('fs');
var parse = require('../server/luminance').parse;
var real = fs.readFileSync(path.join(__dirname, 'fixtures', 'histo0.txt'), 'utf8');

function histogram(bins) {
  return ' y0: [32]:0\n 0] ' + bins.slice(0, 16).join(' ') + '\n16] ' + bins.slice(16).join(' ');
}
var sample = parse(real + ' y1: [32]:0\n 0] 9\n');
assert.strictEqual(sample.bins.length, 32);
assert.deepStrictEqual(sample.bins.slice(0, 2), [331, 400]);
assert.strictEqual(sample.bins[31], 926);
assert.strictEqual(sample.aplPct.toFixed(2), '56.31');
var c5 = fs.readFileSync(path.join(__dirname, 'fixtures', 'histo0-c5-y0.txt'), 'utf8');
assert.strictEqual(parse(c5).aplPct.toFixed(2), '36.89');

var bins = Array(32).fill(0);
assert.strictEqual(parse(histogram(bins)), null);
bins[0] = 10;
assert.strictEqual(parse(histogram(bins)).aplPct, 1.5625);
bins[0] = 0;
bins[31] = 10;
assert.strictEqual(parse(histogram(bins)).aplPct, 98.4375);
bins[0] = 10;
assert.strictEqual(parse(histogram(bins)).aplPct, 50);
assert.deepStrictEqual(parse(real), parse(real), 'static content gives a valid repeated sample');

[
  '', real.replace('y0:', 'y1:'), real.replace('[32]', '[31]'), real.replace(' 926', ''),
  real.replace(' 926', ' 926 1'), real.replace('16]', '15]'), real.replace(' 926', ' -1'),
  real.replace(' 926', ' 1e3'), real + '32] 1\n'
].forEach(function (text) { assert.strictEqual(parse(text), null); });
console.log('APL fixture, weighted boundaries and malformed-input checks passed');
