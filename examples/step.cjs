'use strict';
// Minimal input fixture. No game engine, rendering or network access.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function frame() {
  const cells = Array.from({length: 9}, (_, y) =>
    Array.from({length: 15}, (_, x) => ({n: y === 0, e: x === 14, s: y === 8, w: x === 0})));
  const segments = [
    {x1: 0, y1: 0, x2: 1200, y2: 0}, {x1: 0, y1: 720, x2: 1200, y2: 720},
    {x1: 0, y1: 0, x2: 0, y2: 720}, {x1: 1200, y1: 0, x2: 1200, y2: 720}
  ];
  const constants = {
    cellSize: 80, wallHalfThickness: 3, tankRadius: 14, barrelLength: 19, tankSpeed: 155,
    tankReverseSpeed: 105, turnSpeed: 3.4, bulletRadius: 3.5, bulletSpeed: 295,
    bulletTtl: 7.5, maxBullets: 5, fireCooldown: 0.24, physicsSubsteps: 2,
    tankWallRadius: 17, bulletWallRadius: 6.5, hitRadius: 16, selfHitGrace: 0.16
  };
  const me = {id: 'a', team: 'red', alive: true, x: 200, y: 200, angle: 0, vx: 0, vy: 0,
              cooldown: 0, activeBullets: 0, maxBullets: 5};
  const enemy = {...me, id: 'b', team: 'blue', x: 384, angle: Math.PI};
  const world = {
    tick: 0, time: 0, dt: 1/30, mode: 'ffa', friendlyFire: false, constants,
    arena: {cols: 15, rows: 9, cellSize: 80, width: 1200, height: 720, cells, segments},
    enemies: [enemy], allies: [], bullets: []
  };
  return {world, me};
}

// Only use trusted, reviewed local code. A VM context is not a security boundary.
function load(file) {
  const context = vm.createContext({}, {codeGeneration: {strings: false, wasm: false}});
  const source = fs.readFileSync(file, 'utf8');
  return vm.runInContext('"use strict";\n' + source + '\n;update', context,
                         {filename: path.basename(file), timeout: 3000});
}

if (require.main === module) {
  const update = load(path.join(__dirname, '..', 'models', 'Paradox-V6.1-RL.js'));
  const {world, me} = frame();
  const memory = {};
  console.log(update(world, me, memory));
}
module.exports = {frame, load};
