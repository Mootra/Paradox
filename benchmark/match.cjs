'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { source, hash } = require('./engine.cjs');
const { performance } = require('node:perf_hooks');
const { createHash } = require('node:crypto');
const experiments = require('../evidence/experiments.json');
const released = new Set(
  fs
    .readFileSync(path.join(__dirname, '../SHA256SUMS'), 'utf8')
    .split(/\r?\n/)
    .filter((line) => /  (?:archive|experiments|models)\/.*\.js$/.test(line))
    .map((line) => line.slice(0, 64))
);
released.add(experiments.hybrid.xl);
released.add(experiments.hybrid.port);

const aliases = {
  v3: 'archive/maze-tank-ai-v3.js',
  v4: 'archive/maze-tank-ai-v4.js',
  'v4.1': 'archive/maze-tank-ai-v4.1.js',
  v5: 'models/Paradox-V5.js',
  'v5.1': 'models/Paradox-V5.1-Compact.js',
  v6: 'models/Paradox-V6-RL.js',
  'v6.1': 'models/Paradox-V6.1-RL.js',
  v7a: 'experiments/Paradox-V7-A.js',
  port: 'build/Paradox-Hybrid-Port.js',
  xl: 'build/Paradox-Hybrid-XL.js',
};
function readPlayer(id, trusted = false) {
  const file = Object.hasOwn(aliases, id) ? path.join(__dirname, '..', aliases[id]) : path.resolve(id);
  const code = fs.readFileSync(file, 'utf8');
  const sha256 = hash(code);
  const reusable = released.has(sha256);
  if (!reusable && !trusted)
    throw Error('Only run reviewed JS. To opt in to a local script, pass --trusted.');
  return { code, name: path.basename(file), sha256, reusable };
}

// Only reviewed local scripts. Each custom file gets fresh globals per seat and round.
// Released Paradox scripts share immutable parameters, never per-game memory.
function compile(bot, binding) {
  const adapted = binding ? binding.prepare(bot) : { code: bot.code };
  const factory = Function(
    'Math',
    'Date',
    'native',
    '"use strict";\n' + adapted.code + '\nreturn update;'
  );
  let stream;
  const math = Object.create(Math);
  math.random = () => stream.next();
  class FixedClock extends Date {
    static now() {
      return 0;
    }
  }
  const shared = new Map();
  return {
    kernel: adapted.kernel || 'js',
    make(rng, real) {
      stream = rng;
      const clock = real ? Date : FixedClock;
      let update = shared.get(clock);
      if (!update) {
        update = factory(math, clock, adapted.api);
        if (bot.reusable) shared.set(clock, update);
      }
      if (typeof update !== 'function') throw Error('Missing update() in ' + bot.name);
      const memory = {};
      return function decide(world, me) {
        stream = rng;
        if (update.length === 2) {
          const bullets = world.bullets.map((b) => ({ ...b, ttl: b.remainingTime }));
          return update({ ...world, me, bullets }, memory);
        }
        return update(world, me, memory);
      };
    },
  };
}

function closeStart(g, distance, SeededRng, normalizeAngle) {
  const { cells, cols, rows, cellSize } = g.maze;
  const rng = new SeededRng(g.seed ^ 234285);
  const sites = [];
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++)
      for (let axis = 0; axis < 2; axis++) {
        let ok = true;
        for (let n = 0; n < Math.ceil(distance / cellSize); n++) {
          const c = cells[y + axis * n]?.[x + (1 - axis) * n];
          if (!c || (axis ? c.s : c.e)) {
            ok = false;
            break;
          }
        }
        if (ok) sites.push({ x, y, axis });
      }
  if (!sites.length) throw Error('No valid close start for seed ' + g.seed);
  const { x, y, axis } = sites[rng.int(sites.length)];
  for (const [i, t] of g.tanks.entries()) {
    t.x = (x + 0.5) * cellSize + (1 - axis) * distance * i;
    t.y = (y + 0.5) * cellSize + axis * distance * i;
    t.angle = normalizeAngle(1.570796326795 * axis + Math.PI * i + (rng.next() - 0.5) * 3.1);
    t.cooldown = 0;
  }
}

