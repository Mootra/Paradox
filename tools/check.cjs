'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {frame, load} = require('../examples/step.cjs');

const root = path.join(__dirname, '..');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const read = file => fs.readFileSync(path.join(root, file));
const hashes = new Map();
for (const line of read('SHA256SUMS').toString().trimEnd().split(/\r?\n/)) {
  const match = /^([0-9a-f]{64})  ([\w./-]+)$/.exec(line);
  assert(match && !match[2].includes('..') && !hashes.has(match[2]), line);
  assert.equal(digest(read(match[2])), match[1], match[2]);
  hashes.set(match[2], match[1]);
}
const exp = require('../evidence/experiments.json');
const released = file => hashes.get('models/Paradox-' + file + '.js');
assert.equal(released('V5.1-Compact'), exp.compact.sha256);
assert.equal(released('V5'), exp.v5.sha256);
assert.equal(released('V5.1'), exp.compact.parity.source);
assert.equal(released('V5.1-2arg'), exp.compact.two_args.sha256);
assert.equal(released('V6.1-RL'), exp.rl.v61_chrome.sha);
assert.equal(hashes.get('archive/maze-tank-ai-v4.1.js'), exp.compact.baseline);
for (const [v, item] of Object.entries(exp.rl.checkpoints)) {
  assert.equal(released(v + '-RL'), item.js_sha256);
}
if (exp.algorithm) assert.equal(released('V7-Algorithm'), exp.algorithm.sha256);
assert.equal(hashes.get('experiments/Paradox-V7-A.js'), exp.v7_candidate_a.hash);
assert.equal(digest(read('archive/maze-tank-ai-v3.js').toString().trim()), exp.legacy.v3_archive_trimmed_sha256);
assert.notEqual(exp.legacy.v3_archive_trimmed_sha256, exp.legacy.entrant3_trimmed_sha256);
assert.equal(hashes.get('hybrid/adapter.json'), exp.hybrid.adapter);
assert.equal(require('../hybrid/sources.json').files['viewer/assets/hybrid.bin'], exp.hybrid.original);
assert.equal(hashes.get('hybrid/LICENSE.upstream'), require('../hybrid/sources.json').files.LICENSE);

function freeze(x) {
  if (x && typeof x === 'object' && !Object.isFrozen(x)) {
    Object.values(x).forEach(freeze);
    Object.freeze(x);
  }
  return x;
}
function exercise(file, legacyOnly) {
  const update = load(file);
  let count = 0;
  for (const twoArgs of legacyOnly ? [true] : [false, true]) {
    const {world, me} = frame();
    const memory = {};
    for (let i = 0; i < 24; i++) {
      const w = {...world, tick: 2 * i, time: i / 30};
      const player = {...me, y: 200 + i, angle: 0.015 * i};
      if (i === 5) player.cooldown = 0.18;
      if (i === 8) player.activeBullets = 5;
      if (i === 12) {
        w.bullets = [{id: 'p', x: 352, y: 214, vx: -295, vy: 0, ownerId: 'b',
                      age: 0.6, bounces: 0, remainingTime: 6.9, ttl: 6.9, team: 'blue'}];
      }
      if (i === 16) {
        w.mode = 'team';
        w.friendlyFire = true;
        w.allies = [{...me, id: 'c', x: 300, y: 228}];
      }
      if (i === 20) player.alive = false;
      if (i === 23) w.enemies = [];
      freeze(w);
      freeze(player);
      const act = twoArgs ? update(freeze({...w, me: player}), memory) : update(w, player, memory);
      assert.deepEqual(Object.keys(act).sort(), ['move','shoot','turn']);
      for (const v of [act.move, act.turn]) assert(Number.isFinite(v) && Math.abs(v) <= 1);
      assert.equal(typeof act.shoot, 'boolean');
      if ([5, 8, 20, 23].includes(i)) assert(!act.shoot, path.basename(file) + ' frame ' + i);
      count++;
    }
  }
  return count;
}
let calls = 0;
const files = ['archive', 'models', 'experiments'].flatMap(dir =>
  fs.readdirSync(path.join(root, dir)).filter(n => n.endsWith('.js')).map(n => dir + '/' + n));
for (const name of files) {
  assert(hashes.has(name), 'Untracked script ' + name);
  const old = /-v[34]\.js$/.test(name);
  calls += exercise(path.join(root, name), old);
}
if (process.argv.includes('--hybrid')) {
  for (const variant of ['Port', 'XL']) {
    const name = 'build/Paradox-Hybrid-' + variant + '.js';
    assert.equal(digest(read(name)), exp.hybrid[variant.toLowerCase()]);
    calls += exercise(path.join(root, name), false);
    files.push(name);
  }
}
console.log(hashes.size, 'digests,', files.length, 'scripts,', calls, 'fixture calls passed');
