var fs = require('fs');
var cp = require('child_process');
var execFile = cp.execFile;
var readFileSync = fs.readFileSync;
var existsSync = fs.existsSync;
var fixture = process.env.TV_FIXTURE || '';
var states = { fixture_screen_off: 'Screen Off', fixture_saver: 'Screen Saver', fixture_apl: 'Active', fixture_apl_missing: 'Active' };
var energy = /^fixture_energy_(.+)$/.exec(fixture);
var readFile = fs.readFile;
var writeFile = fs.writeFile;
var mqttSample = 'active';
var clockOffset = 0;
if (fixture === 'fixture_energy_mqtt' || fixture === 'fixture_energy_mqtt_stale') {
  var now = Date.now;
  var interval = setInterval;
  var publishTick;
  Date.now = function () { return now() + clockOffset; };
  global.setInterval = function (fn, delay) {
    if (delay === 4321) { publishTick = fn; return; }
    return interval.apply(this, arguments);
  };
  process.on('message', function (sample) {
    mqttSample = sample;
    clockOffset += 6000;
    publishTick();
  });
  fs.writeFile = function (file, data, cb) {
    if (file === '/var/run/marmota-tv.beat') return process.nextTick(cb);
    return writeFile.apply(this, arguments);
  };
}
var histogram = readFileSync(require('path').join(__dirname, 'histo0.txt'), 'utf8');
fs.readFile = function (file, encoding, cb) {
  if (file !== '/proc/lg/pe/histo0' || fixture.indexOf('fixture_') !== 0) return readFile.apply(this, arguments);
  console.log('histogram read');
  process.nextTick(function () {
    if (fixture === 'fixture_apl_missing' || mqttSample === 'missing') {
      return cb(new Error('fixture histogram not available'));
    }
    cb(null, histogram);
    // finishStats has built both values; advance time before the remaining
    // async stats reads complete and MQTT has a chance to send them.
    if (fixture === 'fixture_energy_mqtt_stale') clockOffset += 5000;
  });
};
if (fixture.indexOf('fixture_') === 0) {
  cp.execFile = function (file, args, options, cb) {
    if (fixture === 'fixture_foreign_mounts' && /^\/bin\/(mount|umount|rm)$/.test(file)) {
      console.log('unexpected mount mutation: ' + file);
      return process.nextTick(function () { cb(null, ''); });
    }
    if (file !== '/usr/bin/luna-send') return execFile.apply(this, arguments);
    var power = args.indexOf('luna://com.webos.service.tvpower/power/getPowerState') >= 0;
    var state = energy ? (energy[1] === 'blanked' || mqttSample === 'blanked' ? 'Screen Off' : 'Active') : states[fixture];
    var response = power && state ? { returnValue: true, state: state } :
      { returnValue: false, state: 'Active' };
    if (power && energy) console.log('power state read');
    if (energy || fixture === 'fixture_picture_primary' || fixture === 'fixture_picture_fallback') {
      var primary = args.indexOf('luna://com.webos.service.settings/getSystemSettings');
      var alternate = args.indexOf('luna://com.webos.settingsservice/getSystemSettings');
      var payload = JSON.parse(args[args.length - 1]);
      if (payload.category === 'picture' && (primary >= 0 || alternate >= 0)) {
        if (energy) {
          response = { returnValue: true, dimension: { dynamicRange: 'sdr' },
            settings: { pictureMode: 'standard', backlight: '50', energySaving: 'off' } };
          if (energy[1] === 'backlight') delete response.settings.backlight;
          if (energy[1] === 'mode') delete response.settings.pictureMode;
          if (energy[1] === 'range') delete response.dimension;
          if (energy[1] === 'saving') delete response.settings.energySaving;
        } else if (primary >= 0 && fixture === 'fixture_picture_fallback') {
          response = { returnValue: false, settings: { backlight: '5' } };
        } else {
          response = {
            returnValue: true,
            dimension: { dynamicRange: 'sdr' },
            settings: { pictureMode: 'cinema', backlight: primary >= 0 ? '70' : '80', energySaving: 'auto' }
          };
        }
      }
    }
    process.nextTick(function () { cb(null, JSON.stringify(response)); });
  };
  fs.existsSync = function (file) {
    if (fixture === 'fixture_foreign_mounts' &&
        /^\/var\/lib\/marmota-tv\/(adblock_enabled|adblock_hosts|screensaver)$/.test(file)) return true;
    return existsSync.apply(this, arguments);
  };
  fs.readFileSync = function (file) {
    if (fixture === 'fixture_foreign_mounts') {
      if (file === '/etc/hosts') return '127.0.0.1 localhost';
      if (file === '/proc/mounts') return 'tmpfs /etc/hosts tmpfs rw 0 0\n' +
        'tmpfs /usr/palm/applications/com.webos.app.screensaver tmpfs rw 0 0\n';
      if (file === '/proc/self/mountinfo') return '34 1 0:20 / /etc/hosts rw - tmpfs tmpfs rw\n';
    }
    if (file === '/proc/lg/pm/status') {
      return 'cpuavs_current(mA): 71\ncoreavs_current(mA): 177\n';
    }
    return readFileSync.apply(this, arguments);
  };
}
