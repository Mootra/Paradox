'use strict';
const assert = require('node:assert/strict');
const { options, schedule, summary } = require('./plan.cjs');
const { createRunner, readPlayer } = require('./match.cjs');
const { withPool } = require('./pool.cjs');
const { prepare } = require('./native.cjs');
const native = require('./.cache/paradox.node');
const reference = require('./reference.json');

function plans() {
  const args = options(['--bots', 'v6,v6.1,v7a', '--maps', '3', '--seed', '708']);
  const jobs = schedule(args);
  assert.equal(jobs.length, 18);
  for (let i = 0; i < jobs.length; i += 2) {
    assert.deepEqual(jobs[i].slots.slice().reverse(), jobs[i + 1].slots);
    assert.equal(jobs[i].seed, jobs[i + 1].seed);
  }
  for (const args of [
    ['--maps', '0'],
    ['--size', '15x0'],
    ['--clock', 'real', '--compare'],
    ['--mode', 'team', '--bots', 'v6,v5,v7a'],
    ['--workers', '0'],
    ['--ff'],
  ])
    assert.throws(() => options(args));
  const team = schedule(options(['--mode', 'team', '--bots', 'v6,v5,v7a,v6.1', '--maps', '1']));
  const stats = Array(4).fill({ calls: 1, shots: 0, kills: 0, self: 0, ally: 0 });
  const scores = summary(
    team,
    [
      { winner: 0, stats },
      { winner: -1, stats },
    ],
    Array(4).fill({ name: 'test' })
  );
  assert.deepEqual(
    scores.map((s) => [s.w, s.l, s.d]),
    [
      [1, 0, 1],
      [0, 1, 1],
      [1, 0, 1],
      [0, 1, 1],
    ]
  );
  assert.deepEqual(
    scores.map((s) => s.winRate),
    [0.5, 0, 0.5, 0]
  );
  assert(scores.every((s) => s.calls === 2 && s.games === 2));
}

function kernels() {
  // Explicitly cover partial SIMD tiles, tails, fractional inputs and nonzero offsets.
  for (const [w, h] of [
    [10, 1],
    [20, 32],
    [14, 32],
    [128, 5],
    [256, 384],
    [576, 67],
  ]) {
    for (const quant of [false, true]) {
      const a = new (quant ? Int8Array : Float32Array)(w * h),
        bias = new Float32Array(h);
      const x = new Float32Array(w + 3),
        out = new Float32Array(h),
        scale = new Float32Array(h);
      for (let k = 0; k < a.length; k++) a[k] = Math.sin(k * 0.31) * (quant ? 127 : 0.3);
      for (let k = 0; k < x.length; k++) x[k] = Math.cos(k * 0.73);
      for (let k = 0; k < h; k++) {
        bias[k] = k * 0.00017;
        scale[k] = 0.003 / (1 + k);
      }
      const layer = native.pack(a, bias, quant ? scale : null);
      native.linear(layer, x, out, 3);
      for (let i = 0; i < h; i++) {
        let sum = 0,
          j = 0;
        for (; j + 7 < w; j += 8) {
          let block = 0;
          for (let k = 0; k < 8; k++) block += a[i * w + j + k] * x[3 + j + k];
          sum += block;
        }
        for (; j < w; j++) sum += a[i * w + j] * x[3 + j];
        assert.equal(out[i], Math.fround(bias[i] + sum * (quant ? scale[i] : 1)));
      }
      assert.throws(() => native.linear(layer, x, out, 4));
      assert.throws(() => native.linear(layer, x, out, -1));
      assert.throws(() => native.linear({}, x, out, 0));
    }
  }
  assert.throws(() => native.pack(new Int8Array(7), new Float32Array(2), null));
  assert.throws(() => native.predict(...Array(5).fill(new Float64Array(1))));
  assert.deepEqual(prepare({ code: 'hello', sha256: 'unknown' }), { code: 'hello' });
}

function originalFixtures() {
  // Recorded independently by the original local evaluator with its pinned Vite engine.
  const bots = ['v6', 'v6.1', 'v5.1', 'v7a', 'v4.1', 'v5'].map((k) => readPlayer(k)),
    jobs = [];
  const base = { cols: 15, rows: 9, mode: 'duel', ticks: 2700, real: false, ff: false, near: 0 };
  for (let i = 0; i < 4; i++)
    for (const [a, b, near] of [
      [1, 0, 0],
      [2, 1, 97],
      [3, 2, 0],
    ]) {
      jobs.push({ ...base, seed: 7416211 + i, slots: i % 2 ? [b, a] : [a, b], near });
    }
  for (const ff of [false, true])
    jobs.push({
      ...base,
      seed: 7416223 + Number(ff),
      slots: [0, 1, 2, 3, 4, 5],
      mode: 'team',
      cols: 11,
      rows: 7,
      ff,
      ticks: 2100,
    });
  jobs.push({
    ...base,
    seed: 7416229,
    mode: 'ffa',
    ticks: 1500,
    slots: Array.from({ length: 16 }, (_, i) => i % 6),
  });
  return { bots, jobs };
}

async function main() {
  plans();
  kernels();
  const { bots, jobs } = originalFixtures();
  const js = createRunner(bots, 'js');
  const expected = jobs.map((job) => js.play(job, false, true));
  for (const [i, r] of expected.entries()) {
    const stats = r.stats.map((s) => [s.calls, s.shots, s.kills, s.self, s.ally]);
    assert.deepEqual([r.winner, r.ticks, stats], reference[i], 'Historical fixture ' + i);
  }
  console.log('Historical simulator: all 15 games matched.');
  await withPool(bots, ['native'], 2, async ({ kernels, batch }) => {
    assert(kernels.native[0].startsWith('rl-'));
    assert(kernels.native[2].startsWith('predict-'));
    assert.equal(kernels.native[3], 'js');
    const first = await batch(jobs, 'native', true);
    assert.deepEqual(first.results, expected);
    const reversed = await batch(jobs.slice().reverse(), 'native', true);
    assert.deepEqual(reversed.results.reverse(), expected);
  });
  console.log('C++: action/state digests and statistics match in both scheduling orders.');
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
