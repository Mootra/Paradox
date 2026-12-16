'use strict';
const fs = require('node:fs');
const os = require('node:os');
const { revision } = require('./engine.cjs');
const { aliases, readPlayer } = require('./match.cjs');
const { withPool } = require('./pool.cjs');
const { options, schedule, summary } = require('./plan.cjs');

const help =
  `node benchmark/cli.cjs [options]
  --bots v6.1,v5.1   Comma-separated aliases or reviewed local files
  --maps 8 --seed 1  Consecutive seeds; swap seats for duels and teams
  --size 15x9        Dimensions in cells
  --mode duel        duel (round robin), team (alternating seats), ffa
  --near 0           Optional close start in pixels (duels only)
  --ff               Enable friendly fire for teams
  --seconds 45       Game-time limit (90 by default for team and ffa)
  --workers N        Concurrent workers; default at most 4
  --backend native   native or js
  --compare          Check JS and native action/state digests and scores
  --rounds 1         Repeat timed trials; comparisons alternate order
  --warmup 0         Warm-up matches per worker and backend
  --clock fixed      fixed for repeatability, real for wall-clock budgets
  --profile          Collect per-seat decision and engine timing
  --trusted          Permit reviewed local JS outside the release hashes
  --out FILE         Write JSON, refusing to overwrite an existing file
Aliases: ` + Object.keys(aliases).join(', ');

function median(a) {
  const sorted = a.slice().sort((a, b) => a - b),
    n = a.length;
  return (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2;
}
async function run(c) {
  const start = performance.now();
  if (c.out && fs.existsSync(c.out)) throw Error('Output file already exists');
  const bots = c.ids.map((id) => readPlayer(id, c.trusted)),
    jobs = schedule(c);
  const workers = Math.min(c.workers, jobs.length);
  const backends = c.compare ? ['js', 'native'] : [c.backend];
  const meta = {
    engine: revision,
    node: process.version,
    cpu: os.cpus()[0]?.model,
    workers,
    bots: bots.map(({ name, sha256 }) => ({ name, sha256 })),
    clock: c.real ? 'real' : 'fixed',
    warmup: c.warmup,
    rounds: c.rounds,
    compare: c.compare,
    profile: c.profile,
  };
  const output = { meta, jobs, passes: [] };
  await withPool(bots, backends, workers, async ({ kernels, batch }) => {
    meta.kernels = kernels;
    meta.setupMs = performance.now() - start;
    console.log(
      jobs.length,
      'games,',
      workers,
      'workers,',
      meta.clock,
      'clock',
      JSON.stringify(kernels)
    );
    if (c.warmup) {
      const warm = Array.from({ length: c.warmup * workers }, (_, i) => ({
        ...jobs[i % jobs.length],
        seed: (c.seed + 983117 + i) >>> 0 || 1,
      }));
      for (const k of backends) await batch(warm, k, false, false, true);
    }
    for (let trial = 0; trial < c.rounds; trial++) {
      for (const kind of trial % 2 ? backends.slice().reverse() : backends) {
        const { ms, cpuMs, results } = await batch(jobs, kind, c.compare, c.profile);
        const scores = summary(jobs, results, bots);
        const calls = scores.reduce((s, row) => s + row.calls, 0);
        if (c.compare && output.results) {
          for (const [i, r] of results.entries()) {
            if (JSON.stringify(r) !== JSON.stringify(output.results[i]))
              throw Error('Mismatch at job ' + i + ' ' + JSON.stringify(jobs[i]));
          }
        }
        if (!output.results) {
          output.results = results;
          output.scores = scores;
        }
        const pass = { kind, ms, cpuMs, calls, gamesPerSecond: (1000 * jobs.length) / ms };
        if (!c.compare && c.rounds > 1) pass.scores = scores;
        output.passes.push(pass);
        console.log(
          kind,
          ms.toFixed(1) + ' ms',
          pass.gamesPerSecond.toFixed(2) + ' games/s',
          calls + ' decisions',
          cpuMs === null ? '' : cpuMs.toFixed(1) + ' CPU ms'
        );
      }
    }
  });
  if (c.compare) {
    const active = meta.kernels.native.some((k) => k !== 'js');
    for (const field of ['ms', 'cpuMs']) {
      const time = (k) => median(output.passes.filter((p) => p.kind === k).map((p) => p[field]));
      const valid = active && output.passes.every((p) => p[field] > 0);
      output[field === 'ms' ? 'speedup' : 'cpuSpeedup'] = valid ? time('js') / time('native') : null;
    }
    console.log('Identical action/state digests and scores.');
    if (!active) console.log('All bots used JS. No C++ kernel applies.');
    if (output.speedup) console.log(output.speedup.toFixed(2) + 'x elapsed (median)');
    if (output.cpuSpeedup) console.log(output.cpuSpeedup.toFixed(2) + 'x worker CPU (median)');
  }
  if (!c.compare && c.rounds > 1) console.log('First round results:');
  for (const s of output.scores)
    console.log(
      s.name,
      s.w + 'W',
      s.d + 'D',
      s.l + 'L',
      (s.winRate * 100).toFixed(2) + '%',
      s.kills + ' kills',
      s.self + ' self',
      s.ally + ' ally'
    );
  if (c.profile) {
    const ms = Array(bots.length + 2).fill(0);
    output.results.forEach(({ ms: t }, j) =>
      t.forEach((v, k) => {
        const n = jobs[j].slots.length;
        ms[k < n ? jobs[j].slots[k] : bots.length + k - n] += v;
      })
    );
    console.log('Decision ms by bot, snapshot ms, physics ms:', ms.map((v) => v.toFixed(1)).join(', '));
  }
  if (c.out) fs.writeFileSync(c.out, JSON.stringify(output) + '\n', { flag: 'wx' });
  return output;
}
if (require.main === module) {
  (async () => {
    const cfg = options(process.argv.slice(2));
    if (!cfg) console.log(help);
    else await run(cfg);
  })().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
module.exports = { run };
