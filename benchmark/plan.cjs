'use strict';
const { parseArgs } = require('node:util');
const os = require('node:os');
function options(argv) {
  const strings = [
    'bots',
    'maps',
    'seed',
    'size',
    'mode',
    'near',
    'seconds',
    'workers',
    'backend',
    'clock',
    'out',
    'rounds',
    'warmup',
  ];
  const flags = ['compare', 'ff', 'help', 'profile', 'trusted'];
  const { values: v } = parseArgs({
    args: argv,
    options: Object.fromEntries([
      ...strings.map((k) => [k, { type: 'string' }]),
      ...flags.map((k) => [k, { type: 'boolean' }]),
    ]),
  });
  if (v.help) return null;
  function int(key, def, lo, hi) {
    const n = Number(v[key] ?? def);
    if (!Number.isSafeInteger(n) || n < lo || n > hi) throw Error('Invalid --' + key);
    return n;
  }
  const mode = v.mode ?? 'duel',
    duel = mode === 'duel',
    team = mode === 'team';
  if (!duel && !team && mode !== 'ffa') throw Error('Invalid --mode');
  const ids = (v.bots ?? 'v6.1,v5.1').split(',').map((x) => x.trim());
  if (ids.length < 2 || ids.length > 16 || ids.some((id) => !id) || (team && ids.length % 2))
    throw Error('Use 2 to 16 bots, even count in team mode.');
  if (v.ff && !team) throw Error('--ff requires team mode');
  const size = /^(\d+)x(\d+)$/.exec(v.size ?? '15x9');
  if (!size) throw Error('Example size: 15x9');
  const cols = +size[1],
    rows = +size[2];
  if (Math.min(cols, rows) < 4 || Math.max(cols, rows) > 32) throw Error('Map dimensions must be 4..32');
  const near = int('near', 0, 0, 240);
  if (near && (!duel || near < 35)) throw Error('Close starts require a duel and distance 35..240');
  const clock = v.clock ?? 'fixed',
    backend = v.backend ?? 'native';
  if (!['fixed', 'real'].includes(clock) || !['native', 'js'].includes(backend))
    throw Error('Invalid clock/backend');
  if (v.compare && (clock === 'real' || v.profile || v.backend))
    throw Error('--compare needs a fixed clock, both backends and no profiling');
  const maps = int('maps', 8, 1, 100000);
  const workers = Math.max(
    1,
    Math.min(4, os.availableParallelism(), Math.floor(os.freemem() / 2 ** 20 / 320))
  );
  if (maps * (duel ? ids.length * (ids.length - 1) : team ? 2 : 1) > 200000)
    throw Error('Split into smaller batches');
  return {
    ids,
    mode,
    cols,
    rows,
    maps,
    near,
    ff: !!v.ff,
    real: clock === 'real',
    backend,
    seed: int('seed', 1, 1, 4294967296 - maps),
    ticks: int('seconds', duel ? 45 : 90, 1, 300) * 60,
    workers: int('workers', workers, 1, 64),
    rounds: int('rounds', 1, 1, 20),
    warmup: int('warmup', 0, 0, 64),
    compare: !!v.compare,
    profile: !!v.profile,
    trusted: !!v.trusted,
    out: v.out,
  };
}
function schedule(config) {
  const { ids, cols, rows, mode, ff, near, ticks, real } = config;
  const slots = ids.map((_, i) => i),
    jobs = [];
  for (let i = 0; i < config.maps; i++) {
    const base = { seed: config.seed + i, cols, rows, mode, ff, near, ticks, real };
    if (mode === 'duel') {
      for (let a = 0; a < ids.length; a++)
        for (let b = a + 1; b < ids.length; b++) {
          jobs.push({ ...base, slots: [a, b] }, { ...base, slots: [b, a] });
        }
    } else if (mode === 'team') {
      jobs.push({ ...base, slots }, { ...base, slots: slots.map((s) => s ^ 1) });
    } else jobs.push({ ...base, slots: slots.map((s) => (s + i) % slots.length) });
  }
  return jobs;
}
function summary(jobs, results, bots) {
  const scores = bots.map((b, id) => ({
    id,
    name: b.name,
    w: 0,
    d: 0,
    l: 0,
    calls: 0,
    kills: 0,
    self: 0,
    ally: 0,
    shots: 0,
  }));
  for (const [j, res] of results.entries()) {
    const { slots, mode } = jobs[j];
    slots.forEach((id, i) => {
      const s = scores[id];
      const win = mode === 'team' ? res.winner % 2 === i % 2 : res.winner === i;
      s[res.winner < 0 ? 'd' : win ? 'w' : 'l']++;
      for (const k of ['calls', 'kills', 'self', 'ally', 'shots']) s[k] += res.stats[i][k];
    });
  }
  return scores.map((s) => {
    const games = s.w + s.d + s.l;
    return { ...s, games, winRate: games ? s.w / games : null };
  });
}
module.exports = { options, schedule, summary };
