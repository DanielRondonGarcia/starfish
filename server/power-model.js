/* Experimental model of active TV draw. It has no default coefficients. */
var MAX_PROFILES = 16;
var MAX_WATTS = 1000;
var MAX_SAMPLE_AGE_MS = 5000;

function inRange(value, min, max) {
  return typeof value === 'number' && value >= min && value <= max;
}

function token(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

function profileKey(mode, range, saving) {
  if (!token(mode) || !token(saving) ||
      (range !== 'sdr' && range !== 'hdr' && range !== 'dolbyHdr')) return null;
  return mode + '|' + range + '|' + saving;
}

function isRecent(sample, now) {
  if (!sample || !inRange(sample.sampledAtMs, 1, Number.MAX_VALUE) ||
      !inRange(now, 1, Number.MAX_VALUE)) return false;
  var age = now - sample.sampledAtMs;
  return age >= 0 && age < MAX_SAMPLE_AGE_MS;
}

function create(config) {
  if (!config || config.enabled !== true || !Array.isArray(config.profiles) ||
      !config.profiles.length || config.profiles.length > MAX_PROFILES) return null;
  var profiles = Object.create(null);
  for (var i = 0; i < config.profiles.length; i++) {
    var p = config.profiles[i];
    if (!p || !inRange(p.baseW, 0, MAX_WATTS) || p.baseW === 0 ||
        !inRange(p.gainW, 0, MAX_WATTS - p.baseW) || !inRange(p.gamma, 0.1, 5) ||
        !inRange(p.aplMinPct, 0, 100) || !inRange(p.aplMaxPct, 0, 100) || p.aplMinPct >= p.aplMaxPct ||
        (p.calibration !== 'experimental' && p.calibration !== 'external-meter')) return null;
    var key = profileKey(p.mode, p.dynamicRange, p.energySaving);
    if (!key || profiles[key]) return null;
    profiles[key] = { baseW: p.baseW, gainW: p.gainW, gamma: p.gamma,
      aplMinPct: p.aplMinPct, aplMaxPct: p.aplMaxPct, calibration: p.calibration };
  }

  return function estimate(power, picture, sample, now) {
    if (!power || power.systemOn !== true || power.screenOn !== true ||
        typeof power.raw !== 'string' || power.raw.toLowerCase() !== 'active' ||
        !isRecent(sample, now) || !inRange(sample.aplPct, 0, 100) ||
        !picture || picture.returnValue !== true || !picture.dimension || !picture.settings) return null;

    var mode = picture.settings.pictureMode;
    var range = picture.dimension.dynamicRange;
    var saving = picture.settings.energySaving;
    var key = profileKey(mode, range, saving);
    var p = key && profiles[key];
    var backlight = picture.settings.backlight;
    if (typeof backlight === 'string' && /^\d+(?:\.\d+)?$/.test(backlight)) backlight = Number(backlight);
    if (!p || !inRange(backlight, 0, 100)) return null;

    var apl = Math.max(0, Math.min(1, (sample.aplPct - p.aplMinPct) / (p.aplMaxPct - p.aplMinPct)));
    return {
      kind: 'experimental_power_estimate',
      calibration: p.calibration === 'external-meter' ? 'declared_external_meter' : 'experimental',
      sampledAtMs: sample.sampledAtMs,
      watts: p.baseW + p.gainW * Math.pow(apl, p.gamma) * (backlight / 100),
      normalizedApl: apl,
      profile: { mode: mode, dynamicRange: range, energySaving: saving }
    };
  };
}

exports.create = create;
exports.isRecent = isRecent;
