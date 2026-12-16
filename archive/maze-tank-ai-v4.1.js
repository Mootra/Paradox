// @name GPT 6 Astra V4.1
// @description 近身控距、反弹预判、交叉弹道闪避与混战守点
function update(world, me, memory) {
  // 兼容仍把己方坦克放在第一个参数里的两参数接口。
  if (memory === undefined && world.me) {
    memory = me;
    me = world.me;
  }
  // 先保留基本动作，再在剩余时间内扩展路线。
  const now = typeof Date === "function" && typeof Date.now === "function" ? Date.now : () => 0,
    busy = world.bullets.length > 16 || world.enemies.length > 4,
    deadline = now() + (busy ? 2 : 3);
  const m = me,
    c = world.constants,
    a = world.arena,
    M = memory;
  if (!m.alive || !world.enemies.length) return { move: 0, turn: 0, shoot: false };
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

  let sx = 0,
    sy = 0;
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
    sx = clamp(nx, B, a.width - B);
    sy = clamp(ny, B, a.height - B);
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
    const path = [];
    let t = 0;
    for (let j = 0; j < limit && t < end; j++) {
      const d = ray(x, y, u, v, end - t, P, arc);
      path.push({ x, y, u, v, t, d });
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
  let urgent = false,
    nearest = Infinity,
    dodge = A,
    count = 0;
  for (const b of world.bullets) {
    const own = b.ownerId === m.id;
    if (own) count++;
    if (!own && team && !ff && ((m.team && b.team === m.team) || allies.some((z) => z.id === b.ownerId))) continue;
    const life = min(1.2, b.remainingTime ?? b.ttl ?? c.bulletTtl, c.bulletTtl - (b.age || 0));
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
    track["#" + z.id] = { a: z.angle, u, v, w: omega, zig };
    const q = clamp((r - L) / V, 0, 0.62) * omega * 0.41;
    const k =
      (zig > 0 && r > 92 ? 0.66 : 1) *
      (1 - q * q * 0.15) *
      (r < 145 && abs(x * sin(z.angle) - y * cos(z.angle)) < r * 0.45 ? 0.45 : 1);
    const lateral = abs(x * sin(z.angle) - y * cos(z.angle)) / max(1, r);
    // 近身时反向和刹车很快，瞄准重心，远处再按转向修正提前量。
    const weight = r < 138 ? (duelOnly ? (lateral < 0.48 ? 0.06 : 0.19) : lateral < 0.48 ? 0.16 : 0.45) : k;
    const vx = weight * (u * cos(q) - v * sin(q)),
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
  for (const f of foes) sight(f, f.x, f.y, f.u, f.v, 0);
  if (best > 0.32 && now() < deadline) {
    for (let i = 0; i < min(M.tick == null ? 1 : 3, foes.length); i++) {
      const f = foes[i];
      if (now() >= deadline) break;
      if (f.r > 510) continue;
      for (const w of walls) {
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
  if (best === Infinity && !urgent && !focus.open && focus.r < 234 && focus.hops < 7 && count < 2 && m.cooldown < 0.1) {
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

  if (focus.open && focus.r < 171 && (bank || best === Infinity)) {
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
    for (const b of world.bullets)
      if (b.ownerId === f.z.id) {
        n++;
        wait = max(wait, c.fireCooldown - (b.age || 0));
        life = min(life, b.remainingTime ?? b.ttl ?? c.bulletTtl, c.bulletTtl - (b.age || 0));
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
    M.anchor = { x: X, y: Y, t: world.tick };
  }
  const stalled = dt * (world.tick - M.anchor.t) > 1.72 && ready && !incoming;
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
  const rush = !retreat && clear && free > 0 && !crowd && (focus.empty || lead > 0.12 || (ready && aimTime < 0.29));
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
        for (const f of foes) {
          const t = impact(s, f, R - (j ? 3 : f.r < 85 ? 1.5 : f.r < 130 ? 2.3 : 6), dt * 0.25);
          if (t < hit) {
            hit = t;
            bounce = j;
            r = f.r;
            mark = f;
          }
        }
      }
      for (const f of friends) {
        const guard = R + 5 + min(13, s.t * 4);
        if (impact(s, f, guard, 0) < Infinity || gap(s.x - f.z.x, s.y - f.z.y, s.u, s.v, s.d) < guard * guard) return null;
      }
    }
    // 留出近战用弹。面对近处已经转正的对手，提前放宽出手条件。
    if (hit === Infinity) return null;
    const slow = len(mark.z.vx || 0, mark.z.vy || 0) < 18;
    const pressure =
      free >= 5 && r < 260 && hit < 1.05 && slow && (bounce > 0 || mark.delay > 0.28 || (r > 150 && mark.delay > 0.13));
    const center = abs(u * mark.y - v * mark.x);
    const dHead = abs(mark.x * mark.fy - mark.y * mark.fx) / max(1, r);
    const faceOff = bounce === 0 && mark.open && dHead < 0.4 && r < 140;
    if (!pressure && bounce) {
      if (free < 4 || hit > 0.65 || r > 214 || (free === 4 && hit > 0.41)) return null;
    } else if (!pressure) {
      const maxR = faceOff ? (mark.delay < 0.18 ? 103 : 86) : 87;
      const reserve = faceOff ? (free === 1 ? 21 : free === 2 ? 2 : 0) : free === 1 ? 14 : free === 2 ? 6 : 0;
      if (r > maxR - reserve && hit > 0.164 && !(free >= 4 && r < 141 && (mark.delay > 0.32 || hit < 0.215))) return null;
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
    return { cmd, hit, back, reward: (sure ? 1320 : faceOff ? 550 : hit < 0.5 ? 330 : 135) / (1 + hit) - bounce * 22 };
  }
  let shot = null;
  if (ready) {
    shot = check(clamp(ac * 2, -1, 1));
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
  const px = [],
    py = [];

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
      const x1 = speedK ? sx : x,
        y1 = speedK ? sy : y;
      const u = (x1 - x) / h,
        v = (y1 - y) / h,
        weight = 1 - k * 0.055;
      const danger = sweep(bins[k], x, y, u, v);
      if (k < 6 && forecast.length)
        for (const z of forecast) {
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

      if (k === 0 || k === 2 || k === 5 || k === 9) {
        if (moving && !rush) score += weight * (gd - len(gx - x, gy - y)) * (retreat ? 0.36 : combat ? 0.2 : 0.56);
        if (combat) {
          const dx = X + ax - x,
            dy = Y + ay - y,
            err = abs(wrap(atan2(dy, dx) - angle));
          fastest = min(fastest, k * h + err / O);
          score -= weight * min(err, 1.8) * (urgent ? 12 : 23);
          const d = len(x - focus.z.x, y - focus.z.y);
          score -= weight * (rush ? 1.14 : retreat ? 0.88 : kite ? 0.47 : 0.23) * abs(d - (retreat ? 206 : goalRange));
          if (rush && d < 31) score -= 90;
          if (k <= 5 && !bank && focus.open && focus.r < 215) {
            // 比较双方在同一未来位置转正、结束冷却所需的时间。
            const future = (k + 1) * h;
            const toX = focus.z.x + focus.u * min(future, 0.24, focus.time) - x;
            const toY = focus.z.y + focus.v * min(future, 0.24, focus.time) - y;
            const r = len(toX, toY),
              dir = atan2(toY, toX);
            const mine = max(0, m.cooldown - future, (abs(wrap(dir - angle)) - 0.14) / O);
            const theirs = max(0, focus.reload - future, (abs(wrap(dir + PI - focus.z.angle)) - 0.14) / O - future);
            const zone = clamp((156 - r) / 67, 0, 1);
            if (theirs < 0.1 && (mine > theirs + 0.046 || !free)) score -= zone * weight * (69 + min(0.27, mine) * 165);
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
      for (const p of shot.back) {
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
  if (incoming && bestRisk > 95 && now() < deadline) {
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
  if (incoming && bestRisk > 145 && now() < deadline) {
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
            const x = mv ? sx : node.x,
              y = mv ? sy : node.y;
            const u = (x - node.x) / h,
              v = (y - node.y) / h;
            const danger = sweep(row, node.x, node.y, u, v);
            const risk = danger > 1e5 ? max(node.risk, danger * weight) : node.risk + danger * weight;
            if (risk >= bestRisk) continue;
            const loss = node.loss + (!mv ? 0.38 : 0) + (!k && mv !== move ? 1.6 : 0) + (!k && z !== turn ? 0.6 : 0);
            let value = risk + loss;
            for (const p of bins[k + 1]) {
              const t = p.off + dt * 0.21;
              const d2 = gap(p.x - x - u * t, p.y - y - v * t, p.u - u, p.v - v, p.d);
              if (d2 < 900) value += 0.27 * (30 - sqrt(d2)) ** 2;
            }
            children.push({ x, y, c: cc, s: ss, risk, loss, value, move: k ? node.move : mv, turn: k ? node.turn : z });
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
  return finish(move, turn, shoot);
}
