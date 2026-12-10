var fs = require('fs');
var cp = require('child_process');
var execFile = cp.execFile;
var readFileSync = fs.readFileSync;
var fixture = process.env.TV_FIXTURE || '';
var states = { fixture_screen_off: 'Screen Off', fixture_saver: 'Screen Saver' };
if (fixture.indexOf('fixture_') === 0) {
  cp.execFile = function (file, args, options, cb) {
    if (file !== '/usr/bin/luna-send') return execFile.apply(this, arguments);
    var power = args.indexOf('luna://com.webos.service.tvpower/power/getPowerState') >= 0;
    var response = power && states[fixture] ? { returnValue: true, state: states[fixture] } :
      { returnValue: false, state: 'Active' };
    process.nextTick(function () { cb(null, JSON.stringify(response)); });
  };
  fs.readFileSync = function (file) {
    if (file === '/proc/lg/pm/status') {
      return 'cpuavs_current(mA): 71\ncoreavs_current(mA): 177\n';
    }
    return readFileSync.apply(this, arguments);
  };
}
