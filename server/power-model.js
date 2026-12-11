/* Experimental model of active TV draw. Without user profiles it falls back
 * to one built-in, uncalibrated profile for whatever the TV is showing. */
var MAX_PROFILES = 16;
var BUILT_IN = { baseW: 55, gainW: 100, gamma: 1, aplMinPct: 0, aplMaxPct: 100, calibration: 'experimental' };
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

function validateConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      typeof config.enabled !== 'boolean' ||
      (config.profiles !== undefined && !Array.isArray(config.profiles)) ||
      (config.profiles && config.profiles.length > MAX_PROFILES)) return null;
  var keys = Object.create(null);
  var profiles = [];
  for (var i = 0; i < (config.profiles || []).length; i++) {
    var p = config.profiles[i];
    if (!p || !inRange(p.baseW, 0, MAX_WATTS) || p.baseW === 0 ||
        !inRange(p.gainW, 0, MAX_WATTS - p.baseW) || !inRange(p.gamma, 0.1, 5) ||
        !inRange(p.aplMinPct, 0, 100) || !inRange(p.aplMaxPct, 0, 100) || p.aplMinPct >= p.aplMaxPct ||
        (p.calibration !== 'experimental' && p.calibration !== 'external-meter')) return null;
    var key = profileKey(p.mode, p.dynamicRange, p.energySaving);
    if (!key || keys[key]) return null;
    keys[key] = true;
    profiles.push({ mode: p.mode, dynamicRange: p.dynamicRange, energySaving: p.energySaving,
      baseW: p.baseW, gainW: p.gainW, gamma: p.gamma, aplMinPct: p.aplMinPct,
      aplMaxPct: p.aplMaxPct, calibration: p.calibration });
  }
  return { enabled: config.enabled, profiles: profiles };
}

function create(config) {
  if (!config || config.enabled !== true) return null;
  var validated = validateConfig(config);
  if (!validated) return null;
  var profiles = Object.create(null);
  var automatic = validated.profiles.length === 0;
  validated.profiles.forEach(function (p) {
    profiles[profileKey(p.mode, p.dynamicRange, p.energySaving)] = p;
  });

  return function estimate(power, picture, sample, now) {
    if (!power || power.systemOn !== true || power.screenOn !== true ||
        typeof power.raw !== 'string' || power.raw.toLowerCase() !== 'active' ||
        !isRecent(sample, now) || !inRange(sample.aplPct, 0, 100) ||
        !picture || picture.returnValue !== true || !picture.dimension || !picture.settings) return null;

    var mode = picture.settings.pictureMode;
    var range = picture.dimension.dynamicRange;
    var saving = picture.settings.energySaving;
    var key = profileKey(mode, range, saving);
    var p = key && (profiles[key] || (automatic && BUILT_IN));
    var backlight = picture.settings.backlight;
    if (typeof backlight === 'string' && /^\d+(?:\.\d+)?$/.test(backlight)) backlight = Number(backlight);
    if (!p || !inRange(backlight, 0, 100)) return null;

    var apl = Math.max(0, Math.min(1, (sample.aplPct - p.aplMinPct) / (p.aplMaxPct - p.aplMinPct)));
    var result = {
      kind: 'experimental_power_estimate',
      calibration: p.calibration === 'external-meter' ? 'declared_external_meter' : 'experimental',
      sampledAtMs: sample.sampledAtMs,
      watts: p.baseW + p.gainW * Math.pow(apl, p.gamma) * (backlight / 100),
      normalizedApl: apl,
      profile: { mode: mode, dynamicRange: range, energySaving: saving }
    };
    if (p === BUILT_IN) result.source = 'built-in uncalibrated profile';
    return result;
  };
}

exports.create = create;
exports.isRecent = isRecent;
exports.validateConfig = validateConfig;
