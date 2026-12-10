/* Raw video-signal APL. This is not panel luminance or electrical power. */
var BIN_COUNT = 32;
var MAX_BIN_COUNT = 4294967295;

function parse(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 65536) return null;
  var lines = raw.split('\n');
  var bins = [], inY0 = false, weighted = 0, total = 0;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!inY0) {
      if (!/^y0\s*:/.test(line)) continue;
      if (!/^y0\s*:\s*\[32\]\s*:\s*\d+$/.test(line)) return null;
      inY0 = true;
      continue;
    }
    if (!line) continue;
    var row = /^(\d+)\]\s*(.+)$/.exec(line);
    if (!row) {
      if (/^[a-z][a-z0-9]*\s*:/i.test(line)) break;
      return null;
    }
    if (+row[1] !== bins.length) return null;
    var cells = row[2].trim().split(/\s*\|\s*|\s+/);
    for (var j = 0; j < cells.length; j++) {
      if (bins.length >= BIN_COUNT || !/^\d+$/.test(cells[j])) return null;
      var count = Number(cells[j]);
      if (count > MAX_BIN_COUNT) return null;
      total += count;
      weighted += (bins.length + 0.5) * count;
      bins.push(count);
    }
  }
  if (bins.length !== BIN_COUNT || !total) return null;
  return { bins: bins, aplPct: weighted / total / BIN_COUNT * 100 };
}

exports.parse = parse;