function createRunner(bots, backend, engineCode = source()) {
  const { GameEngine, SeededRng, BOT_CONSTANTS, sanitizeCommand, normalizeAngle } =
    Function(engineCode)();
  const binding = backend === 'native' ? require('./native.cjs') : null;
  const players = bots.map((b) => compile(b, binding));
  function play(job, profile = false, audit = false) {
    const { seed, slots, cols, rows, mode, ff, ticks, real, near } = job;
    const team = mode === 'team';
    const meta = slots.map((_, i) => ({
      id: 'p' + i,
      name: 'p' + i,
      color: '#000',
      team: i % 2 ? 'red' : 'blue',
    }));
    const g = new GameEngine({
      seed,
      bots: meta,
      cols,
      rows,
      headless: true,
      mode: team ? 'team' : 'ffa',
      friendlyFire: ff,
    });
    if (near) closeStart(g, near, SeededRng, normalizeAngle);
    const decide = slots.map((id, i) =>
      players[id].make(new SeededRng((seed * 24631 + i * 97) >>> 0), real)
    );
    const arenas = slots.map(() => structuredClone(g.maze));
    const stats = slots.map(() => ({ calls: 0, shots: 0, kills: 0, self: 0, ally: 0 }));
    const times = new Float64Array(slots.length + 2);
    const sha = audit && createHash('sha256');
    const raw = audit && Buffer.allocUnsafe(32);
    const record = (a, b, c, d) => {
      raw.writeDoubleLE(a, 0);
      raw.writeDoubleLE(b, 8);
      raw.writeDoubleLE(c, 16);
      raw.writeDoubleLE(d, 24);
      sha.update(raw);
    };
    let before = 0;
    while (!g.finished && g.tick < ticks) {
      if (profile) before = performance.now();
      const views = g.buildAllBotTickPayloads();
      if (profile) times[slots.length] += performance.now() - before;
      for (let j = 0; j < views.length; j++) {
        const {
          tank,
          payload: { world, me },
        } = views[j];
        const i = g.tanks.indexOf(tank);
        world.arena = arenas[i];
        world.constants = BOT_CONSTANTS;
        const input = bots[slots[i]].reusable
          ? world
          : { ...structuredClone({ ...world, arena: undefined }), arena: arenas[i] };
        if (profile) before = performance.now();
        const c = sanitizeCommand(decide[i](input, me));
        if (profile) times[i] += performance.now() - before;
        if (audit) record(i, c.move, c.turn, +c.shoot);
        g.applyBotResult(tank.id, c, 'ok', 0);
        stats[i].calls++;
        if (
          c.shoot &&
          tank.cooldown <= BOT_CONSTANTS.fixedDt &&
          tank.activeBullets < BOT_CONSTANTS.maxBullets
        )
          stats[i].shots++;
      }
      if (profile) before = performance.now();
      g.stepPhysics(true);
      if (!g.finished) g.stepPhysics(false);
      if (profile) times[slots.length + 1] += performance.now() - before;
      if (audit) {
        record(g.tick, g.time, g.bullets.length, +g.finished);
        for (const t of g.tanks) {
          record(t.x, t.y, t.angle, t.cooldown);
          record(t.vx, t.vy, t.activeBullets, +t.alive);
        }
        for (const b of g.bullets) {
          record(b.x, b.y, b.vx, b.vy);
          record(b.id, b.age, b.ttl, b.bounces);
        }
      }
    }
    for (const ev of g.killLog) {
      const m = stats[Number(ev.killerId.slice(1))];
      if (ev.kind === 'self') m.self++;
      else if (ev.kind === 'teamkill') m.ally++;
      else m.kills++;
    }
    const winner = team
      ? g.tanks.findIndex((t) => t.team === g.winnerTeam)
      : g.tanks.findIndex((t) => t.id === g.winnerId);
    return {
      winner,
      ticks: g.tick,
      stats,
      ...(audit && { digest: sha.digest('hex') }),
      ...(profile && { ms: Array.from(times) }),
    };
  }
  return { play, kernels: players.map((p) => p.kernel) };
}
module.exports = { aliases, readPlayer, createRunner };
