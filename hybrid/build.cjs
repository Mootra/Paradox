'use strict';
// Build an optional local bundle. Keep upstream model data out of this repository.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const spec = require('./sources.json');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const expected = {
  Port: '50f1102832814387b0434c8e824b5a311338bec154455713301d83f6faf463f4',
  XL: '8a6b979b72b0e2311bcbc61fd4d7261b555fa4b679ca500039a1386c61c9d3e2'
};

async function upstream(root) {
  const files = {};
  for (const name of ['LICENSE', 'viewer/assets/hybrid.json', 'viewer/assets/hybrid.bin']) {
    let data;
    if (root === '--download') {
      const url = 'https://raw.githubusercontent.com/Cichlider/killfield/' + spec.commit + '/' + name;
      const response = await fetch(url, {signal: AbortSignal.timeout(60000)});
      if (!response.ok) throw Error(name + ' HTTP ' + response.status);
      data = Buffer.from(await response.arrayBuffer());
    } else {
      const original = path.join(root, name);
      data = fs.readFileSync(fs.existsSync(original) ? original : path.join(root, path.basename(name)));
    }
    assert.equal(sha(data), spec.files[name], 'Upstream digest mismatch for ' + name);
    files[path.basename(name)] = data;
  }
  return files;
}

function sensor() {
  const release = read('../models/Paradox-V6.1-RL.js');
  assert.equal(sha(release), 'a54f6975db1590475e28a5810902e670d4b22cea794e9ddd064c90a9ad5687e7');
  const start = release.indexOf('function createSensor(');
  const end = release.indexOf('  return {observe,project};', start);
  assert(start >= 0 && end > start);
  return release.slice(start, end) + read('observation.inc') + '\n}\n' + read('control.js');
}

function bundle(variant, data) {
  const xl = variant === 'XL';
  const notice = '// @name Paradox\n// @description Hybrid ' + variant +
    ' · Local maze policy · Cichlider/killfield ' + spec.commit.slice(0, 8) +
    '\n/*\n' + data.LICENSE.toString() + '\n*/\n';
  const decision = xl ? 'adapt(encoding,prediction)' :
    'fromIndex(actionIndex(prediction.logits,encoding.local[16]))';
  let code = notice + read('update.js').replace('DECIDE', decision) + '\n' + sensor() +
    '\n' + read('hybrid.js') + '\nconst hybridPolicy=loadHybrid(' +
    JSON.stringify(JSON.parse(data['hybrid.json'])) + ',' +
    JSON.stringify(data['hybrid.bin'].toString('base64')) + ');\n';
  if (xl) {
    code += '\n' + read('input.js') + '\n' + read('adapt.js') +
      '\nconst adapt=makeAdapter(' + JSON.stringify(require('./adapter.json')) + ',{});\n';
  }
  code += read('preflight.js');
  assert.equal(sha(code), expected[variant], 'Unexpected bundle for ' + variant);
  return code;
}

async function main() {
  const root = process.argv[2];
  if (!root || (process.argv[3] && process.argv[3] !== '--check')) {
    throw Error('Usage: node hybrid/build.cjs <upstream-directory|--download> [--check]');
  }
  const data = await upstream(root);
  for (const name of Object.keys(expected)) {
    const code = bundle(name, data);
    const file = 'Paradox-Hybrid-' + name + '.js';
    if (process.argv[3] !== '--check') {
      const dir = path.join(__dirname, '..', 'build');
      fs.mkdirSync(dir, {recursive: true});
      const target = path.join(dir, file);
      if (!fs.existsSync(target)) fs.writeFileSync(target, code, {flag: 'wx'});
      else assert.equal(sha(fs.readFileSync(target)), expected[name], 'Refusing to overwrite ' + file);
    }
    console.log(file, sha(code));
  }
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = {upstream, bundle};
