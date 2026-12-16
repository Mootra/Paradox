// @name Paradox
// @description V7 Algorithm · A · 纯算法滚动规划
function update(world, me, memory) {
  // 兼容仍把己方坦克放在第一个参数里的两参数接口。
  if (memory === undefined && world.me) {
    memory = me;
    me = world.me;
  }
  // 多人混战给路线搜索留出两个时钟刻度。Date.now() 的第一个刻度可能随时结束。
  const now = typeof Date === "function" && typeof Date.now === "function" ? Date.now : () => 0,
    busy = world.bullets.length > 16 || world.enemies.length > 4,
    deadline =
      now() +
      (world.mode !== "team" && world.enemies.length >= 2 ? 2 : world.bullets.length > 24 ? 1 : busy ? 2 : 3);
  const m = me,
    c = world.constants,
    a = world.arena,
    M = memory;
  if (!m.alive || !world.enemies.length) return { move: 0, turn: 0, shoot: false };
  const cfg = {
    range: 115.921,
    attack: 62.489,
    back: 80.525,
    lead: 0.096,
    spread: 6.391,
    guard: 0.627,
    avoid: 0.301,
    advance: 1,
    beam: 6,
    policy: 15.894,
    depth: 7,
    inertia: 4.352,
    bias: 0.375,
    defense: 0.113,
    reserve: 17.294,
    fan: 0.792,
    robust: 0.664,
    corner: 1.247,
    hold: 1.179,
    spacing: 136.469,
    brake: 105,
    adapt: 28,
    stop: 85,
    retreat: 120,
    coast: 1,
    aware: 0.2,
    track: 0.6,
    closeAim: 0.65
  };
  const X = m.x,
    Y = m.y,
    A = m.angle,
    W = a.cols,
    H = a.rows,
    S = a.cellSize,
    N = W * H;
  const F = c.tankSpeed,
    V = c.bulletSpeed,
    O = c.turnSpeed,
    L = c.barrelLength;
  const R = c.tankRadius + c.bulletRadius,
    P = c.bulletWallRadius ?? c.wallHalfThickness + c.bulletRadius;
  const B = c.tankWallRadius ?? c.tankRadius + c.wallHalfThickness,
    team = world.mode === "team";
  const duelOnly = world.enemies.length === 1;
  const ff = team && !!world.friendlyFire,
    allies = world.allies || [];
  const { abs, min, max, sqrt, cos, sin, atan2, PI } = Math;
  const clamp = (x, l, h) => max(l, min(x, h)),
    len = (x, y) => sqrt(x * x + y * y);
  const wrap = (x) => x - 2 * PI * Math.floor((x + PI) / (2 * PI));
  const dt = clamp(world.dt || 1 / 30, 0.012, 0.06),
    da = O * dt;
  const cell = (x, y) => clamp((y / S) | 0, 0, H - 1) * W + clamp((x / S) | 0, 0, W - 1);
  const cx = (i) => ((i % W) + 0.5) * S,
    cy = (i) => (((i / W) | 0) + 0.5) * S;

  // 相邻帧复用碰撞几何。每局首次调用、换地图或计时重置时重新索引。
  const start = cell(X, Y),
    fresh = M.tick == null || world.tick <= M.tick || world.tick - M.tick > 4;
  if (fresh || team || !duelOnly) M.many = team || !duelOnly;
  const multiGame = !!M.many;
  if (fresh) {
    M.bankAngle = null;
    M.target = null;
    M.fired = false;
  }
  let hash = W * 65537 + H;
  for (const w of a.segments) hash = Math.imul(hash ^ ((w.x1 * 4099 + w.y1) * 4099 + w.x2), 16777619) ^ w.y2;
  if (fresh || !M.grid || M.grid.hash !== hash || M.grid.size !== S) {
    const list = [];
    let north = false,
      south = false,
      east = false,
      west = false;
    for (const w of a.segments) {
      const x = min(w.x1, w.x2),
        y = min(w.y1, w.y2),
        u = max(w.x1, w.x2),
        v = max(w.y1, w.y2);
      list.push([x, y, u, v]);
      if (x === 0 && u === a.width) {
        if (y === 0) north = true;
        if (y === a.height) south = true;
      }
      if (y === 0 && v === a.height) {
        if (x === 0) west = true;
        if (x === a.width) east = true;
      }
    }
    if (!north) list.push([0, 0, a.width, 0]);
    if (!south) list.push([0, a.height, a.width, a.height]);
    if (!west) list.push([0, 0, 0, a.height]);
    if (!east) list.push([a.width, 0, a.width, a.height]);
    M.grid = { walls: list, local: new Array(N), from: -1, hash, size: S };
  }
  const grid = M.grid,
    walls = grid.walls,
    local = grid.local;

  // 本局的临时数组逐帧覆写。所有引用均为普通数据，重新序列化后仍可使用。
  const scratch = grid.scratch || (grid.scratch = { px: [], py: [], trace: [] });
  // 同一帧内多次投影时复用一份坐标结果。
  const projected = { x: 0, y: 0 };
  function slide(x, y, nx, ny) {
    const id = cell(x, y);
    let near = local[id];
    if (!near) {
      near = local[id] = [];
      const d = S * 0.5 + B + max(F, c.tankReverseSpeed) * 0.101;
      const mx = cx(id),
        my = cy(id);
      for (let j = 0; j < walls.length; j++) {
        const w = walls[j];
        if (w[0] < mx + d && w[2] > mx - d && w[1] < my + d && w[3] > my - d) near.push(w);
      }
    }
    for (let pass = 0; pass < 2; pass++) {
      let pushed = false;
      for (let i = 0; i < near.length; i++) {
        const w = near[i],
          dx = nx - clamp(nx, w[0], w[2]),
          dy = ny - clamp(ny, w[1], w[3]);
        const r = dx * dx + dy * dy;
        if (r >= B * B || r < 1e-12) continue;
        const k = B / sqrt(r) - 1;
        nx += k * dx;
        ny += k * dy;
        pushed = true;
      }
      if (!pushed) break;
    }
    projected.x = clamp(nx, B, a.width - B);
    projected.y = clamp(ny, B, a.height - B);
  }

  // side 为 1 或 2 时沿坐标轴反射，为 3 时双轴反转，为 4 时使用端点法线。
  let side = 0,
    normX = 0,
    normY = 0;
  function ray(x, y, u, v, t, p, arc = p === P || p === B) {
    const ix = 1 / (u || 1e-12),
      iy = 1 / (v || 1e-12);
    side = 0;
    const x2 = x + u * t,
      y2 = y + v * t;
    const xmin = min(x, x2) - p,
      xmax = max(x, x2) + p,
      ymin = min(y, y2) - p,
      ymax = max(y, y2) + p;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (w[0] > xmax || w[2] < xmin || w[1] > ymax || w[3] < ymin) continue;
      const l = (w[0] - p - x) * ix,
        r = (w[2] + p - x) * ix;
      const b = (w[1] - p - y) * iy,
        e = (w[3] + p - y) * iy;
      const tx = min(l, r),
        ty = min(b, e);
      let z = max(tx, ty);
      if (z > t + 1e-8 || max(0, z) > min(max(l, r), max(b, e))) continue;
      if (arc) {
        const px = x + u * max(0, z),
          py = y + v * max(0, z);
        if (px < w[0] - 1e-7 || px > w[2] + 1e-7) {
          if (py < w[1] - 1e-7 || py > w[3] + 1e-7) {
            const dx = x - clamp(px, w[0], w[2]),
              dy = y - clamp(py, w[1], w[3]);
            const vv = u * u + v * v,
              dot = dx * u + dy * v,
              disc = dot * dot - vv * (dx * dx + dy * dy - p * p);
            if (disc <= 0 || dot >= 0 || vv < 1e-9) continue;
            z = (-dot - sqrt(disc)) / vv;
            if (z < -1e-6 || z >= t - 1e-8) continue;
            normX = (dx + u * z) / p;
            normY = (dy + v * z) / p;
            side = 4;
            t = max(0, z);
            continue;
          }
        }
      }
      if (z < -1e-6) continue;
      const s = abs(tx - ty) < 1e-7 ? 3 : tx > ty ? 1 : 2;
      side = z < t - 1e-8 || side === 4 ? s : side | s;
      t = max(0, min(t, z));
    }
    return t;
  }
  function trace(x, y, u, v, end, limit, arc = true) {
    const path = scratch.trace;
    let t = 0,
      used = 0;
    for (let j = 0; j < limit && t < end; j++) {
      const d = ray(x, y, u, v, end - t, P, arc);
      const seg = path[used];
      if (seg) {
        seg.x = x;
        seg.y = y;
        seg.u = u;
        seg.v = v;
        seg.t = t;
        seg.d = d;
      } else path[used] = { x, y, u, v, t, d };
      used++;
      if (!side) break;
      x += d * u;
      y += d * v;
      t += d;
      if (side === 4) {
        x += normX * 0.02;
        y += normY * 0.02;
        const projection = 2 * (u * normX + v * normY);
        u -= projection * normX;
        v -= projection * normY;
      } else {
        if (side & 1) u = -u;
        if (side & 2) v = -v;
      }
      if (side & 1) x += u > 0 ? 0.02 : -0.02;
      if (side & 2) y += v > 0 ? 0.02 : -0.02;
    }
    path.length = used;
    return path;
  }

  // 在连续时间区间里计算两物体的最小距离平方。
  function gap(x, y, u, v, d) {
    const t = clamp(-(x * u + y * v) / (u * u + v * v + 1e-9), 0, d);
    x += u * t;
    y += v * t;
    return x * x + y * y;
  }

  // BFS 记录最短路和可到达的邻格。
  if (grid.from !== start) {
    const next = new Array(N).fill(-1),
      dist = new Array(N).fill(-1),
      q = [start];
    dist[start] = 0;
    for (let k = 0; k < q.length && k < N; k++) {
      const i = q[k],
        col = i % W,
        w = a.cells[(i / W) | 0][col];
      for (let j = 0; j < 4; j++) {
        const n = j === 0 ? i - W : j === 1 ? i + 1 : j === 2 ? i + W : i - 1;
        if (
          (j === 0 ? w.n : j === 1 ? w.e || col === W - 1 : j === 2 ? w.s : w.w || !col) ||
          n < 0 ||
          n >= N ||
          dist[n] >= 0
        )
          continue;
        next[n] = i;
        dist[n] = dist[i] + 1;
        q.push(n);
      }
    }
    grid.from = start;
    grid.next = next;
    grid.dist = dist;
    grid.q = q;
  }
  const { next, dist, q } = grid,
    tail = q.length;

  // 预测 1.2 秒，按 0.1 秒分桶。同一条回弹轨迹可用于比较所有走法。
  const h = 0.1,
    steps = 12,
    bins = Array.from({ length: steps }, () => []);
  const midGameStart =
    fresh && world.bullets.length > 0 && !world.enemies.some((z) => (X - z.x) ** 2 + (Y - z.y) ** 2 < 135 * 135);
  let urgent = false,
    nearest = Infinity,
    dodge = A,
    count = 0;
  for (let bi = 0; bi < world.bullets.length; bi++) {
    const b = world.bullets[bi];
    const own = b.ownerId === m.id;
    if (own) count++;
    if (!own && team && !ff && ((m.team && b.team === m.team) || allies.some((z) => z.id === b.ownerId))) continue;
    const life = min(
      midGameStart ? 0.7 : 1.2,
      b.remainingTime ?? b.ttl ?? c.bulletTtl,
      c.bulletTtl - (b.age || 0)
    );
    if (life <= 0 || len(b.x - X, b.y - Y) > (V + F) * life + 55) continue;
    const path = trace(b.x, b.y, b.vx, b.vy, life, 12);
    for (let j = own && !b.bounces && (b.age || 0) < (c.selfHitGrace ?? 0.16) ? 1 : 0; j < path.length; j++) {
      const s = path[j];
      const r2 = gap(s.x - X, s.y - Y, s.u, s.v, s.d);
      if (r2 > (F * (s.t + s.d) + 55) ** 2) continue;
      if (r2 < (R + 13) ** 2) {
        urgent = true;
        const t = s.t + clamp(((X - s.x) * s.u + (Y - s.y) * s.v) / (s.u * s.u + s.v * s.v + 1e-9), 0, s.d);
        if (t < nearest) {
          nearest = t;
          dodge = atan2(s.v, s.u) + PI / 2;
        }
      }
      for (let k = (s.t / h) | 0; k < steps && k * h < s.t + s.d; k++) {
        const t = max(k * h, s.t),
          d = min((k + 1) * h, s.t + s.d) - t;
        bins[k].push({ x: s.x + s.u * (t - s.t), y: s.y + s.v * (t - s.t), u: s.u, v: s.v, off: t - k * h, d });
      }
    }
  }

  // 若中途接手危险局面，先用已有轨迹作一次短避让。近处有对手时保留完整开火判断。
  if (midGameStart && bins.some((b) => b.length) && busy) return initialDodge();
  function initialDodge() {
    let best = -1e12,
      move = 0,
      turn = 0;
    for (const m0 of [-1, 1, 0])
      for (const t0 of [-1, 1, 0]) {
        let x = X,
          y = Y,
          b = A,
          score = m0 ? 1 : 0;
        for (let j = 0; j < 7; j++) {
          const vel = m0 > 0 ? F : m0 < 0 ? -c.tankReverseSpeed : 0,
            angle = b + t0 * O * h * 0.59;
          b += O * h * t0;
          slide(x, y, x + cos(angle) * vel * h, y + sin(angle) * vel * h);
          const u = (projected.x - x) / h,
            v = (projected.y - y) / h;
          for (const e of bins[j]) {
            const dt0 = e.off + dt * 0.25;
            const d = sqrt(gap(e.x - x - u * dt0, e.y - y - v * dt0, e.u - u, e.v - v, e.d));
            score -= (max(0, 34 - d) ** 2 + (d < R + 1 ? 100000 : 0)) * (9 - j);
          }
          x = projected.x;
          y = projected.y;
        }
        if (score > best) {
          move = m0;
          turn = t0;
          best = score;
        }
      }
    M.track = {};
    M.tick = world.tick;
    M.x = X;
    M.y = Y;
    M.move = move;
    M.turn = turn;
    M.cover = null;
    M.stuck = M.escape = M.detour = 0;
    M.anchor = null;
    return { move, turn, shoot: false };
  }
  // 用最近的角速度修正弧线运动，刚刚倒车的目标降低提前量。
  const oldTrack = fresh ? {} : M.track || {},
    track = (M.track = {});
  function actor(z) {
    const x = z.x - X,
      y = z.y - Y,
      i = cell(z.x, z.y),
      r = len(x, y);
    let u = z.vx || 0,
      v = z.vy || 0,
      omega = 0;
    const p = oldTrack["#" + z.id];
    let zig = 0;
    if (p && world.tick > M.tick && world.tick <= M.tick + 2) {
      const turn = clamp(wrap(z.angle - p.a) / dt, -O, O);
      omega = 0.7 * turn + 0.3 * p.w;
      zig = p.u * u + p.v * v < -2000 ? 0.65 : max(0, p.zig - dt);
    }
    track["#" + z.id] = {
      a: z.angle,
      u,
      v,
      w: omega,
      zig,
      closing: (p ? p.closing * 0.951 : 0) + (r < 250 && (-x * u - y * v) / max(1, r) > 80 ? 1 : 0),
      engaged: (p ? p.engaged * 0.951 : 0) + (r < 250 ? 1 : 0),
      // 对每个可见对象单独更新三种移动方向的计数，采用 Dirichlet(1,1,1) 先验。
      forward: (p ? p.forward : 1) + +(u * cos(z.angle) + v * sin(z.angle) > 50),
      reverse: (p ? p.reverse : 1) + +(u * cos(z.angle) + v * sin(z.angle) < -38),
      idle:
        (p ? p.idle : 1) +
        +(u * cos(z.angle) + v * sin(z.angle) >= -38 && u * cos(z.angle) + v * sin(z.angle) <= 50)
    };
    const q = clamp((r - L) / V, 0, 0.62) * omega * 0.41;
    const k =
      (zig > 0 && r > 92 ? 0.66 : 1) *
      (1 - q * q * 0.15) *
      (r < 145 && abs(x * sin(z.angle) - y * cos(z.angle)) < r * 0.45 ? 0.45 : 1);
    const lateral = abs(x * sin(z.angle) - y * cos(z.angle)) / max(1, r);
    // 近身时反向和刹车很快，瞄准重心，远处再按转向修正提前量。
    const weight = r < 138 ? (duelOnly ? (lateral < 0.48 ? 0.06 : 0.19) : lateral < 0.48 ? 0.16 : 0.45) : k;
    let vx = weight * (u * cos(q) - v * sin(q)),
      vy = weight * (v * cos(q) + u * sin(q));
    return {
      z,
      x,
      y,
      i,
      r,
      u: vx,
      v: vy,
      time: ray(z.x, z.y, vx, vy, 0.84, B),
      hops: dist[i] < 0 ? N : dist[i],
      fx: cos(z.angle),
      fy: sin(z.angle)
    };
  }
  const foes = world.enemies.map(actor);
  for (const f of foes) {
    f.open = ray(X, Y, f.x, f.y, 1, P) >= 0.999;
    f.rank = f.hops * 56 + f.r * 0.45 - (f.open ? 85 : 0) - (f.z.id === M.target ? 32 : 0);
  }
  foes.sort((a, b) => a.rank - b.rank);
  let focus = foes[0],
    aim = A,
    best = Infinity,
    bank = 0,
    ax = 0,
    ay = 0;

  // 计算移动目标的截击点。单次反弹使用镜像点，再复核两段路径。
  function sight(f, x, y, u, v, axis, face, w) {
    const b = x * u + y * v - L * V,
      q = V * V - u * u - v * v;
    if (q <= 0) return;
    const t = min(f.time, max(0, (b + sqrt(max(0, b * b + q * (x * x + y * y - L * L)))) / q));
    x += u * t;
    y += v * t;
    const d = len(x, y),
      angle = atan2(y, x);
    const cost = d / V + (0.69 * abs(wrap(angle - A))) / O + (axis ? 0.29 : 0) + (f.z.id === M.target ? -0.08 : 0);
    if (cost >= best || d > (axis ? 410 : 610)) return;
    if (axis) {
      const r = face / (axis === 1 ? x : y);
      if (!(r > 0 && r < 1) || r * d < L + 7) return;
      const cross = axis === 1 ? Y + y * r : X + x * r;
      const j = axis === 1 ? 1 : 0;
      if (cross < w[j] + 1 || cross > w[j + 2] - 1) return;
      if (abs(ray(X, Y, x, y, 1, P) - r) > 0.0001 || side !== axis) return;
      if (ray(X + x * r, Y + y * r, axis === 1 ? -x : x, axis === 2 ? -y : y, 1 - r, P) < 1 - r - 0.0001) return;
    } else if (ray(X, Y, x, y, 1, P) < 0.999) return;
    best = cost;
    focus = f;
    aim = angle;
    bank = axis;
    ax = x;
    ay = y;
  }
  for (let fi = 0; fi < foes.length; fi++) {
    const f = foes[fi];
    sight(f, f.x, f.y, f.u, f.v, 0);
  }
  if (best > 0.32 && now() < deadline) {
    for (let i = 0; i < min(M.tick == null ? 1 : 3, foes.length); i++) {
      const f = foes[i];
      if (now() >= deadline) break;
      if (f.r > 510) continue;
      for (let wi = 0; wi < walls.length; wi++) {
        const w = walls[wi];
        if (w[0] === w[2]) {
          const x = w[0] - X + (w[0] > X ? -P : P);
          sight(f, 2 * x - f.x, f.y, -f.u, f.v, 1, x, w);
        } else {
          const y = w[1] - Y + (w[1] > Y ? -P : P);
          sight(f, f.x, 2 * y - f.y, f.u, -f.v, 2, y, w);
        }
      }
    }
  }
  // 目标被遮挡且弹量充足时，每三帧搜索一次双反弹，后续帧复核上次的角度。
  if (
    best === Infinity &&
    !urgent &&
    !focus.open &&
    focus.r < 234 &&
    focus.hops < 7 &&
    count < 2 &&
    m.cooldown < 0.1
  )
    doubleBank();
  function doubleBank() {
    const f = focus;
    function tryBank(angle) {
      const turn = abs(wrap(angle - A));
      if (turn > 0.69 || best < 0.42 + turn / O) return;
      let u = cos(angle) * V,
        v = sin(angle) * V;
      let x = X + (u * L) / V,
        y = Y + (v * L) / V,
        t = 0;
      for (let j = 0; j < 3; j++) {
        const d = ray(x, y, u, v, 1.12 - t, P);
        if (!j && d < 0.049) return;
        if (j === 2) {
          const it = impact({ x, y, u, v, t, d }, f, R - 5, 0);
          if (it === Infinity || it + turn / O + 0.32 >= best) return;
          best = it + turn / O + 0.32;
          aim = angle;
          bank = 3;
          ax = cos(angle) * (L + it * V);
          ay = sin(angle) * (L + it * V);
          M.bankAngle = angle;
          return;
        }
        if (!side || side >= 3 || d < 0.001) return;
        if (j === 1 && gap(x - X, y - Y, u, v, d) < (R + 11) ** 2) return;
        x += u * d;
        y += v * d;
        t += d;
        if (side & 1) u = -u;
        if (side & 2) v = -v;
        x += u * 1e-6;
        y += v * 1e-6;
      }
    }
    if (Number.isFinite(M.bankAngle)) tryBank(M.bankAngle);
    if (world.tick % 3 === 0 || bank === 3) {
      const center = bank === 3 ? aim : A,
        n = bank === 3 ? 3 : 16;
      for (let j = 0; j <= n && now() < deadline; j++) {
        tryBank(center + j * 0.058);
        if (j) tryBank(center - j * 0.058);
      }
    }
  }

  if (focus.open && focus.r < 265 && (bank || best === Infinity)) {
    best = focus.r / V;
    bank = 0;
    ax = focus.x;
    ay = focus.y;
    aim = atan2(ay, ax);
  }
  M.target = focus.z.id;
  M.stuck = !fresh && abs(M.move) > 0.65 && len(X - M.x, Y - M.y) < F * dt * 0.19 ? (M.stuck || 0) + dt : 0;
  M.escape = fresh ? 0 : max(0, (M.escape || 0) - dt);
  if (M.stuck > 0.2) {
    M.escape = 0.47;
    M.stuck = 0;
  }

  // 优先采用引擎提供的弹量和冷却。旧接口从在场子弹和弹龄估计。
  const incoming = urgent;
  let combat = best < Infinity && (!M.escape || (focus.open && focus.r < 171)) && focus.r < 440;
  const crowd = foes.some((f) => f !== focus && ((f.open && f.r < 328) || (f.hops < 3 && f.r < 146)));
  for (const f of foes) {
    let n = 0,
      wait = 0,
      life = c.bulletTtl;
    for (let bi = 0; bi < world.bullets.length; bi++) {
      const b = world.bullets[bi];
      if (b.ownerId === f.z.id) {
        n++;
        wait = max(wait, c.fireCooldown - (b.age || 0));
        life = min(life, b.remainingTime ?? b.ttl ?? c.bulletTtl, c.bulletTtl - (b.age || 0));
      }
    }
    const err = abs(wrap(atan2(-f.y, -f.x) - f.z.angle));
    f.used = f.z.activeBullets ?? n;
    f.empty = f.used >= c.maxBullets;
    f.reload = max(f.z.cooldown ?? wait, f.empty ? life : 0);
    f.delay = max(f.reload, (err - 0.16) / O);
  }
  const free = min(5, m.maxBullets || c.maxBullets) - max(m.activeBullets || 0, count);
  const ready = free > 0 && m.cooldown <= dt * 0.5 + 1e-8;
  let clear = combat && !bank && ray(X, Y, focus.x, focus.y, 1, B - 0.05) > 0.999;
  // 安全检查反复否决同一个角度时，短暂改走下一处路口，避免在墙边空等。
  if (fresh) {
    M.detour = 0;
    M.anchor = null;
  }
  M.detour = max(0, (M.detour || 0) - dt);
  if (!M.anchor || len(X - M.anchor.x, Y - M.anchor.y) > 37 || M.fired) {
    M.anchor = { x: X, y: Y, t: world.time };
  }
  const stalled = world.time - M.anchor.t > 1.72 && ready && !incoming;
  if (stalled && (!clear || bank || focus.r > 150)) {
    M.detour = 0.77;
    M.anchor = null;
  }
  if (M.detour > 0 && (!focus.open || focus.r > 115) && !incoming) combat = false;
  if (!combat) clear = false;
  const chase = focus.empty && focus.delay > 0.55 && free > 0 && !crowd;
  if (chase && !clear && focus.r > 78) combat = false;
  const aimTime = max(m.cooldown, max(0, abs(wrap(aim - A)) - 0.12) / O);
  const lead = focus.delay - aimTime;
  // 弹药见底或对手先转正时，优先脱离近身区。
  const bearing = atan2(focus.y, focus.x);
  const faceTime = max(0, (abs(wrap(bearing - A)) - 0.11) / O);
  const retreat =
    combat &&
    focus.open &&
    focus.r < 210 &&
    !focus.empty &&
    focus.delay < 0.25 &&
    (!free ||
      (free === 1 && focus.used < 4 && focus.r > 125) ||
      faceTime > focus.delay + 0.17 ||
      m.cooldown > focus.delay + 0.1);
  const rush =
    !retreat && clear && free > 0 && !crowd && (focus.empty || lead > 0.12 || (ready && aimTime < 0.29));
  const duel = focus.open && focus.r < 156 && focus.delay < 0.105 && !focus.empty;
  const contest = duel && !bank && abs(wrap(bearing - A)) < 0.37 && free && m.cooldown < 0.065;
  const kite = combat && !rush && (free < 1 || lead < -0.13 || (m.cooldown > 0.07 && focus.delay < 0.09));
  for (let i = 0; i < min(4, foes.length); i++) {
    const f = foes[i];
    if (!f.open || f.r > 325 || f.x * f.fx + f.y * f.fy >= 0 || abs(f.x * f.fy - f.y * f.fx) > R + 12) continue;
    if (f.delay > 0.135) continue;
    f.threat = true;
    const t = (f.r - L) / V;
    if (t < nearest) {
      dodge = f.z.angle + PI / 2;
      nearest = t;
    }
    urgent = true;
  }
  // 把下一次可能的迎面开火作为较低权重的威胁，提前给倒车转弯留位置。
  const forecast = [];
  for (let i = 0; i < min(foes.length, 4); i++) {
    const f = foes[i];
    if (!f.open || f.r > 125 || f.delay > 0.05 || f.empty) continue;
    const err = wrap(atan2(-f.y, -f.x) - f.z.angle),
      at = max(0, f.reload - dt * 0.5, (abs(err) - R / max(28, f.r) - da * 0.5) / O);
    if (at > 0.05) continue;
    const ang = f.z.angle + clamp(err, -O * (at + dt * 0.5), O * (at + dt * 0.5));
    const u = cos(ang),
      v = sin(ang);
    const start = at;
    forecast.push({
      x: f.z.x + (L + 2 - V * start) * u,
      y: f.z.y + (L + 2 - V * start) * v,
      u: u * V,
      v: v * V,
      start,
      weight: clamp((125 + 18 - f.r) / 42, 0.2, 1) * clamp(1.18 - at * 6, 0.42, 1)
    });
  }
  let gx = X,
    gy = Y;
  if (rush) {
    gx = focus.z.x;
    gy = focus.z.y;
  } else if (M.escape > 0) {
    gx = cx(start);
    gy = cy(start);
  } else if (!retreat && (!combat || focus.r > (crowd ? 270 : 208))) {
    let i = focus.i;
    for (let k = 0; k < N && i !== start && dist[i] > 0; k++, i = next[i]) {
      if (dist[i] > 3) continue;
      gx = cx(i);
      gy = cy(i);
      if (ray(X, Y, gx - X, gy - Y, 1, B - 0.05) > 0.999) break;
    }
    if (focus.i === start) {
      gx = focus.z.x;
      gy = focus.z.y;
    } else if (i === start) {
      gx = cx(start);
      gy = cy(start);
    }
  } else if (retreat || focus.r < (crowd ? 175 : 116)) {
    let value = -Infinity;
    for (let k = 1; k < tail && dist[q[k]] <= 2; k++) {
      const i = q[k],
        x = cx(i),
        y = cy(i);
      if (ray(X, Y, x - X, y - Y, 1, B - 0.05) < 0.999) continue;
      let d = Infinity;
      for (const f of foes) d = min(d, len(x - f.z.x, y - f.z.y));
      const w = a.cells[(i / W) | 0][i % W];
      const cover = retreat && ray(x, y, focus.z.x - x, focus.z.y - y, 1, P) < 0.99;
      const score = d - 21 * dist[i] - (w.n + w.s + w.w + w.e >= 3 ? 72 : 0) + (cover ? 64 : 0);
      if (score > value) {
        value = score;
        gx = x;
        gy = y;
      }
    }
  }
  // 只在先手落后时比较撤到拐角和原地迎击。沿途威胁来自实际在场的弹道。
  let coverGoal = null;
  if (fresh) M.cover = null;
  if (!multiGame && duelOnly && !team) {
    const tNow = world.time,
      losing =
        focus.delay < 0.21 && (free === 0 || m.cooldown > focus.delay + 0.065 || faceTime > focus.delay + 0.112);
    const need =
      (!free || (free === 1 && m.cooldown > 0.09)) &&
      focus.open &&
      focus.r < 218 &&
      focus.r > 56 &&
      !focus.empty &&
      (retreat || losing);
    const switchBack = free && (focus.delay > aimTime + 0.116 || (ready && focus.r < 96 && aimTime < 0.12));
    if (switchBack || focus.empty || M.escape || (M.cover && (M.cover.until < tNow || M.cover.id !== focus.z.id)))
      M.cover = null;
    if (need && !switchBack && !M.escape && (!M.cover || M.cover.update <= tNow) && now() < deadline)
      planRecovery();
    function planRecovery() {
      const px = focus.z.x,
        py = focus.z.y;
      let bestV = -Infinity,
        winner = null;
      // 每半秒扩展一次相邻通道。局势图中的概率只是带惯性和追击偏好的估计。
      const countH = 6,
        danger = new Array(countH * N).fill(0),
        mass = new Array(countH * N).fill(0);
      const adj = grid.adj || (grid.adj = new Array(N));
      function exitsAt(i) {
        if (adj[i]) return adj[i];
        const col = i % W,
          w = a.cells[(i / W) | 0][col],
          r = [];
        if (!w.n && i >= W) r.push(i - W);
        if (!w.e && col < W - 1) r.push(i + 1);
        if (!w.s && i + W < N) r.push(i + W);
        if (!w.w && col) r.push(i - 1);
        return (adj[i] = r);
      }
      const momentumX = focus.z.vx || 0,
        momentumY = focus.z.vy || 0;
      let occupied = [focus.i],
        prev = new Array(N).fill(0);
      prev[focus.i] = 1;
      for (let k = 0; k < countH; k++) {
        const cells = [],
          off = k * N;
        const stay = k ? 0.26 : abs(momentumX) + abs(momentumY) < 45 ? 0.53 : 0.16;
        for (const i of occupied) {
          const w = prev[i],
            adj0 = exitsAt(i);
          if (w < 0.0003) continue;
          if (mass[off + i] === 0) cells.push(i);
          mass[off + i] += w * (adj0.length ? stay : 1);
          let norm = 0;
          const weights = [];
          for (const j of adj0) {
            const dx = cx(j) - cx(i),
              dy = cy(j) - cy(i);
            const drift = (dx * momentumX + dy * momentumY) / (S * F);
            const closing = (dx * (X - cx(i)) + dy * (Y - cy(i))) / (S * max(1, len(X - cx(i), Y - cy(i))));
            const h = max(0.06, 1 + closing * 0.63 + drift * (k === 0 ? 1.26 : k === 1 ? 0.47 : 0.15));
            weights.push(h);
            norm += h;
          }
          for (let q0 = 0; q0 < adj0.length; q0++) {
            const j = adj0[q0];
            if (!mass[off + j]) cells.push(j);
            mass[off + j] += (w * (1 - stay) * weights[q0]) / norm;
          }
        }
        prev = mass.slice(off, off + N);
        occupied = cells;
      }
      // 在场轨迹只记入其穿过的时间层。近身仍由独立的连续碰撞检查处理。
      for (const b of world.bullets) {
        if (now() >= deadline) break;
        const end = min(3, b.remainingTime ?? b.ttl ?? c.bulletTtl, c.bulletTtl - (b.age || 0));
        if (end <= 0 || len(b.x - X, b.y - Y) > V * end + 300) continue;
        const path = trace(b.x, b.y, b.vx, b.vy, end, 18);
        for (const u of path)
          for (let t = 0.035; t < u.d + 0.035; t += 0.118) {
            const dt0 = min(u.d, t),
              h0 = min(countH - 1, ((u.t + dt0) * 2) | 0);
            const i = cell(u.x + dt0 * u.u, u.y + dt0 * u.v);
            danger[h0 * N + i] += 1;
          }
      }
      const previous = grid.field,
        fade = previous ? clamp(1 - (tNow - previous.t) / 0.75, 0, 1) : 0;
      grid.field = { t: tNow, mass, danger };
      function localPressure(i, t) {
        const row = clamp(Math.round(t * 2) - 1, 0, countH - 1) * N;
        let p = mass[row + i] * 1.4,
          fire = danger[row + i] * 0.29;
        for (const near of exitsAt(i)) p += mass[row + near] * 0.61;
        if (fade) {
          const old = clamp(Math.round((t + tNow - previous.t) * 2) - 1, 0, countH - 1) * N;
          fire += min(1, previous.danger[old + i] * 0.26) * fade * 0.25;
          p += previous.mass[old + i] * fade * 0.23;
        }
        return p * 92 + min(1.75, fire) * 44;
      }
      function returnValue(i, t) {
        const pt = clamp(Math.round(t * 2), 0, countH - 1) * N;
        const v = exitsAt(i);
        let lines = 0,
          safe = 0;
        for (const j of v) {
          if (danger[pt + j] < 2 && mass[pt + j] < 0.14) safe++;
          if (mass[pt + j] > 0.055 || (mass[pt + j] > 0.018 && dist[j] === dist[i] - 1)) lines += mass[pt + j];
        }
        const reloaded = m.cooldown < t + 0.24 && free > 0;
        return (safe ? min(2, safe) * 8 : -34) + (reloaded ? 1 : -1) * min(30, lines * 107);
      }

      for (let k = 0; k < min(tail, 24) && dist[q[k]] <= 4; k++) {
        if ((k & 3) === 3 && now() >= deadline) break;
        const end = q[k];
        const ex = cx(end),
          ey = cy(end),
          dx = ex - X,
          dy = ey - Y,
          ed = len(dx, dy);
        if (ed < 15 || ed > 272) continue;
        const w = a.cells[(end / W) | 0][end % W],
          exits = 4 - w.n - w.s - w.e - w.w;
        let first = end;
        for (let it = 0; it < 4 && first !== start; it++) {
          if (ray(X, Y, cx(first) - X, cy(first) - Y, 1, B - 0.06) > 0.999) break;
          first = next[first];
        }
        const gx0 = cx(first),
          gy0 = cy(first),
          dx0 = gx0 - X,
          dy0 = gy0 - Y,
          r0 = len(dx0, dy0);
        if (r0 < 6 || ray(X, Y, dx0, dy0, 1, B - 0.06) < 0.999) continue;
        const inc = (dx0 * focus.x + dy0 * focus.y) / max(1, focus.r * r0);
        if (inc > 0.33 && focus.r < 140) continue;
        const eang = abs(wrap(atan2(dy0, dx0) - A));
        const turnCost = min(eang / O + r0 / F, (PI - eang) / O + r0 / c.tankReverseSpeed);
        const eta = turnCost + (first === end ? 0 : len(gx0 - ex, gy0 - ey) / F);
        const blocked = ray(px, py, ex - px, ey - py, 1, P) < 0.998;
        const hidden = ray(px, py, dx0 + X - px, dy0 + Y - py, 1, P) < 0.998;
        const setBack = len(px - ex, py - ey);
        const exitAdv = min(2.2, setBack / F + (blocked ? 0.34 : 0)) - eta;
        let score =
          (blocked ? 68 : 0) +
          (hidden ? 49 : 0) +
          min(65, setBack * 0.33) +
          exits * 13 -
          (exits <= 1 ? 68 : 0) -
          eta * 40 -
          inc * 35 +
          clamp(exitAdv, -0.6, 0.55) * 38;
        if (first === end && blocked && exitAdv > -0.2) score += 17;
        if (M.cover && M.cover.end === end) score += 18;
        const exposure = localPressure(end, eta) * 0.78 + localPressure(first, turnCost) * 0.61;
        const room = returnValue(end, eta);
        score += room - exposure;
        if (!blocked && eta < 0.89 && focus.delay < 0.18) score -= 28;
        if (eta > 2.92) score -= 36;
        if (score > bestV) {
          bestV = score;
          winner = { x: gx0, y: gy0, end, id: focus.z.id, until: tNow + 0.56, update: tNow + 0.16, hidden, score };
        }
      }
      if (winner && bestV > 12) M.cover = winner;
    }
    if (M.cover && len(M.cover.x - X, M.cover.y - Y) > 9 && (!focus.open || need || !ready) && !contest) {
      const z = M.cover;
      if ((focus.r > 102 || !free || m.cooldown > 0.08) && ray(X, Y, z.x - X, z.y - Y, 1, B - 0.06) >= 0.999) {
        gx = z.x;
        gy = z.y;
        coverGoal = atan2(gy - Y, gx - X);
      } else M.cover = null;
    }
  }

  // 混战时先守住接近的通道口，来敌进入视野或人数变少后恢复接战。
  let watch = null;
  if (
    !team &&
    foes.length >= 3 &&
    world.time < 47 &&
    (world.time < 28 || foes.length > 4) &&
    !foes.some((f) => f.open && f.r < 166) &&
    !M.escape
  ) {
    combat = false;
    gx = X;
    gy = Y;
    watch = best < Infinity ? aim : bearing;
    if (!focus.open && best === Infinity) {
      for (let i = focus.i, n = 0; n < N && i >= 0 && i !== start && dist[i] > 0; n++, i = next[i]) {
        if (dist[i] <= 3 && ray(X, Y, cx(i) - X, cy(i) - Y, 1, P) > 0.999) {
          watch = atan2(cy(i) - Y, cx(i) - X);
          break;
        }
      }
    }
  }
  const gd = len(gx - X, gy - Y),
    nav = watch == null ? atan2(gy - Y, gx - X) : watch;

  // 友伤开启时，同时避开队友当前位置和按速度预测的行进路径。
  const friends = ff
    ? allies.map((z) => {
        const f = actor(z);
        f.u = z.vx || 0;
        f.v = z.vy || 0;
        f.time = ray(z.x, z.y, f.u, f.v, 0.95, B);
        return f;
      })
    : [];
  const steer = (ang) => clamp(wrap(ang - A) / da, -1, 1);
  const engage = focus.open && focus.r < 232 && !bank && watch == null && (combat || focus.r < 170) && free > 0;
  const rel = wrap(bearing - A),
    radius = focus.r;
  const lateral = ((focus.z.vy || 0) * focus.x - (focus.z.vx || 0) * focus.y) / max(radius, 1);
  const leading = clamp((lateral * cfg.lead * max(0, radius - 31)) / V, -12, 12);
  const fan =
    engage && cfg.fan && radius > 34 && radius < 160 && abs(rel) < 0.58 && m.cooldown < 0.1 && now() < deadline
      ? envelope()
      : null;
  let offset = fan ? leading + cfg.fan * (fan.shift - leading) : leading;
  if (radius < 110 && focus.delay < 0.11) offset *= cfg.closeAim;
  if (engage) aim = bearing + offset / max(1, radius);
  const ac = steer(aim);

  // 求第一次接触的时间，分开处理运动阶段和撞墙后的静止阶段。
  function impact(s, f, r, delay) {
    const start = min(f.time, s.t + delay),
      n = clamp(f.time - s.t - delay, 0, s.d);
    for (let i = 0; i < 2; i++) {
      const t = i ? n : 0,
        d = i ? s.d - n : n;
      if (d <= 0) continue;
      const x = s.x + s.u * t - f.z.x - f.u * (start + t);
      const y = s.y + s.v * t - f.z.y - f.v * (start + t);
      const u = s.u - (i ? 0 : f.u),
        v = s.v - (i ? 0 : f.v);
      const vv = u * u + v * v + 1e-9,
        k = -(x * u + y * v) / vv;
      const dd = r * r - (x + u * k) ** 2 - (y + v * k) ** 2;
      if (dd < 0) continue;
      const e = sqrt(dd / vv);
      if (k + e >= 0 && k - e <= d) return s.t + t + max(0, k - e);
    }
    return Infinity;
  }

  // 依次检验直射、一次和二次回弹，同时检查友伤和可能的自伤。
  function clearMuzzle(angle) {
    const d = L + c.bulletRadius + max(1.5, F * dt) + 1;
    return ray(X, Y, cos(angle), sin(angle), d, P + 1.2) >= d - 0.001;
  }
  function check(cmd) {
    // 引擎每次决策后先执行半帧转向和移动，再尝试开火。
    const angle = A + cmd * da * 0.5,
      u = cos(angle),
      v = sin(angle);
    if (!clearMuzzle(angle)) return null;
    const path = trace(X + u * L, Y + v * L, u * V, v * V, ff ? c.bulletTtl : 1.85, ff ? 52 : 7);
    let hit = Infinity,
      bounce = -1,
      r = 1e9,
      mark = focus;
    for (let j = 0; j < path.length; j++) {
      const s = path[j];
      if (j < 3 && s.t < hit) {
        for (let fi = 0; fi < foes.length; fi++) {
          const f = foes[fi];
          const t = impact(s, f, R - (j ? 3 : f.r < 85 ? 1.5 : f.r < 130 ? 2.3 : 6), dt * 0.25);
          if (t < hit) {
            hit = t;
            bounce = j;
            r = f.r;
            mark = f;
          }
        }
      }
      for (let fi = 0; fi < friends.length; fi++) {
        const f = friends[fi];
        const guard = R + 5 + min(13, s.t * 4);
        if (impact(s, f, guard, 0) < Infinity || gap(s.x - f.z.x, s.y - f.z.y, s.u, s.v, s.d) < guard * guard)
          return null;
      }
    }
    // 留出近战用弹。面对近处已经转正的对手，提前放宽出手条件。
    if (
      fan &&
      fan.coverage > 0.33 &&
      abs(wrap(angle - aim)) * radius <= windowPx &&
      path[0].d * V + L >= radius - 9
    ) {
      if (hit === Infinity || bounce > 0) {
        hit = max(0.01, (radius - L - 12) / V);
        mark = focus;
        r = radius;
        bounce = 0;
      }
    }
    if (hit === Infinity) return null;
    const slow = len(mark.z.vx || 0, mark.z.vy || 0) < 18;
    const pressure =
      free >= 5 &&
      r < 260 &&
      hit < 1.05 &&
      slow &&
      (bounce > 0 || mark.delay > 0.28 || (r > 150 && mark.delay > 0.13));
    const center = abs(u * mark.y - v * mark.x);
    const dHead = abs(mark.x * mark.fy - mark.y * mark.fx) / max(1, r);
    const faceOff = bounce === 0 && mark.open && dHead < 0.4 && r < 140;
    if (engage && !pressure && !bounce && mark === focus) {
      if (!permit || (fan ? abs(wrap(angle - aim)) * radius : center) > windowPx) return null;
    } else if (!pressure && bounce) {
      if (free < 4 || hit > 0.65 || r > 214 || (free === 4 && hit > 0.41)) return null;
    } else if (!pressure) {
      const maxR = faceOff ? (mark.delay < 0.18 ? 103 : 86) : 87;
      const reserve = faceOff ? (free === 1 ? 21 : free === 2 ? 2 : 0) : free === 1 ? 14 : free === 2 ? 6 : 0;
      if (r > maxR - reserve && hit > 0.164 && !(free >= 4 && r < 141 && (mark.delay > 0.32 || hit < 0.215)))
        return null;
      if (free <= 1 && r > 83 && hit > 0.145) return null;
      if (duelOnly && mark.open && r > 52) {
        const tolerance = (faceOff ? 4 : 6) + max(0, 84 - r) * 0.09;
        if (center > tolerance && (mark.delay > 0.03 || r > 70)) return null;
      } else if (!duelOnly && faceOff && r > 76 && center > 7 && mark.delay > 0.03) return null;
    }
    // 近处先命中的直射允许抢先出手。其余回弹与走位一起验证。
    const sure = bounce === 0 && (hit < 0.105 || (faceOff && center < 5 && r < 83));
    const back = [];
    for (let j = 1; j < path.length; j++) {
      const s = path[j];
      if (s.t > 1.2 || (sure && s.t > hit)) break;
      if (s.t < 0.285 && gap(s.x - X, s.y - Y, s.u, s.v, min(s.d, 0.285 - s.t)) < (R + 3) ** 2) return null;
      for (let k = (s.t / h) | 0; k < steps && k * h < s.t + s.d; k++) {
        const t = max(s.t, k * h),
          d = min(s.t + s.d, (k + 1) * h) - t;
        back.push({ k, x: s.x + (t - s.t) * s.u, y: s.y + (t - s.t) * s.v, u: s.u, v: s.v, off: t - k * h, d });
      }
    }
    return {
      cmd,
      hit,
      back,
      reward: (sure ? 1320 : faceOff ? 550 : hit < 0.5 ? 330 : 135) / (1 + hit) - bounce * 22
    };
  }
  let shotCmd = clamp(ac * 2, -1, 1);
  const windowPx = cfg.spread + max(0, 78 - radius) * 0.19;
  const tempo = track["#" + focus.z.id];
  const advance = clamp(((tempo.closing + 1) / (tempo.engaged + 3)) * 2 - 0.52, 0, 1);
  const budget = cfg.reserve ? max(0, 4 - free) * cfg.reserve : free < 2 ? 20 : 0;
  const permit =
    radius < max(68, cfg.range + advance * cfg.adapt - budget) ||
    (radius < 145 && focus.delay > 0.32 && free >= 3) ||
    (fan && fan.coverage > 0.93 && radius < 142 && free >= 2);
  let shot = null;
  if (ready) {
    shot = check(engage ? shotCmd : clamp(ac * 2, -1, 1));
    if (!shot && abs(ac) > 0.06) shot = check(0);
    if (!shot && !ff && !combat && now() < deadline) shot = check(1) || check(-1);
  }
  const moving = gd > 6,
    goalRange = rush ? (lead > 0.09 ? 45 : 71) : kite ? 170 : crowd ? 182 : 111,
    // 网站判定半径为两半径之和减 1.5，混战时额外留出转向余量。
    hitRadius = c.hitRadius ?? R - 1.5,
    dangerRadius = duelOnly ? hitRadius + 1 : R + 1.25,
    safe = duelOnly ? hitRadius + 1.3 : R + 2.5;
  function finish(move, turn, shoot) {
    if (shoot) {
      M.detour = 0;
      M.anchor = null;
    }
    M.x = X;
    M.y = Y;
    M.tick = world.tick;
    M.move = move;
    M.turn = turn;
    M.fired = shoot;
    return { move, turn, shoot };
  }
  if (
    fresh &&
    duelOnly &&
    !team &&
    contest &&
    shot &&
    !bank &&
    shot.hit < 0.14 &&
    !shot.back.length &&
    !bins.some((b) => b.length)
  )
    return finish(-1, shot.cmd, true);
  if (cfg.corner && !engage && now() < deadline && !shot) {
    const meet = intercept();
    if (meet) return meet;
  }
  if (engage && now() < deadline) {
    const bad = abs(rel) > 0.33 || m.cooldown > 0.05;
    const danger = focus.delay < 0.105 && radius < cfg.back;
    let desired =
      danger || (bad && radius < cfg.attack) ? -1 : radius > cfg.attack || focus.delay > 0.12 ? 1 : cfg.advance;

    // 双方都能很快转正时以可脱离的间距为约束。把追击、抢先接近和减速区分开。
    const theirTurn = abs(wrap(bearing + PI - focus.z.angle));
    const myTurn = abs(rel);
    const them = focus.delay,
      us = max(m.cooldown, (myTurn - 0.115) / O);
    const entering = max(0, -((focus.z.vx || 0) * focus.x + (focus.z.vy || 0) * focus.y) / max(1, radius));
    const closeState = radius < 202 && (advance > cfg.aware || myTurn > 0.31 || focus.delay < 0.1);
    if (!closeState && radius < 178 && now() < deadline) desired = contestMove(desired);
    if (closeState) {
      const loose = focus.empty || them > 0.19;
      const safe = cfg.stop + clamp((0.18 + us - them) * entering, 0, 25);
      const edge = them - us;
      if (myTurn > 0.28 && theirTurn < myTurn + 0.13 && radius < safe + 16) desired = -1;
      else if (edge > 0.085 || loose) desired = 1;
      else if (radius < safe && them < 0.08) desired = -1;
      else if (radius < safe + 10 && !shot && them < 0.08) desired = cfg.coast;
      else desired = 1;
      if (shot && them < 0.08 && radius < cfg.retreat) desired = -1;
      if (shot && them > 0.12) desired = 1;
      if (radius < 70 && !shot && us > 0.05 && !focus.empty) desired = -1;
    }
    // 正对来弹时，先比较两种速度留下的反应时间。与运动方向交叉的轨迹由后面的搜索处理。
    if (incoming && desired > 0 && radius > cfg.brake && nearest < 0.57 && abs(rel) < 0.42) {
      const ux = cos(A),
        uy = sin(A);
      let forward = 1,
        backward = 1;
      for (let j = 0; j < 6; j++)
        for (const b of bins[j]) {
          const t = j * h + b.off;
          if (b.u * ux + b.v * uy > -V * 0.75) continue;
          const x = b.x - X,
            y = b.y - Y;
          const r = (c.hitRadius ?? R - 1.5) + 2;
          if (gap(x - ux * t * F, y - uy * t * F, b.u - ux * F, b.v - uy * F, b.d) < r * r)
            forward = min(forward, t);
          if (
            gap(
              x + ux * t * c.tankReverseSpeed,
              y + uy * t * c.tankReverseSpeed,
              b.u + ux * c.tankReverseSpeed,
              b.v + uy * c.tankReverseSpeed,
              b.d
            ) <
            r * r
          )
            backward = min(backward, t);
        }
      if (forward < 0.36 && backward > forward + 0.06) desired = -1;
    }
    const leadStep = clamp((dt * lateral) / max(radius, 35), -0.13, 0.13);
    const cmd = shot
      ? shot.cmd
      : steer(bearing + leadStep * cfg.track + (ready ? (offset / max(radius, 35)) * 0.42 : 0));
    const out = search(desired, cmd, !!shot);
    return finish(out.m, out.t, out.f);
  }
  // 对手被拐角遮挡时，先估计它从最短通道露面的位置和时间。
  function intercept() {
    const f = foes[0],
      z = f.z;
    if (f.open || f.hops > 5 || f.r > 305 || f.hops < 1 || M.escape || !free || watch != null || crowd) return;
    const u = z.vx || 0,
      v = z.vy || 0;
    let vx = z.x,
      vy = z.y,
      eta = 0,
      found = false,
      closing = 0;
    for (let i = f.i, k = 0; k < 4 && i !== start && i >= 0; k++) {
      i = next[i];
      if (i < 0) break;
      const x = i === start ? X : cx(i),
        y = i === start ? Y : cy(i);
      const dx = x - vx,
        dy = y - vy,
        d = len(dx, dy);
      if (!k) closing = (u * dx + v * dy) / max(1, d);
      if (ray(X, Y, x - X, y - Y, 1, P) > 0.999) {
        let lo = 0,
          hi = 1;
        for (let j = 0; j < 4; j++) {
          const t = (lo + hi) * 0.5;
          if (ray(X, Y, vx + t * dx - X, vy + t * dy - Y, 1, P) > 0.999) hi = t;
          else lo = t;
        }
        const t = min(1, hi + 9 / max(1, d));
        eta += (t * d) / F;
        vx += t * dx;
        vy += t * dy;
        found = true;
        break;
      }
      vx = x;
      vy = y;
      eta += d / F;
    }
    if (!found || eta > cfg.corner) return;
    const gap0 = len(vx - X, vy - Y);
    if (gap0 < 12 || gap0 > 225) return;
    const last = fresh ? null : M.cross;
    const startAt = last && last.id === z.id && world.time - last.time < 0.15 ? last.since : world.time;
    M.cross = { id: z.id, time: world.time, since: startAt };
    if (closing < 40 && world.time - startAt > cfg.hold) return;
    if (closing < -24 && f.r > 120) return;
    const target = atan2(vy - Y, vx - X),
      rot = steer(target);
    let throttle = gap0 > cfg.spacing + 14 ? 1 : gap0 < cfg.spacing - 12 ? -1 : 0;
    if (abs(wrap(target - A)) > 0.56) throttle = 0;
    const out = search(throttle, rot, false);
    return finish(out.m, out.t, false);
  }
  if (!urgent && !shot && !bins.some((b) => b.length)) {
    if (watch != null) return finish(0, steer(watch), false);
    if (combat && bank && ready && abs(wrap(aim - A)) > 0.15) return finish(0, ac, false);
    if (!combat && moving) {
      const reverse = focus.hops > 3 && abs(wrap(nav - A)) > 2.18;
      const goal = nav + (reverse ? PI : 0);
      return finish(abs(wrap(goal - A)) > 0.62 ? 0 : reverse ? -1 : 1, steer(goal), false);
    }
  }
  let move = 0,
    turn = 0,
    shoot = false,
    bestScore = -Infinity;
  let bestRisk = Infinity,
    course = A;
  const px = scratch.px,
    py = scratch.py;

  // 两套走位搜索使用相同的连续碰撞判据。
  function sweep(row, x, y, u, v) {
    let danger = 0;
    for (let i = 0; i < row.length; i++) {
      const s = row[i],
        t = s.off + 0.21 * dt;
      const d2 = gap(s.x - x - u * t, s.y - y - v * t, s.u - u, s.v - v, s.d);
      if (d2 >= 1600) continue;
      const d = sqrt(d2);
      if (d < dangerRadius) danger = max(danger, 1e6 + 10000 * (dangerRadius - d));
      else if (d < safe + 2) danger = max(danger, 100 * (safe + 2 - d) ** 2);
      danger += 0.25 * (40 - d) ** 2;
    }
    return danger;
  }

  // 对照前进、倒车、急停、转弯和开火组合。先排除致命路线，再比较进攻收益。
  function trial(mv, target, fire = false, swap = steps, after = mv, newAngle = target) {
    const cmd = fire ? shot.cmd : steer(target);
    const forced = fire && abs(cmd - steer(target)) > 0.01;
    let x = X,
      y = Y,
      angle = A,
      score = 0,
      risk = 0;
    if (!fresh && M.move === mv) score += 4;
    if (!mv) score -= 10;
    if (!fresh && M.turn * cmd > 0) score += 1.1;
    let fastest = Infinity,
      virtual = 0;
    for (let k = 0; k < steps; k++) {
      const desired = k < swap ? target : newAngle;
      const change = clamp(wrap(desired - angle), -O * h, O * h);
      const sign = k < swap ? mv : after;
      const stop = moving && !combat && k > 0 && len(gx - x, gy - y) < 12;
      const speedK = stop ? 0 : sign === 1 ? F : sign === -1 ? -c.tankReverseSpeed : 0;
      let mid = angle + change * 0.625;
      if (k === 0 && forced) {
        angle += cmd * da;
        const extra = clamp(wrap(desired - angle), -O * (h - dt), O * (h - dt));
        mid = angle + 0.45 * extra;
        angle += extra;
      } else angle += change;
      if (speedK) slide(x, y, x + cos(mid) * speedK * h, y + sin(mid) * speedK * h);
      const x1 = speedK ? projected.x : x,
        y1 = speedK ? projected.y : y;
      const u = (x1 - x) / h,
        v = (y1 - y) / h,
        weight = 1 - k * 0.055;
      const danger = sweep(bins[k], x, y, u, v);
      if (k < 6 && forecast.length)
        for (let fi = 0; fi < forecast.length; fi++) {
          const z = forecast[fi];
          const off = max(0, z.start - k * h);
          if (off >= h) continue;
          const t = k * h + off;
          const d = gap(
            z.x + z.u * t - x - u * (off + dt * 0.25),
            z.y + z.v * t - y - v * (off + dt * 0.25),
            z.u - u,
            z.v - v,
            h - off
          );
          if (d < 625) virtual = max(virtual, z.weight * (25 - sqrt(d)) * (1 - k * 0.075));
        }
      if (danger > 1e5) risk = max(risk, danger * weight);
      else risk += danger * weight;
      if (risk > 1e5 && bestRisk < 1e5) return;
      if (speedK && abs(u) + abs(v) < 0.28 * abs(speedK)) score -= weight * 10;
      x = px[k] = x1;
      y = py[k] = y1;

      if (coverGoal != null && !fire && (k === 0 || k === 2 || k === 5)) {
        score += (gd - len(gx - x, gy - y)) * 1.6 * weight;
        if (!k) score -= min(0.8, abs(wrap(coverGoal + (mv < 0 ? PI : 0) - A - cmd * da))) * 28;
      }
      if (k === 0 || k === 2 || k === 5 || k === 9) {
        if (moving && !rush) score += weight * (gd - len(gx - x, gy - y)) * (retreat ? 0.36 : combat ? 0.2 : 0.56);
        if (combat) {
          const dx = X + ax - x,
            dy = Y + ay - y,
            err = abs(wrap(atan2(dy, dx) - angle));
          fastest = min(fastest, k * h + err / O);
          score -= weight * min(err, 1.8) * (urgent ? 12 : 23);
          const d = len(x - focus.z.x, y - focus.z.y);
          score -=
            weight * (rush ? 1.14 : retreat ? 0.88 : kite ? 0.47 : 0.23) * abs(d - (retreat ? 206 : goalRange));
          if (rush && d < 31) score -= 90;
          if (k <= 5 && !bank && focus.open && focus.r < 215) {
            // 比较双方在同一未来位置转正、结束冷却所需的时间。
            const future = (k + 1) * h;
            const toX = focus.z.x + focus.u * min(future, 0.24, focus.time) - x;
            const toY = focus.z.y + focus.v * min(future, 0.24, focus.time) - y;
            const r = len(toX, toY),
              dir = atan2(toY, toX);
            const mine = max(0, m.cooldown - future, (abs(wrap(dir - angle)) - 0.14) / O);
            const theirs = max(
              0,
              focus.reload - future,
              (abs(wrap(dir + PI - focus.z.angle)) - 0.14) / O - future
            );
            const zone = clamp((156 - r) / 67, 0, 1);
            if (theirs < 0.1 && (mine > theirs + 0.046 || !free))
              score -= zone * weight * (69 + min(0.27, mine) * 165);
            if (mine < 0.07 && theirs > mine + 0.04 && free && !fire) score += zone * weight * 72;
          }
        }
        for (let i = 0; i < min(5, foes.length); i++) {
          const f = foes[i],
            dx = x - f.z.x,
            dy = y - f.z.y,
            d = len(dx, dy);
          if (d > 365 || (!f.open && d > 100)) continue;
          score -= weight * max(0, (rush ? 38 : crowd ? 143 : 92) - d) * 0.58;
          const line = abs(dx * f.fy - dy * f.fx);
          if (f.open && f.delay < 0.45 && dx * f.fx + dy * f.fy > 0 && line < 36) {
            score -= weight * (36 - line) * (f.threat ? 1.22 : 0.48) * (1 - d / 440);
          }
        }
      }
    }
    if (focus.open && !bank && focus.r < 208 && focus.delay < 0.35 && !focus.empty && !fire) {
      const shift = clamp((205 - focus.r) / 65, 0, 1);
      const dr = (focus.x * (px[0] - X) + focus.y * (py[0] - Y)) / max(1, focus.r);
      const ang = abs(wrap(aim - A));
      const late = max(m.cooldown, (ang - 0.11) / O) - focus.delay;
      if (late > 0.04 || (ang > 0.39 && focus.delay < 0.095) || free === 0) {
        score -= shift * dr * 10;
        if (free && ang > 0.12) score -= shift * min(1.6, abs(wrap(aim - A - cmd * da))) * 240;
      }
    }
    if (duel && focus.r < 145) {
      const closing = (focus.x * (px[0] - X) + focus.y * (py[0] - Y)) / max(1, focus.r);
      const level = clamp((147 - focus.r) / 32, 0, 1);
      if (contest) {
        const prefer = fire || focus.r < 103 ? -1 : 1;
        if (mv === prefer) score += 120;
        else if (mv === -prefer) score -= 120 * 0.44;
        score -= 145 * abs(wrap(aim - A - cmd * da));
      } else {
        if (closing > 0) score -= level * closing * (focus.r < 111 && focus.delay < 0.05 ? 16 : 6);
        if (closing < 0) score -= level * closing * (focus.r < 109 && focus.delay < 0.05 ? 4 : 1);
      }
    }
    if (combat && !fire) {
      score -= min(1.25, fastest) * (ready ? 115 : 37);
      if (ready) score -= (focus.r < 145 ? 210 : 90) * abs(wrap(aim - A - cmd * da));
    }
    if (watch != null) {
      score -= abs(wrap(watch - A - cmd * da)) * 75 + (mv ? 44 : 0);
    }
    if (moving && !combat) score -= 13 * abs(wrap(nav + (mv < 0 ? PI : 0) - angle));
    if (fire) {
      for (let si = 0; si < shot.back.length; si++) {
        const p = shot.back[si];
        const k = p.k,
          ox = k ? px[k - 1] : X,
          oy = k ? py[k - 1] : Y;
        const u = (px[k] - ox) / h,
          v = (py[k] - oy) / h;
        if (gap(p.x - ox - u * p.off, p.y - oy - v * p.off, p.u - u, p.v - v, p.d) < (R + 4) ** 2) return;
      }
      score += shot.reward;
      if (duel && aimTime < 0.13) score += mv === -1 ? 315 : mv === 1 ? -190 : 0;
    }
    if (fire && shot.hit < 0.115 && foes.length === 1 && nearest > shot.hit + 0.065) score += 1300;
    score -= risk + virtual * 6.25 * (fire && shot.hit < 0.125 ? 0.18 : 1);
    if (score > bestScore) {
      bestScore = score;
      bestRisk = risk;
      move = mv;
      turn = cmd;
      shoot = fire;
      course = target;
    }
  }
  for (const mv of [1, -1, 0]) {
    const rev = mv < 0 ? PI : 0;
    const goal = combat ? aim : nav + rev;
    if (shot) trial(mv, goal, true);
    if (coverGoal != null && mv && now() < deadline) {
      trial(mv, coverGoal + rev, false, 3, mv, aim);
      trial(mv, coverGoal + rev, false, 2, 0, aim);
    }
    trial(mv, goal);
    if (!mv) continue;
    if (combat && !bank && focus.r < 210 && now() < deadline) {
      trial(mv, goal, !!shot, 2, 0, goal);
      trial(mv, goal, !!shot, 3, -mv, goal);
      for (const z of [-1, 1]) trial(mv, A + z * 0.71, !!shot, 2, mv, aim);
    }
    if (urgent && now() < deadline) {
      trial(mv, dodge + rev, !!shot);
      trial(mv, dodge + PI + rev, !!shot);
    }
    if (now() >= deadline) continue;
    if (combat && moving) trial(mv, nav + rev, !!shot);
    trial(mv, A, !!shot);
    for (const z of [-1, 1]) {
      trial(mv, A + z * 0.63, !!shot);
      trial(mv, A + z * 1.72, !!shot);
      if (urgent) {
        trial(mv, A + z * 2.95);
        trial(mv, A + z * 0.42);
        if (shot) trial(mv, A + z * 1.4);
      }
    }
  }

  // 路线仍然危险时，追加急停、反向和连续两次变向。
  if (incoming && bestRisk > 95 && now() < deadline) extendedDodge();
  function extendedDodge() {
    for (const dir of [-1, 1]) {
      if (now() >= deadline) break;
      for (const cut of [1, 2, 3, 5]) {
        if (now() >= deadline) break;
        for (const z of [-1, 1]) {
          const a = A + z * 2.45;
          trial(dir, a, false, cut, 0, aim);
          trial(dir, a, false, cut, -dir, a);
          trial(dir, a, false, cut, dir, A - z * 1.4);
          trial(0, a, false, cut, dir, a);
        }
      }
    }
  }
  if (urgent && now() < deadline) {
    const head = course,
      dir = move || 1,
      readyShot = shoot;
    for (const cut of [2, 4, 6]) {
      if (now() >= deadline) break;
      trial(dir, head, readyShot, cut, 0, aim);
      trial(dir, head, readyShot, cut, -dir, aim);
      trial(dir, head, readyShot, cut, dir, aim);
      trial(dir, head, readyShot, cut, dir, 2 * A - head);
    }
  }
  // 多弹交叉时按时间逐层搜索，保留不同位置和朝向的候选路线。
  if (incoming && bestRisk > 145 && now() < deadline) beamDodge();
  function beamDodge() {
    const direction = O * h,
      cs = cos(direction),
      sn = sin(direction);
    const cm = cos(direction * 0.65),
      sm = sin(direction * 0.65);
    let layer = [{ x: X, y: Y, c: cos(A), s: sin(A), risk: 0, loss: 0 }];
    let leader = null;
    for (let k = 0; k < 10; k++) {
      if (now() >= deadline) break;
      const children = [],
        row = bins[k],
        weight = 1 - k * 0.055;
      for (const node of layer) {
        for (let z = -1; z <= 1; z++) {
          const cc = z ? node.c * cs - z * node.s * sn : node.c;
          const ss = z ? node.s * cs + z * node.c * sn : node.s;
          const ux = z ? node.c * cm - z * node.s * sm : node.c;
          const uy = z ? node.s * cm + z * node.c * sm : node.s;
          for (let mv = -1; mv <= 1; mv++) {
            const step = (mv === 1 ? F : mv < 0 ? -c.tankReverseSpeed : 0) * h;
            if (mv) slide(node.x, node.y, node.x + ux * step, node.y + uy * step);
            const x = mv ? projected.x : node.x,
              y = mv ? projected.y : node.y;
            const u = (x - node.x) / h,
              v = (y - node.y) / h;
            const danger = sweep(row, node.x, node.y, u, v);
            const risk = danger > 1e5 ? max(node.risk, danger * weight) : node.risk + danger * weight;
            if (risk >= bestRisk) continue;
            const loss =
              node.loss + (!mv ? 0.38 : 0) + (!k && mv !== move ? 1.6 : 0) + (!k && z !== turn ? 0.6 : 0);
            let value = risk + loss;
            for (const p of bins[k + 1]) {
              const t = p.off + dt * 0.21;
              const d2 = gap(p.x - x - u * t, p.y - y - v * t, p.u - u, p.v - v, p.d);
              if (d2 < 900) value += 0.27 * (30 - sqrt(d2)) ** 2;
            }
            children.push({
              x,
              y,
              c: cc,
              s: ss,
              risk,
              loss,
              value,
              move: k ? node.move : mv,
              turn: k ? node.turn : z
            });
          }
        }
      }
      if (!children.length) break;
      children.sort((a, b) => a.value - b.value);
      layer = [];
      for (const n of children) {
        let duplicate = false;
        for (const b of layer)
          if (abs(n.x - b.x) + abs(n.y - b.y) < 7 && n.c * b.c + n.s * b.s > 0.92) {
            duplicate = true;
            break;
          }
        if (!duplicate) layer.push(n);
        if (layer.length === (busy ? 3 : 7)) break;
      }
      if (k === 9) leader = layer[0];
    }
    if (leader && leader.risk + 40 < bestRisk * 0.84) {
      move = leader.move;
      turn = leader.turn;
      shoot = !!shot && !shot.back.length && abs(shot.cmd - turn) < 0.01;
    }
  }
  if (
    incoming &&
    nearest < 0.54 &&
    !fresh &&
    now() < deadline &&
    (!shoot || (shot && !shot.back.length && nearest < shot.hit + 0.06))
  )
    verifyDodge();
  function verifyDodge() {
    const dtp = dt * 0.5,
      look = Math.min(36, Math.ceil((nearest + 0.16) / dtp));
    const samples = [];
    for (let i = 0; i < look; i++) {
      const lo = i * dtp,
        hi = lo + dtp,
        line = [];
      for (let j = (lo / h) | 0; j < steps && j * h < hi; j++)
        for (const e of bins[j]) {
          const start = j * h + e.off,
            t = max(lo, start),
            dur = min(hi, start + e.d) - t;
          if (dur <= 0.0000001) continue;
          const x = e.x + e.u * (t - start),
            y = e.y + e.v * (t - start);
          if ((x - X) ** 2 + (y - Y) ** 2 > (F * hi + 44) ** 2) continue;
          line.push(x, y, e.u, e.v, dur);
        }
      samples.push(line);
    }
    function pathValue(vm, vt, cm, ct, split) {
      let x = X,
        y = Y,
        ang = A,
        least = 1156;
      for (let j = 0; j < look; j++) {
        const mv = j < 2 ? vm : j < split ? cm : vm,
          tr = j < 2 ? vt : ct;
        ang += da * 0.5 * tr;
        if (mv) {
          const d = dtp * (mv > 0 ? F : -c.tankReverseSpeed);
          slide(x, y, x + d * cos(ang), y + d * sin(ang));
          x = projected.x;
          y = projected.y;
        }
        const row = samples[j];
        for (let k = 0; k < row.length; k += 5) {
          const h2 = gap(row[k] - x, row[k + 1] - y, row[k + 2], row[k + 3], row[k + 4]);
          if (h2 < hitRadius * hitRadius + 0.01) return j - look - 6;
          if (h2 < least) least = h2;
        }
      }
      return sqrt(least) - hitRadius;
    }
    let utility = -999,
      vm = move,
      vt = turn;
    const guard = 3;
    for (let sign of move ? [move, -move, 0] : [0, 1, -1]) {
      if (utility >= guard || now() >= deadline) break;
      for (let tr of turn === 1 ? [1, -1] : turn === -1 ? [-1, 1] : [turn, -1, 1]) {
        if (now() >= deadline) break;
        if (shoot && tr !== turn) continue;
        if (utility >= guard) break;
        if (!sign && !move && tr === turn && utility > -999) continue;
        for (let dir of [-1, 1, 0]) {
          for (let v of sign ? [sign, -sign] : [0, 1, -1]) {
            const reward = pathValue(sign, tr, v, dir, look) - 0.05 * abs(tr - turn) - 0.085 * abs(sign - move);
            if (reward > utility) {
              utility = reward;
              vm = sign;
              vt = tr;
            }
            if (utility >= guard) break;
          }
          if (utility >= guard) break;
        }
      }
    }
    if (utility > 0) {
      move = vm;
      turn = vt;
    }
  }

  if (incoming && now() < deadline) {
    const out = search(move, turn, shoot);
    return finish(out.m, out.t, out.f);
  }
  // 每层覆盖一次决策，层内按引擎子步计算。保留最好的完整层作为超时回退。
  function search(wish, rotation, fire) {
    const nominal = { m: wish, t: rotation, f: fire };
    const riskShot = fire && shot.back.length;
    const dtp = dt * 0.5,
      stride = 2,
      maxLevel = ((busy ? 5 : cfg.depth || 7) * 4) / stride,
      HZ = stride * maxLevel;
    const pending = engage && radius < cfg.back + 24 && focus.delay < 0.048;
    const predicted = pending && cfg.avoid > 0 && (!fire || shot.hit > 0.09);
    let count = 0,
      last = 0;
    const rows = [];
    function collect(s, off, kind) {
      const end = min(HZ * dtp, off + s.d);
      if (off >= end) return;
      for (let j = max(0, Math.floor(off / dtp)); j < HZ && j * dtp < end; j++) {
        const lo = max(j * dtp, off),
          hi = min(end, (j + 1) * dtp);
        if (hi - lo < 1e-8) continue;
        const x = s.x + s.u * (lo - off),
          y = s.y + s.v * (lo - off);
        if ((x - X) ** 2 + (y - Y) ** 2 > (F * hi + 34) ** 2) continue;
        (rows[j] || (rows[j] = [])).push(x, y, s.u, s.v, hi - lo, kind);
        last = max(last, j);
        count++;
      }
    }
    for (let i = 0; i < steps && i * h < HZ * dtp; i++) for (const b of bins[i]) collect(b, i * h + b.off, 0);
    if (riskShot) for (const b of shot.back) collect(b, b.k * h + b.off, 1);
    if (predicted) {
      const a0 = focus.z.angle,
        err = wrap(bearing + PI - a0),
        theta = a0 + clamp(err, -da * 0.5, da * 0.5);
      const cc = cos(theta),
        ss = sin(theta),
        off = max(0, focus.reload - dtp);
      const x = focus.z.x + cc * L,
        y = focus.z.y + ss * L;
      const d = ray(x, y, cc * V, ss * V, HZ * dtp, P);
      collect({ x, y, u: cc * V, v: ss * V, d }, off, 2);
    }
    if (!count) return nominal;
    const depth = min(maxLevel, 1 + Math.floor(last / stride));
    const baseNode = { x: X, y: Y, a: A, cost: 0, ...nominal };
    let layer = [baseNode],
      pick = nominal;
    const width = busy ? 3 : cfg.beam;
    const hr = c.hitRadius ?? R - 1.5;
    // 先把每个根动作推演到末端，避免束搜索过早删掉需要提前转弯的分支。
    let bound = Infinity,
      complete = null;
    for (const tr of [rotation, -1, 1, 0]) {
      if (now() >= deadline) break;
      const firing = fire && tr === rotation;
      for (const mv of [wish, wish ? -wish : 1, wish ? 0 : -1]) {
        const delta = dtp * mv * (mv > 0 ? F : c.tankReverseSpeed);
        const basic =
          (fire && !firing ? (shot.hit < 0.16 ? 850 : 85) : 0) +
          (mv !== wish ? cfg.inertia || 5 : 0) +
          abs(tr - rotation) * 4;
        if (basic > bound) continue;
        for (const after of tr === 0 || tr === 1 || tr === -1
          ? [tr, ...(tr === 0 ? [1, -1] : [-tr, 0])]
          : [tr, 1, -1, 0]) {
          let x = X,
            y = Y,
            a = A,
            room = 1024,
            fore = 1024;
          for (let j = 0; j <= last; j++) {
            a += O * dtp * (j < 2 ? tr : after);
            if (mv) {
              slide(x, y, x + delta * cos(a), y + delta * sin(a));
              x = projected.x;
              y = projected.y;
            }
            const line = rows[j];
            if (!line) continue;
            for (let l = 0; l < line.length; l += 6) {
              const kind = line[l + 5];
              if (kind === 1 && !firing) continue;
              const d = gap(line[l] - x, line[l + 1] - y, line[l + 2], line[l + 3], line[l + 4]);
              if (kind === 2) fore = min(fore, d);
              else room = min(room, d);
            }
            if (room <= hr * hr + 0.01) break;
          }
          if (room <= hr * hr + 0.01) continue;
          const cost =
            basic +
            max(0, hr + cfg.guard - sqrt(room)) ** 2 * 14 +
            max(0, 18 - sqrt(fore)) * cfg.avoid * 3 +
            abs(after - rotation) * 1.8;
          if (cost < bound) {
            bound = cost;
            complete = { m: mv, t: tr, f: firing };
          }
          if (cost < 0.001) return complete;
        }
      }
    }
    if (complete && (bound < 16 || now() >= deadline)) return complete;
    if (!busy && now() < deadline) {
      // 先验证分段控制可行性。短改向后可倒车、停下或反向转弯，
      // 在狭窄通道中能通过只靠恒速圆弧无法到达的位置。
      let bestAlive = -1,
        bestBackup = pick;
      outer: for (const split of [4, 8, 2, 12]) {
        if (split > last) continue;
        for (const first of [wish, wish ? -wish : 1, wish ? 0 : -1]) {
          if (now() >= deadline) break outer;
          for (const tr of [rotation, -1, 1]) {
            const firing = fire && tr === rotation;
            for (const second of first ? [-first, first, 0] : [1, -1]) {
              for (const tr2 of [-1, 1, 0]) {
                if (first === second && tr === tr2) continue;
                let x = X,
                  y = Y,
                  a = A,
                  least = 1024,
                  j = 0;
                for (; j <= last; j++) {
                  const mv = j < split ? first : second;
                  a += O * dtp * (j < split ? tr : tr2);
                  if (mv) {
                    const d = dtp * mv * (mv > 0 ? F : c.tankReverseSpeed);
                    slide(x, y, x + d * cos(a), y + d * sin(a));
                    x = projected.x;
                    y = projected.y;
                  }
                  const line = rows[j];
                  if (!line) continue;
                  for (let l = 0; l < line.length; l += 6) {
                    const kind = line[l + 5];
                    if (kind === 2 || (kind === 1 && !firing)) continue;
                    least = min(least, gap(line[l] - x, line[l + 1] - y, line[l + 2], line[l + 3], line[l + 4]));
                  }
                  if (least <= hr * hr + 0.001) break;
                }
                if (j > bestAlive) {
                  bestAlive = j;
                  bestBackup = { m: first, t: tr, f: firing };
                }
                if (j > last) {
                  const value =
                    (first !== wish ? 4 : 0) +
                    abs(rotation - tr) * 3 +
                    max(0, hr + cfg.guard - sqrt(least)) * 4 +
                    (fire && !firing ? 72 : 0);
                  if (value < bound) {
                    bound = value;
                    complete = { m: first, t: tr, f: firing };
                  }
                  if (value < 4) break outer;
                }
                if (j < split) break;
              }
            }
          }
        }
      }
      if (complete) return complete;
      if (bestAlive >= 0) pick = bestBackup;
    }
    for (let k = 0; k < depth; k++) {
      let next = [],
        bestLoss = Infinity,
        backup = null;
      if (now() >= deadline) break;
      for (const n of layer) {
        const dir = !k
          ? rotation
          : engage
            ? clamp(wrap(atan2(focus.z.y - n.y, focus.z.x - n.x) - n.a) / (stride * dtp * O), -1, 1)
            : rotation;
        let exits = 0,
          begin = next.length;
        for (let ti = 0; ti < 3; ti++) {
          const tr = ti === 0 ? dir : ti === 1 ? 1 : -1;
          if (ti && abs(dir - tr) < 0.01) continue;
          for (let vi = 0; vi < 3; vi++) {
            const mv = vi === 0 ? wish : vi === 1 ? (wish ? -wish : 1) : wish ? 0 : -1;
            const firing = k ? n.f : fire && ti === 0;
            let x = n.x,
              y = n.y,
              a = n.a,
              minD = 1024,
              fore = 1024,
              dead = 0;
            const delta = dtp * mv * (mv > 0 ? F : c.tankReverseSpeed);
            for (let j = k * stride; j < (k + 1) * stride; j++) {
              a += dtp * tr * O;
              if (mv) {
                slide(x, y, x + delta * cos(a), y + delta * sin(a));
                x = projected.x;
                y = projected.y;
              }
              const line = rows[j];
              if (!line) continue;
              for (let l = 0; l < line.length; l += 6) {
                const kind = line[l + 5];
                if (kind === 1 && !firing) continue;
                const d = gap(line[l] - x, line[l + 1] - y, line[l + 2], line[l + 3], line[l + 4]);
                if (kind === 2) fore = min(fore, d);
                else minD = min(minD, d);
              }
              if (minD <= hr * hr + 0.001) {
                dead = HZ - j;
                break;
              }
            }
            const opening = k ? 0 : fire && !firing ? (shot.hit < 0.16 ? 850 : 155) : 0;
            let cost = n.cost + opening + ((mv !== wish ? 5 : 0) + abs(dir - tr) * 4) / (k + 1);
            if (engage) {
              const err = abs(wrap(atan2(focus.z.y - y, focus.z.x - x) - a));
              cost += min(err, 1.2) * 12;
            }
            if (dead) {
              const loss = 1e6 * dead + cost;
              if (loss < bestLoss) {
                bestLoss = loss;
                backup = k ? n : { m: mv, t: tr, f: firing };
              }
              continue;
            }
            const room = sqrt(minD) - hr;
            cost += max(0, cfg.guard - room) ** 2 * 15 + max(0, 4 - room) * 0.65;
            if (fore < 400) cost += cfg.avoid * min(42, (20 - sqrt(fore)) * 4);
            if (room > 0.35) exits++;
            next.push({ x, y, a, cost, m: k ? n.m : mv, t: k ? n.t : tr, f: firing });
          }
        }
        for (let l = begin; l < next.length; l++) next[l].cost -= Math.log(1 + exits) * cfg.guard;
      }
      if (!next.length) {
        if (complete) return complete;
        if (backup) pick = backup;
        break;
      }
      next.sort((a, b) => a.cost - b.cost);
      pick = next[0];
      layer = [];
      for (const q of next) {
        if (!layer.some((z) => abs(z.x - q.x) + abs(z.y - q.y) < 3 && abs(z.a - q.a) < 0.11)) layer.push(q);
        if (layer.length >= width) break;
      }
    }
    return pick;
  }
  // 对手的推进、后退及左右转向构成列，己方的进退与减速构成行。
  // 先按本局先验取期望，再用虚拟对局分散最坏情形的风险。
  function contestMove(preferred) {
    const z = focus.z,
      history = track["#" + z.id],
      oppAngle = wrap(bearing + PI - z.angle);
    const speed = (z.vx || 0) * focus.fx + (z.vy || 0) * focus.fy;
    const tot = history.forward + history.reverse + history.idle;
    const pos = (0.54 * history.forward) / tot + 0.46 * +(speed > 45);
    const neg = (0.54 * history.reverse) / tot + 0.46 * +(speed < -38);
    const prior = [0.72 * pos, 0.72 * neg, 0.72 * (1 - pos - neg), 0.14, 0.14];
    const moves = [1, -1, 0],
      columns = [];
    const h0 = 0.085;
    for (let j = 0; j < 5; j++) {
      const v = j === 0 ? F : j === 1 ? -c.tankReverseSpeed : j === 2 ? 0 : speed < 0 ? -c.tankReverseSpeed : F;
      const ang = j === 3 ? 1 : j === 4 ? -1 : clamp(oppAngle / (h0 * O), -1, 1);
      let x = z.x,
        y = z.y,
        a = z.angle;
      const col = [];
      for (let k = 0; k < 3; k++) {
        const t = k && j < 3 ? clamp(wrap(bearing + PI - a), -O * h0, O * h0) : ang * O * h0;
        const b = a + t * 0.58;
        slide(x, y, x + cos(b) * h0 * v, y + sin(b) * h0 * v);
        x = projected.x;
        y = projected.y;
        a += t;
        col.push({ x, y, a });
      }
      columns.push(col);
    }
    const payoff = [],
      sum = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      let x = X,
        y = Y,
        a = A;
      const v = moves[i] > 0 ? F : moves[i] < 0 ? -c.tankReverseSpeed : 0;
      const row = Array(5).fill(moves[i] === preferred ? cfg.bias : 0);
      for (let k = 0; k < 3; k++) {
        const time = (k + 1) * h0;
        const t = clamp(wrap(aim - a), -O * h0, O * h0),
          b = a + t * 0.58;
        slide(x, y, x + cos(b) * h0 * v, y + sin(b) * h0 * v);
        x = projected.x;
        y = projected.y;
        a += t;
        for (let j = 0; j < 5; j++) {
          const q = columns[j][k],
            dx = q.x - x,
            dy = q.y - y,
            d = len(dx, dy),
            face = atan2(dy, dx);
          const ours = max(0, (shot ? c.fireCooldown : m.cooldown) - time, (abs(wrap(face - a)) - 0.11) / O);
          const theirs = max(0, focus.reload - time, (abs(wrap(face + PI - q.a)) - 0.11) / O);
          const edge = clamp((theirs - ours) * 7, -1, 1);
          const zone = clamp((119 - d) / 47, 0, 1.45);
          const margin = shot ? 0.34 * clamp((126 - radius) / 55, 0, 1) : 0;
          const risk = theirs < 0.04 && d < 93 && !focus.empty ? (93 - d) / 42 : 0;
          const value = zone * (edge + margin + 0.08) - cfg.defense * risk + 0.003 * (radius - d);
          row[j] += value * (1 - 0.23 * k);
        }
      }
      payoff.push(row);
      for (let j = 0; j < 5; j++) sum[i] += row[j] * prior[j] * cfg.policy;
    }
    const cost = [0, 0, 0, 0, 0],
      freq = [0, 0, 0];
    for (let t = 0; t < 12; t++) {
      let i = sum[0] > sum[1] ? 0 : 1;
      if (sum[2] > sum[i]) i = 2;
      let j = 0;
      for (let l = 1; l < 5; l++) if (cost[l] < cost[j]) j = l;
      freq[i]++;
      for (let l = 0; l < 5; l++) cost[l] += payoff[i][l];
      for (let l = 0; l < 3; l++) sum[l] += payoff[l][j];
    }
    let i = freq[0] > freq[1] ? 0 : 1;
    if (freq[2] > freq[i]) i = 2;
    // 只有价值相近的动作才允许混合，不把危险状态的求生交给随机数。
    if (freq[i] < 12 && !incoming && !shot && Math.random() < 0.45) {
      let den = 0;
      for (let l = 0; l < 3; l++) if (sum[l] >= sum[i] - 0.1 * (12 + cfg.policy)) den += freq[l];
      let draw = Math.random() * den;
      for (let l = 0; l < 3; l++)
        if (sum[l] >= sum[i] - 0.1 * (12 + cfg.policy) && (draw -= freq[l]) < 0) return moves[l];
    }
    return moves[i];
  }
  // 比较不同走法在相遇平面上的横向分布。离墙近时沿墙滑行，避免外推到墙后。
  function envelope() {
    const f = focus,
      z = f.z,
      hist = track["#" + z.id];
    const cs = f.x / radius,
      sn = f.y / radius;
    const drive = (z.vx || 0) * f.fx + (z.vy || 0) * f.fy;
    const samples = [],
      total = hist.forward + hist.reverse + hist.idle;
    const dir = drive > 50 ? 1 : drive < -38 ? -1 : 0;
    for (const m0 of [1, -1, 0]) {
      const freq = (m0 > 0 ? hist.forward : m0 < 0 ? hist.reverse : hist.idle) / total;
      const weight = 0.23 * freq + 0.15 / 3 + 0.62 * +(dir === m0);
      const d = m0 * (m0 < 0 ? c.tankReverseSpeed : F) * 0.05;
      for (const bend of m0 ? [0, -1, 1] : [0]) {
        let x = z.x,
          y = z.y,
          a = z.angle;
        let rem = radius - L,
          off = 0,
          eta = 0;
        for (let j = 1; j <= 12; j++) {
          const t = bend === 0 ? hist.w * 0.05 * max(0, 1 - 0.2 * j) : O * 0.05 * bend;
          slide(x, y, x + d * cos(a + 0.6 * t), y + d * sin(a + 0.6 * t));
          x = projected.x;
          y = projected.y;
          a += t;
          const ex = x - X,
            ey = y - Y,
            s = cs * ex + sn * ey - L - V * 0.05 * j,
            w = cs * ey - sn * ex;
          if (s <= 0) {
            const coeff = rem / (rem - s);
            off += (w - off) * coeff;
            eta = (j - 1 + coeff) * 0.05;
            break;
          }
          rem = s;
          off = w;
          eta = j * 0.05;
        }
        samples.push({ off, scale: (L + eta * V) / radius, weight: weight * (m0 ? (bend ? 0.31 : 0.38) : 1) });
      }
    }
    let winner = 0,
      top = -Infinity,
      coverage = 0;
    for (let a = -24; a <= 24; a += 3) {
      let val = 0,
        hit = 0,
        worst = 0;
      for (const p of samples) {
        const d = abs(a * p.scale - p.off);
        hit += p.weight * clamp((18 - d) * 0.25, 0, 1);
        val += p.weight * clamp((23 - d) / 18, 0, 1);
        worst = max(worst, min(26, d));
      }
      const score = hit + 0.65 * val - (cfg.robust * worst) / 25 - abs(a) * 0.003;
      if (score > top) {
        winner = a;
        top = score;
        coverage = hit;
      }
    }
    return { shift: winner, coverage };
  }
  return finish(move, turn, shoot);
}
