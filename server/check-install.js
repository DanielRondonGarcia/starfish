/* Read-only dashboard preflight. Also reads a proposed local config when run with --settings. */
var fs = require('fs');
var remoteConfig = '/var/lib/marmota-tv/config.json';

function readPort(file) {
  var settings;
  try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') throw e;
    throw new Error('Cannot read the Marmota configuration');
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('Invalid Marmota configuration');
  }
  if (settings.web && settings.web.enabled === false) return 0;
  var port = settings.port === undefined ? 8090 : settings.port;
  if (typeof port !== 'number' || port !== Math.floor(port) || port < 1 || port > 65535) {
    throw new Error('Dashboard port must be an integer between 1 and 65535');
  }
  return port;
}

function portListening(file, port) {
  var raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) {
    if (file === '/proc/net/tcp6' && e.code === 'ENOENT') return false;
    throw new Error('Cannot check dashboard listeners in ' + file);
  }
  return raw.split('\n').some(function (line) {
    var fields = line.trim().split(/\s+/);
    return fields[3] === '0A' && parseInt(fields[1].split(':')[1], 16) === port;
  });
}

try {
  var port;
  if (process.argv[2] === '--settings') {
    port = readPort(process.argv[3]);
  } else {
    var source = 'existing';
    try { port = readPort(remoteConfig); }
    catch (e) {
      if (e.code !== 'ENOENT') throw e;
      source = 'new';
      port = process.argv[2] === 'detect' ? null : Number(process.argv[2]);
    }
    if (port === null) {
      console.log('missing');
    } else {
      if (port && (portListening('/proc/net/tcp', port) || portListening('/proc/net/tcp6', port))) {
        throw new Error('Dashboard port ' + port + ' is already in use');
      }
      console.log(source + ' ' + port);
    }
  }
  if (process.argv[2] === '--settings') console.log(port);
} catch (e) {
  console.error(e.message + '; nothing was changed.');
  process.exitCode = 1;
}
