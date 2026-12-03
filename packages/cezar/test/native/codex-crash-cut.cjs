// Loaded only by the disposable cockpit with node --require. All other processes run uninstrumented.
const fs = require('node:fs');
const { join } = require('node:path');
const append = fs.appendFileSync;
const { CEZ_CRASH_TRIAL: root, CEZ_CRASH_BOUNDARY: boundary } = process.env;
fs.appendFileSync = function (file, data, ...rest) {
  if (typeof file !== 'string' || !file.startsWith(join(root, 'home/managers/')) || !file.endsWith('/chat.ndjson')) {
    return append.call(this, file, data, ...rest);
  }
  const message = JSON.parse(data);
  const hit = message.kind === 'user' && message.text === 'T5 fixture order' && message.terminalDelivery?.status === boundary;
  if (hit && boundary === 'accepted') crash(message);
  const result = append.call(this, file, data, ...rest);
  if (hit && boundary !== 'accepted') crash(message);
  return result;
};
function crash(message) {
  fs.writeFileSync(join(root, 'cut.json'), JSON.stringify({ pid: process.pid, message }), { flag: 'wx' });
  process.kill(process.pid, 'SIGKILL');
}
require('node:module').syncBuiltinESMExports();
