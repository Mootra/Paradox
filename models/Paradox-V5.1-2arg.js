// @name Paradox
// @description V5.1 · 复用计算数组，按对局类型切换运动预测，近身动作评分、回弹避险与反击
function update(state, memory) {
  const world = state, me = arguments.length > 2 ? memory : state.me;
  if (arguments.length > 2) memory = arguments[2];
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
  // 混战即使打到只剩两人，也沿用开局的多人预测，不在关键帧切换模型。
  if (fresh || team || !duelOnly) M.many = team || !duelOnly;
  const multiGame = !!M.many;
  // 接手已有弹幕时，把常规规划与模型初次解码错开一帧。
  const completingStart = !fresh && M.shortStart;
  M.shortStart = false;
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
  const scratch = grid.scratch || (grid.scratch = { px: [], py: [], trace: [], hidden: [[], []] });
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
    const life = min(midGameStart ? 0.7 : 1.2, b.remainingTime ?? b.ttl ?? c.bulletTtl, c.bulletTtl - (b.age || 0));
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
  if (midGameStart && bins.some((b) => b.length)) return initialDodge();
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
    M.shortStart = true;
    return { move, turn, shoot: false };
  }
  // 用最近的角速度修正弧线运动，刚刚倒车的目标降低提前量。
  const oldTrack = fresh ? {} : M.track || {},
    track = (M.track = {});
  // 以当前视线为横轴。输入只取本帧可见信息和已有历史，不读取对方的动作。
  function observe(m, z, hist, myTurn, bullets) {
    const dx = z.x - m.x,
      dy = z.y - m.y,
      r = Math.sqrt(dx * dx + dy * dy) || 1;
    const a = dx / r,
      b = dy / r,
      cx = Math.cos(z.angle),
      cy = Math.sin(z.angle);
    const mx = Math.cos(m.angle),
      my = Math.sin(m.angle);
    const ax = mx * a + my * b,
      ay = my * a - mx * b,
      ex = -cx * a - cy * b,
      ey = cx * b - cy * a;
    const u = z.vx || 0,
      v = z.vy || 0,
      l = m.vx || 0,
      k = m.vy || 0;
    const pu = hist ? hist.u : u,
      pv = hist ? hist.v : v;
    let turn = hist ? clamp(wrap(z.angle - hist.a) / da, -1, 1) : 0;
    let cd = 0,
      n = 0;
    const reach = (xx, yy) => ray(z.x, z.y, xx, yy, 93, B) / 93;
    const g = 0.707106781;
    let oz = 1,
      om = 1,
      dz = 1,
      dm = 1,
      sz = 0,
      sm = 0,
      az = 0,
      am = 0,
      bz = 5,
      bm = 5;
    for (let h = 0; h < bullets.length; h++) {
      const q = bullets[h];
      if (q.ownerId === z.id) {
        n++;
        cd = Math.max(cd, 0.24 - (q.age || 0));
      }
      for (let j = 0; j < 2; j++) {
        const t = j ? m : z;
        if (q.ownerId === t.id && !q.bounces) continue;
        const x = q.x - t.x,
          y = q.y - t.y;
        const vx = q.vx - (j ? l : u),
          vy = q.vy - (j ? k : v);
        const ct = clamp(-(x * vx + y * vy) / (vx * vx + vy * vy + 0.01), 0, 0.6);
        const px = x + ct * vx,
          py = y + ct * vy;
        const d = Math.sqrt(px * px + py * py);
        const f = d / 60 + ct;
        if (f > 1.4) continue;
        const side = (px * -vy + py * vx) / ((Math.sqrt(vx * vx + vy * vy) || 1) * 50);
        if (!j && f < bz) {
          bz = f;
          oz = ct / 0.6;
          dz = d / 60;
          sz = side;
          az = (q.vx * a + q.vy * b) / 295;
        }
        if (j && f < bm) {
          bm = f;
          om = ct / 0.6;
          dm = d / 60;
          sm = side;
          am = (q.vx * a + q.vy * b) / 295;
        }
      }
    }
    const t1 = ray(m.x, m.y, dx, dy, 1, P),
      t2 = ray(m.x, m.y, dx, dy, 1, B - 0.05);
    return [
      (r - 105) / 110,
      ax,
      ay,
      ex,
      ey,
      clamp((ay * r) / 19, -2, 2),
      clamp((ey * r) / 19, -2, 2),
      clamp((r - 90) / 24, -2, 2),
      (a * u + b * v) / 155,
      (a * v - b * u) / 155,
      (a * l + b * k) / 155,
      (a * k - b * l) / 155,
      turn,
      myTurn || 0,
      (cx * u + cy * v) / 155,
      (mx * l + my * k) / 155,
      (a * pu + b * pv) / 155,
      (a * pv - b * pu) / 155,
      hist ? hist.w / 3.4 : 0,
      hist ? hist.zig : 0,
      Math.min(1, (z.cooldown ?? cd) / 0.24),
      Math.min(1, m.cooldown / 0.24),
      (z.activeBullets ?? n) / 5,
      (m.activeBullets || 0) / 5,
      +((z.cooldown ?? cd) <= 0.01667),
      +(m.cooldown <= 0.01667),
      +(t1 > 0.999),
      +(t2 > 0.999),
      t1,
      t2,
      Math.abs(ey),
      Math.abs(ay),
      reach(a, b),
      reach(g * (a - b), g * (a + b)),
      reach(-b, a),
      reach(-g * (a + b), g * (a - b)),
      reach(-a, -b),
      reach(g * (b - a), -g * (a + b)),
      reach(b, -a),
      reach(g * (a + b), g * (b - a)),
      oz,
      dz,
      sz,
      az,
      om,
      dm,
      sm,
      am
    ];
  }

  // 单挑模式对同一局面做左右镜像预测，再合并位移。

  // 两个网络都采用 int8 权重，每行独立缩放。第一次用到该模型时才解码。
  function unpack(s) {
    const out = new Array(Math.floor((s.length * 3) / 4));
    let acc = 0,
      bits = 0,
      count = 0;
    for (let j = 0; j < s.length; j++) {
      const c = s.charCodeAt(j);
      const d = c >= 97 ? c - 71 : c >= 65 ? c - 65 : c >= 48 ? c + 4 : c === 43 ? 62 : 63;
      acc = (acc << 6) | d;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[count++] = ((acc >>> bits) & 255) - 128;
      }
    }
    return out;
  }
  function infer(v, layers, probability) {
    for (let k = 0; k < layers.length; k++) {
      const row = layers[k],
        weight = row[0],
        scale = row[1],
        bias = row[2],
        out = k + 1 < layers.length ? scratch.hidden[k] : new Array(bias.length);
      if (out.length !== bias.length) out.length = bias.length;
      for (let j = 0, l = 0; j < bias.length; j++) {
        let z = 0;
        for (let i = 0; i < v.length; i++) z += v[i] * weight[l++];
        z = z * scale[j] + bias[j];
        out[j] = k + 1 < layers.length ? Math.max(0, z) : probability && j >= 12 ? 1 / (1 + Math.exp(-z)) : z;
      }
      v = out;
    }
    return v;
  }
  function predictMotion(v) {
    if (!M.motionWeights) {
      M.motionWeights = [
        [unpack(
          "Y62RUHt7gIBfcX2DhINzf3uEhIGQlJb/blh+gDBirVaEfniQmoJ6hFxsgIh6h399hHOCiHh/gop/f3t/f4F6gYKCf4KGiAGAhoOChHt9f4+CgIB8gH"+
          "1/f4OBgICCf4CBUIyBa2SChIvVd518gX5SgIR2gq24iZp7doSvjKl+AWuDg3l+oHuBg4OGf4F4b4CDin6BcH6BkoRzkXqVgIJ4goFzgIf/iYN8in2M"+
          "g4J/hYGDfYKBg4CAgoKGgYGCfIB/l3t5f4uCfH5xkXZ6in6BhWmKhob/fo2KnnR9goh8ZH2DeHSBiXx+g32Af32FhX9/iGh3f3qDhJr/TXR+in6Af4"+
          "iwgYRe42S0lI2AeY12komMiICHeH6CjI2LgX+IgICBZo18sVaDjI1vaoyLgn9icIaCfntKrzqFX5H/qX+ABU+DfohmmFCDeaKEgod+Zn90rHx1LrqB"+
          "inX/n4F1T364g4aXdHODrnZ7iol3gaZ+yZCIcHt+nZJ9i3Fbf4R+jYCBo3tzWQGEcoGTm3dfdoKPh4eGe3qbanZ7kpWGfI96ipSAhYh5hY6CgXCPf4"+
          "CCiICBiZR/NtCAgKVu4kuJXXqeg22aimOv/2lFgViRpY1x/JiQhIV1tm5afZsuepSDkXh1noB8nHJ/fX+Ea3eCf3+GfWRVd3uOAXG6f4V4dpaMfnyQ"+
          "l46IfJF5imJzgH6GlIF+UayCW4qOgZKCZZXer35whY1FjnuJ/45zecIrbJOaehF/gH+geamGebCUjIGUsIKHeIqon6h4gIW1Ug2mbYVbZX2TgGIXAW"+
          "J8X3eNh4+Kx4KPgIJ7iYSEgX+Nf4eFcH51nqJgk52OjHOcq6qfc4GSe3VpcqgaYAF7nWpWco146++Wm3h1d4R+j5J+gYpqZ4R8lYOAeYCAgHuJf4GA"+
          "gICFf3+AgIOAcf9le3SHgXt/fISAgX+AgX9/gX+CgH9/gICAz2CGfGN9a9GEi36AgICGj4F5f4gBm1eOkHx3gYCFcmKBgYB6gn2Bgn6BgH+BhYCANn"+
          "2oiyl7M3V8k5Z7d4d7dH53b1wrVZOcbl7RhH9//2mAf3aUh4d/fomAhH19d4B7bqi7enhnvQGNkn2DfYaIdoChenCKg+x4n1NedYmI2seCfoGMn491"+
          "fnaIgIB4a4B8S4WDoJl+iGeBd5KJf4OAf398f3ZkhGp5hId4g3N+AXmEg4KAf3uCg4GOgX6CgX5/iI12jJqBfHkP/5dzaH58j4V6gYxuxYZ4fIaUf2"+
          "p9kZ+JgoV3dnqQhYGGgYl+kn+GhZ5wRSmBjofdAY6CVnxWdJ2Da1Vlds1wNmyVgVdZqHqNeH94gnGbln6NiIB4i36BtZFpjo+OeX2czXKicXqSiYCd"+
          "e1v/hoF4oZOKkIptSol7bHqBrWGXiWiKgYKEd398RVNtWF6Jjq1tzHOAkXp2e2z/dIWBR7yDj5Jsbn94sWGBf3ymjoWCepengXaan4KK9HKCUMV5dW"+
          "IBHmtZyIZ3gjVAtl42HJGuY2REk5WC85+XjpZEeIuFf3lrfXSIeoeDjJ3Zh4lZhaLvC5GJd4Z1c3hqgWKoiIgd/4Wji4es1G96fIODcU+EecSZfHaA"+
          "iH+FoXuKAV57WWydXIR7qoB2gYJ2k6KWh2l6kJajhpJ2wZKFi4GWrXFzb2pcgIKAg359UMP/payLd5h1dm1cg6B9m3WHhJBeUk91SYVpa3x8RLN9hn"+
          "95gId+gnNnfn6VZXp20WqQq42HhzyHOYfRdoKZdoxzbEOTbom+d6EBlrRst5t+gX56eHGLfn98gH2AgX58snGCdoCAfp2BfI2CgYCAfIB8gXZtZP+J"+
          "Zndif4KDcJ2AgoF+gH2Bg4CDgIB/foCB/4Jod7WEhWmSXn12hn+MiYeQg4Lex6toS4Oqd3dx9mx2gHyMlJh+d4aBgYh+foF7VZppjAeHbT6FkZWAgH"+
          "uOhHCSiZYBqYdokJuCf4N8LoJ+fn1/iId6h3Z9gIN5doB+eYqAjXiAiX1BAYiGjH6rfXrXhIaU83lrnpCKfUJtmY+FioSAinqBf0ZXgIpydoF+eYmZ"+
          "Tv96eKWrqq1y7YhjgZBcp6ERBdBEP1SkhIFR8XuQiIaFg3Z5hHOlfoZ8fIRrxI+kknVthots3Yl+loKDcYqqjHb/2WbTrYxoeYGNnHRxfYp9d4yAet"+
          "GQfIB1a4CDfWh6tXV/lpxgxpd9doCgjXZ/gIZ5UKqDW3GHhX94AaV2eop+a4iNenWGgYd7bn99pmOIbJN+goJ/lXh+eYN6iaBVbJUBWbGXkHSRcGx/"+
          "k3x/gX2Ji4J/foWBgYCGh4GDS5hzjbmJd3dYd7R4gHt4dXWRgnv/emdsW4mZiol/gISLgH5+gnl/jHWGf4GAgH6ANPUBt5pQfZiPg2+ad1GXgnOReI"+
          "pKQUN4Km9CY292KPh8hoB8jXx3hnBXgICjaoJtfnWKAWR7NnFiTHhMR4NpgYx9XZSar3uMg2k0goh733J2gIaSbYZ5dn15gXp6gn+Exyt6aq+Gg4WA"+
          "iGmamHyDlY6KnVqyWzr/im1Xf8OBbqWBfoWDe3eYiZaJfXyDnYKGc3+JkHJ9eISKaoF+fICLgIGGfX9+mYF+foKCgXyAXX1+e3+BgX+ChIcByI2Af4"+
          "CAdoCAhzaBonx6iIxxQIJ3hn90UXwBgmp5jHuIgnx7in6CgHyAfXqCfoeAgYB+fYB9nq6MR4iAhTl6YZZ+f36EdIamgGK4Aat7pY2GlpORy1iMfoB9"+
          "dX1+foSXgIF9fIB+AW2Ej7R9eI+BipGBhoCAfYKDgpV/YRKjk3GxhXmMi495e398goB7enBxgIN+hH6ANqBzgJRddX5bc5GEf5KEc3JafHt26Hlafq"+
          "SFjn56iAF5jX9+eX11bIlpgoaHhIR4aYeKd3l8iJAoAXt8g4B/hIZqfHyJgICGiYeigZWEboWAhIqAhIOIfLO2gH6EgYGDnY+Rqah5c2NpUmudfIRj"+
          "hYODgFwBRFFSo1+rjIKSBqOGf3lylW98loSugIB5c3x62nyQbT18X2OKfHp/bX6IgX1+bz3/lJ5poYCDg3d5aaWFgICIfYN9gIWIgYB+dX5+loKBkG"+
          "5/d4iJm5J/gYGSeWt+gccoU/+wgWpshHWN1ad8f3h/dn16e3JmgIVzgIB1AZdljWWGg56sf4+NgH5/e5OAf3WUkJZYemSlg3l2PoiDlo90m51ta5+R"+
          "gIuAgIN/Z2OMh8R7dn6NQ5WGiH6leXmPhIo57muqZJEbOHGASf+FgYN6WZB9g4mwgHaLjIOGX4eFkIl8eolKb3+AgoBpfpqSg4twk3SBZH6LhLGGim"+
          "17fH18dn15ef/kgHWGcICEnG+KkI99fIl9hYuCgoKCgX2BgoCNv4wBe4x7hXp7lqqCf4GFiYCBgW6DgIKBeoF8NrJiMUCXvYDMdJKpr3JiepRwnZPI"+
          "op47kjX6dmx7/yZvWGuXwnSkko09hIx2WoGJPK10jTuBQAF4iG90fX+EiH6Hf2zvfnCOhHlhi3x9kqB/hYJ2Z31/iYB5f399gYCAFZnwaJ5PirKAAZ"+
          "yQj5R6boIXhpNtsImGcHNmf3iCVWyGfn9/hIOChoB2fX+Bgn2BY4pzKleFWH4VlJaEVXhRfYVOfbMBLmxnamOyeHmD2mKBind+K2yNhZDAfXl4gn6D"+
          "inyCnIqAeHiMen+AgX9/gYhygoz/bHF+Wnp6fXmIg5SDg4GEh4F/g46WgIGAgICBphaMvo58dqyBUHxqeIdAkqeIgkqPAYj5n4WLeW9oVIOJmYltbq"+
          "SEgmx4eIZ8qYKJfW93j3yFdoJ4AZKCcH53eYCggn2H0GyajnN3gXxzo6F9fYaGfnqBf4KEhIOAeIB/dGhsh2iFdpmRRHiBgYSLjnt9eZmel2ahpbKF"+
          "qW54uHM3CAFBk4a2lWF4eISIjIJ8boiAZUh+fX2GfIt6fYF/d4CIeZf/rYCDpoWbgHiBd1CBgoB7hYF+fYx+gX+Bc3+BVHZ4nneDfKGynIx+hX5cdL"+
          "12fZdCC4qEc5iXgQF0eVdufIGSkIt7dldShIOadYF8zlKbVHJ0goACe29uWn97j055c3pdiV//cHvLqLyGk2OAgYOBo0poVmp5hHqFg32A"
         ),
         [0.008777556,0.02788735,0.01104896,0.02621586,0.01530696,0.00872642,0.007505655,0.008656801,0.0109299,0.006129219,0.01274532,0.005302939,0.00941739,0.007243899,0.01688302,0.01507738,0.008008987,0.006698168,0.02121975,0.007638625,0.007071393,0.008941812,0.006751799,0.005227178,0.004713059,0.00859269,0.009296656,0.008074583,0.0147221,0.01044248,0.01175099,0.009538128,0.005370769,0.007857959,0.01167528,0.01521346,0.01518763,0.006406418,0.005827588,0.008395872,0.02383251,0.01514305,0.01071997,0.01088843,0.01218611,0.009026225,0.008682944,0.01069447,0.009376025,0.01072617,0.00841543,0.008768099,0.01187673,0.006691708,0.01043784,0.009991265,0.008112005,0.018829,0.006129807,0.0122411,0.004875944,0.01606575,0.009809942,0.005387338],
         [0.3453802,0.2718826,-0.2835806,-0.05737832,0.1719149,0.1806696,-0.01921154,-0.1308421,0.168015,0.2850322,-0.145074,0.08545083,-0.3767562,0.7340705,-1.200972,-0.009720738,0.1016089,0.5115273,0.2074921,0.007208723,0.2190232,-0.01933281,0.02331136,-0.1112727,0.3359375,-0.2916536,-0.2040588,0.1304421,-0.1362432,0.2956833,0.09174775,0.2588694,0.06013481,0.0651701,0.02460493,0.1625665,-0.03329175,-0.2679472,0.974481,0.4497451,-0.6092434,-0.01898181,-0.2717526,0.2241843,-0.5926487,-0.003839415,0.08936439,0.1587235,-0.5729595,0.02781075,0.1195151,-0.3608483,0.4418734,-0.4919053,0.3767565,0.02630235,-0.4803531,0.3075499,0.1404188,0.1832106,0.1230212,-0.6951092,-0.3800521,-0.04723927]],
        [unpack(
          "fYeLiXWBaXozf4ZoioA5e2J+l4uBnX+Hfnh6hHiFd4uQdn59f3BQegGNeI6OineImXyCk4JyiodQhICAgoqTdox/ZG2Ai65FcIppi2mQnIOUjmh1jH"+
          "R/e4B0gYx3jZdKa6B9eoaLYFsBbm5vU3WSY3V/iFORioZ1hJCxhoJrc4k9grR0WEIrb2+ViVOgeq2KhZHZo4jBhZ2an2srgraZpriAjH6lQ3ptSott"+
          "qtqLZ195tf+UEFN7fd9naYAvvphqhpBqlXJ2ZZSWdYeBRIwknlKNgKaWc7prpiU/iGieL2c7XEF2NFyFaGgJW1NOh5ltonmpeH/A/1SKLq1bnGhxxI"+
          "aJoYWFlYKpgodqY2SV/5SLmZtvrGtvuHx+jaCUe3lkfHB8gH2Pg54tgXNpXW97fHOhTWt0oJuQXYF5coWFkaj/YISWlXmhU4VWtBF85dKNmFqgqYxx"+
          "a78riHqcVWSAeFrPJo+df5bZim2LioTOhGNku249Xpib1LWSbdmAeqjnlJCLhYBncHt4jmRrYX//h4mQnGyNf3a0bHOWl42Oi115iWd7jpiUiXaBa3"+
          "hsrX2CdpB5WX2phn9uc3yEe59/gqx2coqifK1Z309yqItAk6WVmjyaa3ZOhYDsyLOdYpd5fWxxVlDySbE/qV+PAX2mvI+KNra+s6+DTXSOcXN2r5Bn"+
          "AWO5i7VGaqGpY1+MgzFcmGKTflp6oIGHlKlksGZzl3GAgqyGt46B0GKmV36DTJK8hleJkIZUjYmFroOQnlyFijsnnnV6qniWgHJth3Flb5iBYI+efY"+
          "Bvj5BmlP+OYXuLd25ymHJzYXtzZGp/lYGIdo6Gd5R+gm9uYYpleos7ZIuWnG6SgZCIP0KZo5xVDm+ZrYqAc3x+dVR1TH0RPYONX4updKJlZmkBnz55"+
          "i4l1LHKhb5mFW5COEHqYm4hLroB6cn91h2GnWXWNbniBlv+NiZescLBaiYOPgniPZYCnU4N8iZ6CeKeJa2d9bIGlb5Nyk445ZMF7jTx3bouPfnGBtX"+
          "tCgJSdtJV7lmGZhm2+dJVYXDF2UYbHYkKut4SH1nWzkLJ+i7KpuwGllokOhKZsd3BabJzkY3aegHtdclZedWR9kpBejnhMaZ5Ba3GTxqqFj0yLhmqV"+
          "jXNITWl8fkZshpuJj4BWWHf/bY1of3Vpil13kD9YgpGVCJ9xnIe6hIJvjqNmhpGeXruNil5+bgt5foScrWyKkFWIj5FEkIt6jn5akHmLPgFuR5Rskq"+
          "KIepRzf2CaZHSRe7uLbYFwen2OeIivoodJtMNRrZzCn4x5h4CSb0G5hKN2c2aXxX97uE8JXqGeVt6pi7X/Qoc8vbSdi2lEgr27epK9i7CAdi5joYaF"+
          "g3d2en54d2V2eXF2AYiLrpp7e3pzkYKGkZeJeH92e3x4c5GMW35Ue2qLcXZ0iYqLYI2XgpJ6aoSalYWEe5u9kIKJh3CiXn2bcFlSpJp6iqR+h5+Up7"+
          "xuhaHTmm2AWHCSbWFdr6CcjaFWawFajoF3qjVmp9OXpCRxkG13jqahqn+LnVWQf4yQaJlrmzQ3c41umIScfYx+SX2bYpnAZ0+DgIpW8qpdkQiFQXeR"+
          "bUiQpHNpnnuQkn2N/2RbkI93kX+Mb4R/cXtriYJ+e4mG/36AeYR1kXd/c4R9fnKahZd2f5F5kpF4mIaeg5F5gnx2fG+ApWlvlH+BhXhxgHSjbYigbI"+
          "CFumVLV62QlbqJm2SDrpaiX4xpj6SAuT1bXU1OmHyahopyuC5fAXNhlz6NkXejUaCQwmmSeHWXqZOtPmFgbYd0v6eBY4h5ZWuGiGH/ipmMimGWb3aE"+
          "iKNkgpVwfHSQh3N3r36Qe6GNd4dhkWSqZ4F9YGKalIY7qXmThrJ6Z4V5goqTfoZ/f3mBhIJ+AXp9gYZ9gnx5eoOOgo1veHKGbH6FhoZ9inJke3h8iY"+
          "R7fpGMc4SAgXR2aXuKfIF4kIFvjHF3gYiRU4CMboh2gHqKlWpmho95gpiAYHSKiYChbYKMeYCEd3Fp/3x0bGCPk3x4epJTd3uQfXmQgIl5h3l1fH8B"+
          "h35jjH2Agnp9i3teioSJXIx4bYp5a4x9gZVpepGRfJdyjnyKgWeIdHGMjX+CdX98iXaKiX5vdWlvgnaUe4N9h4N/g4OEfn2GfoN9AYKAfn2BfoN8gH"+
          "mBg4J9f32CgIF9fn2DfH5vgoKBen95fYV7f4mJeoOAen6DgIKAh4fXlW5jjICpfXyIbmhEnJV/dLFsTJCQcMmTe8rKsIpqa3ZQak1XvbiuoZBbaQGQ"+
          "fHtuqhh5sMqiswtwp4p+qK6lgr5ZdXK2m3+Ga36ibXJ2Y3R/gYR4smFnhqQXJ2mmx7Jjd1xpwwGAcZyMYEy+nZWXf38xlDIqTKOXS28miIiDcX12i3"+
          "iEd4F6inmGg5F2USSKbISKgnyEb3l0dmYBZZqFe4F6gHx8koiGh4GHhIGDa3mFdoNzejadRYp2bYV7kYVf9Zp9hnh5lX6faJlWp/+BgamXg656jIZz"+
          "jWdhP1V9r5Fjq1WdZLKb55KYd5qchXSJnIN5VLmOrsN0bleRho9wXY1ubWefwTyKlkt8bm/ZYWN2yINDeolfhYmHnaCwf112s3J+cmKtwQyLnGnYdx"+
          "9qX7uNAWmVa5ulX18rOLpWpr91Xm1nhpBZfYZ9h3yB/5GclpxqiVuFaWizu4eefnBcZ22gelbOvqlonqJ7EW+XoHlucoO/mYOGPImQdI29ZJo0kEpb"+
          "k5G1VKmPpnlfi1KRpqnWRXrAqERyNZ0CQXC+aK/etnOyYYWwRHGO0f51eVZRd0610E+XsQFstMaUeFdjp4NrgV9vcYSLn1J1c4Llh4aTbHyBeZuEfV"+
          "mao3udfyKQkXduf6Caj/+JeY7Sd5CIcpuVPHLah4VnW4tmWphrpJ9rgX2AkXquaG6BhHh0GYRkgpV3X5Z4h4RooZVvfXJ+gXqGbIOgtmv/bnqXQa+O"+
          "kYl4ZIqVg4dqg3Wphph6k3uMgGd9joB8gHyBg3x9in6AgIJxh4N4gX13hICEg3t1gH19fnt4fX6IAYCAf36Eh4F+gXOCkH2FhHh8gYCCgImNYXuklW"+
          "qtVm2bhHWFio7obXRr0ZaJlnRlgm1MT35jpXyCq2m1plGFZf9ojIKWnnSLhnrBbnOOcXCbfWt9eZWAbFwYr7msiLOyboPHkU61JWlufl9lhl9bXc6S"+
          "cz6JMTWUIIJktFpeolpzAa8+fcLJnDxxpWVjjlxWnjCUf5J2glqBSbZ1gXuJfoWecW6uiTd1nIl4m5p3qGuRoU15WTdrq5pLhIKtSGFjr4FeeJWmcG"+
          "KKtAGXX3mBm29PbkeVdKtoaHh2fJJ3eI2hf3p+hJRAW3t1aoW2m41deIJTi2xHdXJSdJpbnE8BallRHneEjplXmp5eg1OMmNFymnF5ixgdf1iAg4ic"+
          "l4RqYJJYb4WJz5hvjRmdf4mAc29ZcYJuaHdzh65gkYFnXGv/eo5jl31ocmN8ejttaoWgR6qPsHXMh3x9f4eDfICDjHt+hH6BewGDf4F8gH6Fe355iY"+
          "d8fn6HjIF8fnx9hn96c4Zyen1+foSGfH+Qf3l6gYiAhH1/bIp8X1wBUo1zRXNwhniFQEyNeS1HiykuMlNMnqR6w50bsGFWLWV6XkySvbu1bDGSL3Gh"+
          "dGxvo2RDb3BLb1qVWpFOC6Z6kI2pbYF3jZC7k2uHTH+Di4RwfHOfdZ1WaZdyXlirgWSTiYKGjm8whmJ7P3qTgINfa5uSY5WHVaNvmJUBYIxaiykBXC"+
          "eMWno/MmhCJcsVnnBEStFkrE8yb0h8Qo0/UrJQyY7JyrpViUmmqp0vR4FigaSWbKRhj2M8Gn58URWGj86AgoCVi3hrhYODaEn/coeVf414iIGOeXhk"+
          "mJNuinVrdoWNfmSGY5p1lC96ineBvpWCgnR8aYSBao93h3l+cYWQa52NdGJ6mmFyi5aH9nEwgbBuf3SAgod3iZqOenGRi4iFe4tze5wBi4d4iHBdgo"+
          "iWdYKAnJyImWp1ipC8gYJZb5iSXqdzVovfVc5yiYR/m2xQe0OSlTgLVUJhYYVwiYBnAXOuV1lRoZm6d4JyJ5SKSFyTSbCCnq1FZsDdgGw2"
         ),
         [0.01636675,0.008625597,0.005123573,0.006748868,0.008720196,0.003711156,0.009391762,0.005147342,0.00867259,0.01030043,0.009803202,0.008810874,0.006344852,0.008983212,0.007531652,0.003792491,0.01746726,0.006056659,0.006005239,0.01431457,0.005375086,0.009490415,0.02572036,0.01179238,0.02286717,0.04474023,0.005378369,0.007180002,0.02631752,0.009090358,0.006201273,0.007144473,0.004236377,0.007061815,0.009587827,0.03026202,0.007435699,0.005628292,0.008815659,0.0112814,0.008084326,0.04461819,0.002689499,0.006473747,0.002314758,0.01732197,0.01503233,0.006287505],
         [-0.4741684,0.2234943,-0.2120104,0.1315398,0.1426391,-0.1899667,0.3673538,-0.0146736,-0.1081514,0.2194471,0.1968213,-0.0162815,0.2455018,-0.07045607,-0.2628277,0.05145825,0.04943543,0.1811372,0.1599163,0.06811748,0.02618193,-0.3800502,0.05619097,0.01475762,-0.156421,-0.2713723,0.1867767,-0.1154448,-0.1339847,0.2160168,0.1572576,0.2029887,-0.0100674,0.1285975,-0.08279269,-0.09168299,0.0632429,0.1207103,0.1630199,0.2848356,-0.07037133,-0.3139662,-0.05618728,0.2404497,-0.05126649,-0.4741764,-0.03561971,-0.3237131]],
        [unpack(
          "iJ+XgbSAMHJ5g26CilCBdX92glt+joGNamChquOAiZlxjXxMsnx5bLMBim5/fX5+hpqaf4ludaGDfX5McYZhUIH3hntQbn9Yen0Bf4SBkJeXynmHhn"+
          "+CfYmFiaxOhX8HiaOWg66CR3R7g4B9ilmDdXp2fVV4j3qTeEeUp7iDiJtwiXVPqn6Ch60Bcnh2e4CBhJ2dgH53c6KCf35bcoxjX4PGhHtWc4VQeXU4"+
          "foKBnpGPum6CiH+BfYiJhK5pgn8Bi7CUgbODTnJ9g4t2iGKBc3l0eVJzkm+bgiOQorSIjpxthm9Hp3+RmqsBjX5reYCDgZ6hgnl7caSCf31gcY5iZY"+
          "O1hHxWdIpIeG9NfIGBr4+NsGZ/iH5/fYeIcrGUgH8BjLaNfLaBV3N/hItugXN7cH50dVpwk2eekgGLmqWQlJRrgmtDoH+koaIQeod2en2HgZyog3Z9"+
          "bqSCfn5kbI9fZ4Ktgn9RdpBDeGpbeYCAxpCNpF98hn18fYWGgLWGfn0Bi6uFdqx8Z3iBhn5uenx5boV5c2ZwkWmVoAGFjZKViIdrf2pLloGolY9Xk5"+
          "B0fnqJgpSxgnJ9a6KCfYBkaZNdaIOkgIVLeo9IeGxrd35+xJGMn198g318fYKDu7dbfnoBFaeFhHOGh7t+gHiDvInkPoduek7dhpthgIqZdoGD/3F5"+
          "Yy9teox8eIJ/fViLgJ2hIouPiH6JgaN/gnyImY/EXX+GfFfAhqtwf3qEc4CG/4OBTzxobYx0cXaFllt2fpeyX3qGTnF0bG5Lv6WonaKEipiDFWmHTF"+
          "pwQnyBfv+YdJeTcoWAhlKQfWB1fHWAB1GFdHt6SG1yc2dFvbuUp7F9hqh9eWOASGaBP4N+armdcaWOd2mAfl+jrlVbhHx9AUd/f3ZuQmx5dWVGv6eA"+
          "mqh1jLqGimyHa4GASIhzSbmheoyZenOCeFavwFMpf31/AUpxol0yZaz/QlxnXKBblambeaCMjlKMfWtNhIpVNotrla2Ze5tuoIlxk3qqgmxzY3Ra"
         ),
         [0.004285602,0.002002682,0.004463926,0.002558285,0.003661376,0.002642008,0.00304842,0.002434463,0.002984737,0.002140438,0.003149039,0.003521056,0.02152848,0.01960148,0.01640307,0.008267095],
         [-0.06419478,0.02217264,-0.04984501,-0.007478593,-0.01329375,-0.01983442,0.02599803,-0.008875481,0.07363972,0.008249445,-0.07592247,-0.05906122,-3.482004,-1.839039,-1.432665,-0.7280757]]
      ];
    }
    return infer(v, M.motionWeights, true);
  }
  // 多人模型采用单次前向计算，最多为两个近处对手估计位移。
  function predictSquad(v) {
    if (!M.squadWeights) {
      M.squadWeights = [
        [unpack(
          "AXig66tx2rzH1ISJjIiRhHWfhZNwkGaZSFx1g4V4U2d/lpFyeKd3T2IKbHeGeH57U6FmmIiGfIJyvnuOkHqPjWyohaqPsn5vh6d/sZZFpX1fHQFmmH"+
          "mEiXRrfICEgHh4iYaEeoKCiZNSN4CWnIaGiYFYmIT/haROu6GQcJOGkJl9nY9zhoR8e3aLeoF6c4F9eH6AhX+Af4iMhH5/gICAh4R/gHtuxoR6cY97"+
          "eHmIcoF+gYWAhYGAfrIBeq18goGAxXVeSC6Wjk7KUmZ+nWyXcaChcZ3Do3b/zoKbhZF8d4Oyl2qLdWySqrHDiHSKg4B9hJ19s5KFiYCiYmddoYWGjZ"+
          "JHmK4Bnbs3SWzDaoFvFr90fXWGZJN1irCceYxseYRwXW6E6+R9gnWHpoiAc3p5fmBqhmb/Rk7N11mroKJ5SrN4iXpkhmhYYYOYeYVtjIKAgHyHo399"+
          "cofGdIRyeoB1f2mFgXz/m4p8eH6Jg4iCd4mDh4p2iYaFhHRsf4N+f4F/l3KIRG6AcYz/cYSI8YCmfY1koXQwKYiLZ2JfiIiDlqRxgIaMlYF5cXpigI"+
          "J/h4F9i4l+fn+Ag4d4gISEg396e31/f33/kIaLeICLfHmCkomAfH2Hi4SBgYF6gIJ8fYB+b3lJioiOZZD/OKdjZ4FghYZbkzhqQ4vdaLZ+flqbcWl9"+
          "eYiSiJikmoGLf5J/lIKCt2VyjFyChnA6jmqHdX5fkTFmfEibAZp402x6fml2g5uNjICFlnt8iWpif4KCk4CBhGh6q/+Ahn9xeXmWiX1zhIOFg4Nre2"+
          "Ksbo1ReI16jqZ4io2deH6Gfn96e32Ihn+Bo4WBfYR/f3eBgIWBgYCBfn+AgXp9c/96dnuGe2yBenl7gIKDe4WBgXyEgIB7f4F+Fq59AU59gYJCHY95"+
          "goDec3CFhVWbxVZmeMCZjqRyaEyFgoF5hX14eIF+gYOBiIJ9cxOBz3Bzf9tdb15rbnRllZineHldf0wZncibf3iaAcBziodygYV+dXaSf3eOeoN4Qp"+
          "aHcLB/nIx7lIORi3+GgH9mh6//pmFufoGnfIKEkD+CfYGJhYGEgoVxfIKDa4GBZJCHiJB/fX1WVoGMgX+VfISZgGv/lHh2lYWLjX2EiWWHgoGBd4GD"+
          "gn+HgYKCgYKBMYd3m5eEi3hwZ2uGfYBxjYtefJBpm3OOAY+fdZmWF0uHhH1/fHyBg4uJgYZ4TYGEYnRvt4iGZn+r/2ttv4dwfpO+nGavVpmLjH2Efn"+
          "2JjXmGe4qHd5CRkHxthIOQiH98W7eicSZtoKCW/55+fJmceHRce4CHgLatlp11gpZ/l4GEsZpvhHtHVZKfdYmEeIJ9l0WDjI6ChntianWMf4CNhIBv"+
          "gYS3SP+nVn9ofoOEUI2NgnqCf318goKJgH6Cf4GGa1iDjkCBdYc8b4pccIJHdX1+ecYckWq6ZoEBN5tvy9uFgo2ESm+Ki4SbgXmBfn5+ZoF2iZ6CfY"+
          "pUanJ3hYF2eUfSftyZAXKDd2p5XYWajHuNdmiJYoCSm73efXB4jYKF90oBbJnChVulPUhuhGGHho2phJOLEYSPpnyShmFtgLWAgYeFi3iCeoSQgYOA"+
          "d35/q2WBdK5/h4mebXd6fn+YjYiIflgBYX5zhH2Fe49+k6F/gIKCiYF8fIOIfoCBhYCDd5h3YYuCf5jWAWJ1gneOcXjRg42lT5BYjGJdirSIpZqagm"+
          "dmsoBzf3RwgoCBmoF5cJGCgJt8cXl1fJJ0hoN+e3dsgIIBhINkkImVfp5+eImDfXuGiYWHjn2Df4V8hIB/VY9savF7grT/aqCLrIpOl5iInj9u1hhU"+
          "ZGqYjKSao5aXknBnmFxuf5Greox1ant8o2tVV4SRjn9u/3J2fWpliZLShJO0SKmHfH+IeI2Fl4KCeHuIo5WolautfnmGmX+Bul+AwISBcmp0OXKRvI"+
          "CMiGg4m18BCWTNQLfOfoGbUNSYoaNngW5/e2h2e4R2dH6AjnmHtmN7h4mVeIGCiXxxgICEe2Kxof9YfG2AkH6DbolxcYaFeWmLbpaWgoCQmH+GsIZu"+
          "X2mHeYgue5F8gn9vcW2HgSxhvapaAYtbhqSQuMyVlId+hn6HkYShgIR7aYB4UHmDepeEfHY2dBuTgYN9fGaDgXteAWXob4WOhWdtaYSOhXh+g4eDg4"+
          "eQgXF/nIKB/7x0png2X4pYwLeTq09fZG5nkGRG24YgNoWGhWx6GZV6aHKTk3t7cX+Cf4Z6X4Z3eGaErgF+irB+dpCJgIB1eoB8gahonkCbeGFegHOM"+
          "ea19f4N3f3mIfoF8gn97gIGCSKuVu394q4OzAWhyW4Ahb4lhW3QyK19FgWCVgX980l+ZhHuHiJFlb20NgYuYinxyqlicYN97lNpwg4h5g4B6gYCEf4"+
          "UBgH16j4CBgYKBLXKBgH+BgYCAf4KEgIGBgYCBd4J/f3+AgISBgYKBgICAf4B/gIljdv98dYCQg218fXx9f4B/gn+Af3+BgICBgIB/mXSQd4ClfHpq"+
          "YH9nf4qIe3SigXh+/42en3uUipN+bUuCeIGFin2Ce5eGgnt7dH+DoXVrjzaFdXl/iXhzeICEhoF6eYb/LDBhiJWCgY53lJl8f31/g3uAgIKGgICFio"+
          "CC2dPL7LS3dIt3eqRwjrFvf29yfWttd1kBXK9ygSxrZLh5d4t0n4R0cmNRf419bHp3z25uWv+DpGNaS2qktXFagnBXmU2nY2TFpoAXkGR1vY6Gc3lj"+
          "cpuNjn+FeomChYqCkIh8cbGIWXhvAWJwE4U8dGM6KGFvgICRiVpmeJB8S4uBhYd4d3+HfYKNjHmKb4KFp2VzTKOLznScSaB8Mnm9fHeEQm4h/1dyp3"+
          "aJgW6Q36KGenx8ln+Ng3p3e4h9coZ5AYCBq3eAh3p/bZ2DgH+Ae4KNfopbXWB8gH2LgnqJVYSCfH6EiH1/gIGHgYF5eoF/iZi38wGFQq5mq1SzRYaV"+
          "i3dhfHsK8j1PhYK3qainYGGbbo2TlRKChZ6hhH+UZHxzc42DgaV+dqahf5JsdX2Ygu2AfpIBP/SHXmlfbI6EtZiBdniIj4t5g2NSf4WFdH94h4GCtI"+
          "aBfXHORXKAdX4BfIyFfIKjVHmAoH+QgoB/TGd6en2agIuChoKeg4SHhIF9AaM/ioyrhpBqn6KHdm6Jd3GUemZZhl1fb3NxfaiIf4yHgXuAiXJ+hHZq"+
          "gYF+h39/Aa/7toVLuzo211BvgqZdhX45fIKVbDZthHR6laxxG6iCoH10i4FyaWlge4V7c4KIn4qYWyB8nJdil1l2MH5ljcmtDIg0AZBqKIOGkXx8l6"+
          "GQiHZZlot+do2cd3qFeYN2AbJ5jqGN0Ct3U193fH5ZiYiQd0o2Y0JYc0rLf7aM4EWEgHuEhn96eYZog3+Ai4B6bmaWdlx7AWyB3r12koyBbYJLgoRO"+
          "qjl8Poyhg6SG5Kh7eIB+kn+Df4N+goKNkYCFmnh3fn98eII6CY9egneIgn6xgoFqiKX/l256h4KEfImHhYJ0kHmCe3R2foSNg4F/bX57a12EkHeIUY"+
          "+NgoGXdKCHfLT/PMC0jY93cq2BirV5goeOj3yCgVVmgoiGgoR+iYOPXVZ4QZxvgm42bX1rh3h1e3n/i5p3m5N9kJGEmouJfod4hYB9en13e357f39+"+
          "i5WWbIV7X4OwXFCao4N2hnGYj2laVmVTlWZnkHOF/5KPb3eMnGGBjYN6gYSBeIB4lX+AbIqBeYCZc36Lc4KRfIN8enP/g6qAjYWAf3mIm4yFgIB4f3"+
          "aGhZCTgn2DfYGDcn10MgF5bVCHS3yIe3+omJF9fYEmq4wpmnC/hZuGkUR1kYR4xqR0YoqJf4SCdH+CboaCs355pJGIhZQ1fYpxeW55fqGWqAFHep2c"+
          "f5WacYCWe3cjrKeIdHiTe4mbkoV5cYCGd2Z+jo6NlW19goKWi2gIeNdSH4+MVWCdf4J5nmN3goWJZ4B+dP/8gHKEhoCC5niQereJkqFu/0u/aohueX"+
          "lrdIogg/Siv6OTj42LoMeTfGdac2uDijx0gIxmhIJxLamKvnZ7dHpoWqpyfH6FVnWIfU7K0JFcQkqEb2uKyv+Ag4aKnICDgoFif3+WQYFv"
         ),
         [0.006355681,0.00721462,0.009412191,0.01654352,0.005825128,0.006973629,0.005442958,0.01213711,0.007235175,0.02598307,0.00651041,0.007818726,0.008931962,0.01385701,0.00665157,0.0059208,0.01194646,0.01545532,0.01140456,0.008253886,0.00614049,0.009891685,0.006882514,0.006881119,0.007540662,0.01594539,0.006258909,0.01601697,0.005481229,0.007083735,0.005431233,0.009516572,0.007201434,0.008450503,0.005489868,0.01077269,0.006303077,0.01294981,0.0129202,0.009027655,0.01249237,0.005458512,0.006279169,0.007499976,0.00554644,0.01834949,0.004074207,0.008425153,0.009679908,0.01104243,0.006184862,0.006501966,0.007365921,0.006768892,0.008935847,0.009245127,0.01025832,0.008312577,0.01653767,0.008138247,0.006202908,0.006402174,0.005217879,0.007893587],
         [-0.1718926,-0.1152734,0.02968746,-0.06457295,0.09837724,0.3815926,-0.1281639,-0.04294807,-0.2087486,-0.2659209,0.3805304,0.1625242,0.3259191,-0.01366133,-0.6447506,-0.02807613,-0.8001828,-0.21261,0.1766657,-0.1006881,0.02139991,-0.4297664,0.4189065,-0.2831813,0.341263,0.4645835,0.5487562,0.05013054,0.3185611,-0.06143897,-0.04433854,0.3175553,0.367611,0.1700783,0.1742153,0.4165775,0.06725235,-0.006274594,-1.020709,-0.1845875,-0.01924307,0.1690124,0.310055,0.2983513,0.1473528,0.1133325,0.1390456,-0.3215258,-0.1130345,0.009812837,0.2135415,0.1465145,0.1405921,0.2314899,-0.1090148,-0.2156024,-0.03099053,0.2797597,0.08676753,-0.1957801,-0.0384734,-0.2314357,-0.005886259,-0.01391203]],
        [unpack(
          "s3+CW0WAWaKRmaGQe2bhYGNgZLt7NIZ4501eaZplUZyzs32Lja3/XkpinsHH0GiEOp65l8OpkWCodKa1ZoGRQ8SzZitzgHqQcofDeIusPbloeIV9eE"+
          "hsWJB2h6GUYIeJh6l7iGplAYeDlbOBm6yDgYGNiZxefYFpfK6Za497cW+WbnqMhYxokmyDb3SJNniVUnB8cJS9il5Nr52KaXyNjjWWnJlRgP+RosWK"+
          "hH1SVKR8YnuHjmaTonlit5NrnL7Jm21ak3tMfKqwR5aGa1d8qTcsn4h4L26ReDiRf6WFjGqgdqo+s3QBlqmxbEqzXWBorH6IeU5elraFj3xVZtusfY"+
          "dxjJqHh3R1Xo6KeWp3eWybc31wdIaRXHaWeYCEdnyXgZd+lXuG/46AdpiLfoh4aoGFbXqFh3xygX+MhnhncXuff2hlbY+woZNmlmGVsP+Anop3tIF/"+
          "yXholXd3h4CCZ4p6cY92lXaDqJRhopdHd6eCfnaIo22EjnekdktvhHZ9l2lfgnqBhn5Zy4Kivuc2jmm0kGh4pYVme4qeVV+DZ6GabYqCn4//b3quc5"+
          "m10oNnKlKna5iLWWWJqKqfnVxpfml/uMd7O2x9JqBSVHCJy2yLnXp6dmq9jX2ZWK+jiWeGg1BxU5EBjJekWSh/joeRbniUjXUyZ5F3fWBWb5ejkz6l"+
          "RWh2jKGEgXF4h3h6f6J1l3J/fpWOk1WBjYxfo4mSjnZxiXV7fv+NfIGVe3iCaXt6c2yNipFtYoxylqdxS3lYEahsu5p0Y7o1coR1ZImwe62kWpJUhm"+
          "1VZ79/hWxCXn9QfIeTh1Rql5CBPnpbgZqWe3wBrWdjhm15Xmx+b598lXmOclKOfJSJgZaFjXZziH58cXmBeFyOen6IVXGShVWdlZ+EcjaS/4eNg3x6"+
          "fqSAbWdok2qVfX93ipF3fG5cgWh/XnkckY56gjmfu1CAmf9/HRbrblD2akw8W40+eIaWu/uksi5Sh3GGmpVYa76dlJ+LbrV5zY15lVl4jYSAjIqGNX"+
          "eAlHmaj3yPfnZ2opQBgGWDxHdhZ36TkpJogHlpdpOBl5KJf5lri45/dnt6oKFYjIJ/j4SjeHKFYomLiIdzhV2ShohrWqOCe4Vxf46CXIBld7OEiYZJ"+
          "b3x7eImUn6JncnyRdaiCAYhWaX2NfZV2jn50dIt/p3h/YZGOhq+SiJY66FmfhnkBX295koJbkYtV2olHdmSJoExgpoOEhX+xiXxhapMvjcuUmW17gJ"+
          "J6a4KQmUuStWZkioahiI6Cg3aHUwGsG5hwn0CCk0m8JMIOd7yRk+mEqXDGcIVhcHOkOFS3QJyNJZC0hKGBxIgcpHB0HMewMqGir1p5zShvvYuQlHWC"+
          "o4FhaF2IVpWWU2xnh5g/l6WCpwExlN1Kf6uNdlSkh5JaOpF7KUslTWCUXnmJZ3DLnIh4gW18fa5nO4iVZVOQkIP/fTZTWI5yV3CJfFh/e7Rqgo16i3"+
          "98dHeJiZx1Wn5ifWFidaJ8lVR2fVt0b4GtmnJvgZhphHpafmaWy8CLPECEAVd9nWy4XlrGXf4jc4aRXJWbfteSUZ5losSikFankJ6FeI9wg5qBZ2aL"+
          "tb5inZ1S1ZaigI5slYdgiaFhNGuRcGlrjmKTcYiKb217M4NIbv+AaZZuf4p0dGqId62XuJF+comJsHRueKChiZ51m36qrYl0sYV2ep9leXSYaoR3c1"+
          "OFfYtmdI12epeSg2xzp3VtgKuKf4Z5holog4Bxc5mEgIVRgf+EkoSSlJ19kV+HeHiKgYaEh5hsfKtga25/inta/9NrZp+Ffm9lcYP4fbJvfmWE5E5U"+
          "bZmOsplGem5vPlaTV5Sxh5lzfpdcDJ/KkZOMXHZKW4N1eZd5nHhsn8V7ko+GZb1pjJNg/1thPOSnNL/JNkMyXhpfKiPCiJdaudmqc2GYcfqWmcKkx6"+
          "Zr6cwSYoSdm9B2cYSIw5KgZR2WjnspiYJ7dZ2XmaZ2YAG1VoKmhYd/cYJ6an6BbniWjo+Wln14djeLfJx+gJaMkYxteYKAgnaOgmGAZWuAhIKQf3J/"+
          "xXuTfoNydWNVhIuqaW+bc1N7dIqpj4d/hW97mXCBbUd6cY9ecYpzcYV6Y3N+AW55aolAjIYlW4JchoJ5e7eudTmFXZldSoSBmZJVB6Y9ss2lbnc5Vk"+
          "h4j4BQcZ9YaFqIDFl7Aaash5wmz1iTicA2JZSkKHiLnT+DpqPBodWbc6JTyYaSppCIoIxiEZ+Dr4DMgrO8jGpcmnZvYmGTtDFBjIWuMzmKp4B4iW2i"+
          "YKN8WX9rm0hWinaTvwGQTHJ1caKdR3yRd4GZmIV2moPEaWloprp1dnd2i22Ia59gg4+wm4yJh5T/i22DnJ9/jV57VnBynayZg3eMg2+Edm5gQIE2lM"+
          "ZZeaCBuYlmQZGT/3ltbGl9pXKXhqB+XYqDgVipeothgWSHpnyCabhvVn1pWZyQnpV+cHpmg355zphfcnFlkYN9jWefZZtYpHBaVJZgXnxeQ8SIXGkn"+
          "LVZFQl1Tc4CB1DhGfImER3WwRnx9gYU/KF6ehEYBPICEZniWS5pgx6FwnKFbdX3GX2+LOiBciDion6DAZbC+q494fHeHXYFbf56dW5agqGqVyjtjLG"+
          "1yyZWJHYB/qLLKUqaobIKk/5WKnD+AeYx1kouCrKh1oJA3sW6IaFFglJZKb6tpVZVao3t/q3aIAYp9fI6PnKiJroKSnJ99ZLV5h4GEhIGmjJCCgKRR"+
          "qIh7lnuR03SQlgGXcnO+WGCKl2JlsLZlkyOIq3mrkJS7fT6fiaGolImAYYl3Xm9+d6COlIGTgJ2Zs3WtiZE8QqZmxYlhu7lSW4SvUWZwaYauamWIYH"+
          "QVYXlollhft2mOhohTfUdoiIJuTXeLZJpogYyL/55vlnFbeZCQW39+iIOFeoaEeoh9fnaSg26ThmZ+gZR8f4SQcYKAh3yDbHh6fIp8/4SRdoKGeYF9"+
          "hoSAin1xeoF0gImGf4B3eolugntWdYmFiXSKkoJug1+iR3Sfi4ppXoOGe2h0aYSGfH6ThYmWdQGEi4aWj36Ti4p4gpOPa5J/hoKGcYWOg32E/1aTwZ"+
          "SH027WfG+MMIFpfbdQbKpIb0uYa1tfc4yJxKKJaIqAgnUTh5B+N5y0tWObWIqYkoaopF50xXOCcm5rhZZ4hYiKeX+FeYZ4jXBgWX98jDZ8gauMemib"+
          "f45zjHmLW2x1bXB5/4uRd4d0f2V2dY1ub2GNho6HkXeMkneAh3CMhH5bhm14g5aCiod1b42XgXq1gIJweYt6aXV1goKDb3x4jmqagQGBgJF8dYFTjp"+
          "mJeHV8XH+ZjHaIcWt8j5aedYbJdm9YrrR3yEloblKwXTuiVoh6rXW7ny1fk5KNXpqCeGE4spQBX5NUXWh+Z4Opo7qUZ2d7Z9ClTpNWnolXcIuDeX2B"+
          "hYeJlGx8hXxvmYJneIh/fIh6g4Fvd4p+hYGHdox3XogOAYZyeXeDf4uCfomJiYZhcYSKa4Nzi4V/dJGja1TRlbB7hV+vdVmPZWJg0D1UibGpaEaFlQ"+
          "+0gLNbsZOtY7FkhPZ3bm3TuYaObnY7f3Vdc5duJnivn4CcAaGLYlODAbeMssKljItzhZM4cG52k5qigsCHTadpepeLn15ydpCSlYJBepqDWH+Ks4Wp"+
          "jY9ylZWDb5tzn5+FhHZ7YmRuhJpHeYF4/9tvmpVrf3+f1rOKe+VpkGs1RIGShZmhmXdojmZlu5C9b4hzWVpZx7dsdsagJFWirFWeeZ2ggquxa3ahhZ"+
          "eGkJlqfnGmi12XlXZiem2Mi2loimdvaYqQkoqKlJ5pk/+iipaejHdlYYt+RIuDim6WZGqje3B8do+qlIlvr514do6Xb4WNZmZNm62DgIl6bmdgfZh4"+
          "a32ScIVkopyrYYb/npylkXmXcoZ8hlxfcn95g3OGb3+RYHaMt1qIkNuJij1mYHl0ZEH/kIBnaDVnp7BebJVfu6B0ml3Ks0BuZ3Cij4t2Yoyrhql6k1"+
          "+RuVDtjmN3haCN+ntkgLyEgqJOaZN6nWKrY4lkeKKFRIBhmImkg6ZiiaV3TpCSvIyRt39ug+Ggm6F2gVwRV/+5jXZecCaEp5aZnn1Kl7rN"
         ),
         [0.006344232,0.007141949,0.008004873,0.006628403,0.01347343,0.00765934,0.006128481,0.006816679,0.009847788,0.007792628,0.01360384,0.005675006,0.008842952,0.01009608,0.007702182,0.004025525,0.009257713,0.008483831,0.004566831,0.01021602,0.00984452,0.005545313,0.003258538,0.0102739,0.01384461,0.005407832,0.005721927,0.006475387,0.007032395,0.003660108,0.004760181,0.005905832,0.004755739,0.005635164,0.02501193,0.0127497,0.005980159,0.01690835,0.01437788,0.006291147,0.03070498,0.004309964,0.006317465,0.006036064,0.008514323,0.008336261,0.005820239,0.006642669],
         [-0.02811085,0.1726472,-0.1341476,-0.5449309,0.08310077,0.06394845,0.162794,-0.2224828,-0.0862617,0.04446787,-0.05085884,0.04896173,0.1109492,-0.03672583,-0.1351017,0.04613148,0.071463,-0.5428861,0.1436747,-0.3085569,0.0759414,0.1036884,-0.2935716,-0.01010394,-0.1935506,-0.1101409,0.03603734,-0.01859446,0.09240352,-0.05332633,-0.04394283,0.08055767,0.1264271,-0.4963973,-0.4858786,0.1374523,-0.2498413,-0.1010118,-0.2101263,-0.2165386,0.01290029,0.1875082,0.03132236,-0.1695185,0.2335412,0.1437855,0.1546295,-0.1676118]],
        [unpack(
          "h5V/AXdxduaYiXOAfXmEeISKcYh1nm1fvIGIe4SHdWSBVXpye3uDiKt5q3yRlYd8fnt7f1SOiX+SaoV+fZBTc34Bjn+UfH2V32yAdotylWJEfoCOfX"+
          "6Fe4C4j4d5j4CDhZV9AXdwdtigkHGDdn2Edp+EeZBypWBTrXeGeX+Ed3N7PHxxenxnjah0qXyal4Z5fGp0gUWTiYKeQJaAeI44ZIABln2Ye3SY1miH"+
          "dJt9j2lWen6ShH+Fen7Ci4dym4GEgpt+AXptcsyznm2KbYOCcLuFg5xqtUlBqWmGd3uHeX5zEHtseXo9lahvqXyjnohzelVrhTeXiYOrCqmAbo0UV4"+
          "EBn32ee2idzmWPbLOsiG9leHuaiX+Ed33KiYZsq4GGfpuCLoBycKa2m3CPaod/b7SFkaFosj5Hm2KDeHiKgIlvAX1qenkpm5FymHydmItwek1ohkWS"+
          "iYGmAa5/aIgPWYIjnIKcfmSas2+QacKnfXl8eXqah4CBeHy0iIFur4KGfJeGW4F6bYSuiHSQb4h+c5iDlZxtpEBZjGZ+eXiOhI1yAYJreXg7m4N7iH"+
          "yRio5xeURlhkqSiYCnJrN+ZokBWYM0mYOgeF+dpXOQbdSEdn6JeniXfoCAenyji35qtoOHaXh3eH1ofoGGAYl3a2OKgX6Hj4VQi311YH2Guo2OnniG"+
          "foOsq399e4GIfoSadoN8dHB0eH9jf4CAAYt6XmGFgH6CkohYjHh4a4CImZiEmHmNf4O0pXt6eH+CgoWafoN9To9geXmVhKR5fV6Giod+gbVwlB55bI"+
          "yIfV5keJKBWoqLiwOMiEiFRv97hjOgh6tYSIxTqn+fmZt7eFKvjpiFftx1hlaGdYWWfE5Sh5aAZIOKsQGWl0ZVatVshE6bf5RXR5NYiIKerXB6c1Sw"+
          "lZ+MhL16dk95cZKXdE1RhZ2EdYCJugGWpUg/qrFri2CAeopUYXZ/cad7jFx+h46VjpRykYiZKpOklbpmaXOCcXp9ntRh/4COj3yAZo2Uxn1zdjBo"
         ),
         [0.004927794,0.003028354,0.004374756,0.002516891,0.003197266,0.001982044,0.003160892,0.002143937,0.003507738,0.001889312,0.006931181,0.00628257,0.01845452,0.01660067,0.01526015,0.009169025],
         [-0.105826,0.06541459,-0.07323539,0.02777643,-0.04517724,0.006555123,-0.01682209,-0.01423579,-0.005966835,-0.03375005,-0.0831233,-0.06273969,-3.321124,-2.035251,-1.641083,-0.2946799]]
      ];
    }
    return infer(v, M.squadWeights, true);
  }
  let left = 2;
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
      drive: ((p && p.drive) || 0) * 0.82 + (0.18 * (cos(z.angle) * u + sin(z.angle) * v)) / 155,
      switching: p ? (p.switching || 0) * 0.88 + (p.u * u + p.v * v < -2000 ? 0.5 : 0) : 0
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
    let ai = null;
    if (
      !fresh &&
      !completingStart &&
      r > 41 &&
      r < 320 &&
      (!multiGame || (duelOnly && !team) || (left > 0 && r < 225 && world.enemies.includes(z))) &&
      now() < deadline
    )
      predictVelocity();
    function predictVelocity() {
      left--;
      const values = observe(m, z, p, M.turn, world.bullets);
      if (multiGame) ai = predictSquad(values);
      else {
        values[28] = (p && p.drive) || 0;
        values[29] = (p && p.switching) || 0;
        ai = predictMotion(values);
        const copy = values;
        for (const i of [2, 4, 5, 6, 9, 11, 12, 13, 17, 18, 42, 46]) copy[i] = -values[i];
        for (let i = 33; i < 36; i++) {
          const t = values[i];
          copy[i] = values[72 - i];
          copy[72 - i] = t;
        }
        const rev = predictMotion(copy);
        for (let i = 0; i < 16; i++)
          ai[i] = (ai[i] + ((i < 10 && i % 2) || i === 10 || i === 11 ? -1 : 1) * rev[i]) * 0.5;
      }
      const u0 = x / r,
        v0 = y / r,
        h = clamp((30 * (r - L - 10)) / V, 2, 14);
      const j = h < 4 ? 0 : h < 6 ? 1 : h < 9 ? 2 : 3;
      const part = (h - [2, 4, 6, 9][j]) / [2, 2, 3, 5][j];
      const along = clamp(ai[j * 2] * (1 - part) + ai[j * 2 + 2] * part, -1, 1) * 155;
      const across = clamp(ai[j * 2 + 1] * (1 - part) + ai[j * 2 + 3] * part, -1, 1) * 155;
      const mix = 1;
      const dx = (along - (vx * u0 + vy * v0)) * mix;
      const dy = (across - (vy * u0 - vx * v0)) * mix;
      vx += dx * u0 - dy * v0;
      vy += dx * v0 + dy * u0;
    }
    return {
      ai,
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
    if (!pressure && bounce) {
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
            const theirs = max(0, focus.reload - future, (abs(wrap(dir + PI - focus.z.angle)) - 0.14) / O - future);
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
  // 离线分叉训练动作价值。仅允许在局部安全的条件下改变既定动作。
  function rateAction(v) {
    if (!M.actionWeights) {
      M.actionWeights = [
        [unpack(
          "Aa18VcmwX2KvP21VbJa8b45/gK6jNMWXzYRzyZ2yh0eDiHyDSJqbsHNsbV9mwG1oHXxNqbqnfEaGwGQ8f56Whl+bmEwBTzJMl2V4obSQUkNxeoNkm4"+
          "2WX6+0cZSK14WIsbWN1aZgeo+LgCWHj2Z1lXNdt5GXux9KWnGY0GbImESeoHKQj6VmhUdzdZcBflB4xXS+qAr/PudciriljY0tU7GJWJxpy5PcxbR5"+
          "bBpn7UhOaKuVdo2hqIuqvpxPM36NAaF4mnhudht9Ynw4kZOahnlwZF2XJD+Afk2EcC9jmSqic2+St2t4cl+vm3mDa2qO/0yUZ2uBd7aesoyHfnq7g2"+
          "Nik8NV6fhue3uFeZKacHmKhHN+cYRshpWUhnt2qn+XAd+T/b2NeT9uhpihimtiXYp0f3M1NkPFinjagIRXi2x6fYyJd5mIhI9aiotLsntff4B8WRug"+
          "ONXCiFNfkF+OPXnlZaHrc4yzL5vIsdSIvapnT6JusWGbzbD/h4je32R2u3NsXI0op3BxYK85q1FPcZNRYVBrvP+pfW9jjXd/UJp9bIpxpYGIe2o6hZ"+
          "CgsYGNGq9oj4a1mD6he2lgcqKBkXiQi3pEk07Aj2SYj1dxeXh/enhzkHKca3MBaJyDjHmVFsHljoG/AVww34VLnMpzhUqxUhlVm3GTon3JpGahN6F6"+
          "b4cldDeHNF9GboiIVJfNcZejUXx3UFKxa5ZM/49oqG1bxeSVm4p/h5h2VGucZ29fjY+LT4eCfJB7jZqViYaYQ5CGcv9tcVeGhYm5cYBvkIp6fqLLrZ"+
          "WNaMqEq4SVhS+FdYGIfI2We7VMZWekOo9xLozJs3BQj6KcAaatI2uJp3JXep2GXkSedVpndudweWRWkX9TaX56tHM+cpk/bnF84mBsetd5/6l0hjd3"+
          "dH1Wi3ywcHVplpylm5GNaYOSeeeUd3Z4iph7lo6efX5taIFxgIoBacM1pLl1ZIHhi1tAZZOMfI5dxYRmn5ZyZsyGtGCNq3RoeXeAnpRee3KDVXduMY"+
          "hyga1keCZbXMOkeYpZX41WeZN/rnfS1GFTbXlXcmyEjIh3hGiTh1rQenZp/2M4d/Gdpnx2f1bLj4GvnmuQzIRweIHKcaSRYDs1leo4vmKQW5VKplOj"+
          "PYsBj3l7THmHtFivpjOW9I9mUo1GN3l5dYMqAW5vVBOPil4qYa9TW+aHSqlbpyvAo4EKTcCoesObNViElConcGmGybShdD89hHlFsbf/XX61N7B8Qz"+
          "eTqGdSgJODqaCbYqmtiZVnCJ94f3D/YGPRplVNkY1iXmukqKJebpTOwl9SgKEwcXFhrJhVhXV0YF6Ei66vqX2SmnGYD5OZlYx6aHkxWgFsX4yDLnRQ"+
          "elCDl46QPgdkyK1EmUZ8iJZfbY+Tun07blSZV2k/IUqNlNj/hUYlo2hZZcF0Pm/Re2CXwYl+i548JnSWggROcHGfqWJrdbWNmXF2Am00ppwBmriSuF"+
          "2jnxWRsJx9R6KsmIRlelBvuFBNvKPRuPVIuXaXZoOAz5wRj4u33luBAap5fqBGlHl4cYdZf2uNe2aTdVxFVX6CsXOZgq6RhW+DcHSZg5Fxc2axgXuE"+
          "hX+IhXVuoSduQxWOn42Dmm5vZ3OezZBnba2vQ8OnenQBrNaVaqCJgZSObIiha2d7hmSHro+DYnx2frlkkDqZlWx0MndxdYV8hWyhiWJMYnKEkAFykX"+
          "aBcn99bW15jpR6N6x/HbXTsv/Iqae2bSTwXsGsiIOkb6qYcLFuH0e+oaJ0knKfo2RceW1reYarjoVDD4WXuHRghwGAEYqlnnCFf3OHdndrknKCaZu6"+
          "dXWDhISOlLFxjox8h4CHc5hSb41UyX1rRXxWf4WCmZSasX0BaoBukl3y09B4f1KhIlvaanMytiJ3H32ZlLFqSuSRjZVOn0CBGpGOo6hwsLuFT2Vuml"+
          "HwdFlqfIJkzsWVXklj0BZqfEJid2Wl/ayQmfuaecQoAXbR/2maS6JskMCElp9kZoeLeV+qX5XKW1Vqbm2YjHOKf7d4hn9+ao2EaoeBhYeexcqB/4x0"+
          "Vj9Ea5asV3VOioqxY6Nzh3nOx5dzj8N1pG19gV5/gneJYX2QXYyscoh2jHhoNzznI+KA9DG5Zq+ofMWsn4BYma3FAfKEeoCKfGZoZV9AkniSXNG+Rr"+
          "2EWJgRw0Rrr3mwTHSVhYOB1Zgsd4CWaDVwg2Jbu26iTV6Hwnh6VqB/jn5oYIhVnK47fpzF/1xSR2Hkb7GOigFPPp3Ue3+hWXZgd5mnmjupRHmUmamM"+
          "sb5xiYGCl3iXjW5ocVSxiYFjWFx6W2iadLF1/41iZbSVT1JCm86F+yxYjXlvmHsKLFOWUr5gj7XihM9MUZy8Gj6GJSxYwlxyXIqGr5RmZ5CSk7mVhh"+
          "sBWu+7bja0wt+bm1hOu2SVdYeFplgnfWVtQWNHhVxXw5Jci0kXip3Ob2eSrlC5g73l6Yerr2l8U6h4kVx8PoSszZR4eIVfalKBAXGMT1XRZ4t/xi57"+
          "xoeBhtjheWngfJnkdqxQVgwckHbJyuB2gpmDaWOZpkHov71GAXBKZomDuHtbdntrgWJ3h4R6h5iIhq+cYYiOhId8eEN1jG2AdIOTgYiQeVUBfIiDoI"+
          "CBk1JEeYdfvmQzhsPLXposgniLjFCcBW1uTJIB6aWKybx/pHWdslmhlZRkiG+4tTmNfJR/fG1+h6KJiW5ne4dzdXqPhoR/WJKFbniBlYeKly6Qg4mC"+
          "f3yBmXZmf4FqAWZrr09rvpFfgmAyc3AIE9mpiZt5iZdGc42LEnrAf40yXE9Tjo9lnYclgqibT4lwAZSDeoO7eiD/WqLXlDqAhaVTuJC+d39vVLlrnz"+
          "6oVuWXsWWpdIqMim+HgV5rfn5mmIet45t6UiqYe/Gnf8KBZ419g59usWSD+nc+t2egkk+DDv9+n3mNj2S1dXOTjZOa0UhbgX6IbKl/iVCKpcdhg3yA"+
          "YIK7n7/Wa6B5V428tUJunHydgJZ+j5ell7H/cY6SbI6zgnpybYOJf4t6n2SBfo5bbpWBg3CApYiCZKNyhIWDkEB7gX2De36AhIGAfn9pAXKC"
         ),
         [0.004845842,0.004904843,0.003604477,0.003509304,0.006514028,0.006862337,0.005860362,0.003125519,0.00570976,0.007513409,0.003418375,0.00486873,0.005863526,0.005707842,0.006185258,0.005996155,0.004796775,0.004733028,0.002974782,0.003529774,0.003968477,0.004334086,0.004193764,0.003525747,0.005685844,0.004534,0.007969868,0.004566242,0.006869564,0.004767141,0.002962573,0.007144771,0.00651911,0.003639706,0.004489935,0.005449041,0.00392776,0.004734842,0.003605337,0.003223079,0.008133237,0.003457128,0.00997012,0.005017859,0.004836376,0.003609415,0.004213152,0.01287489],
         [-0.04875381,0.1624188,0.03736764,-0.0206607,0.2065978,-0.1009769,0.2219715,-0.09440167,-0.04267541,0.07505637,-0.04173514,-0.1716595,0.02045853,-0.04463724,-0.07083061,0.02650815,0.05489652,-0.01345556,-0.02906407,-0.003360587,-0.0443473,0.04452547,-0.0009356843,-0.1370142,0.04829811,0.1263144,0.1134885,0.01647728,-0.05186891,0.01347685,0.03658421,-0.1490252,0.005030158,-0.06952597,-0.08015542,0.1797639,-0.01414292,0.07587472,-0.01911915,-0.09139991,0.07483774,-0.06257503,0.04330525,0.07933709,0.03061881,-0.07623403,0.1046587,-0.0002323412]],
        [unpack(
          "J7pnm6VZgHZ5J5OCootlc4SYWJhHl5uPoJxY/4+qck+GhUKAirCMl4Wcl4FhQp3GfauNf1Bsj5Z0bmZoiJABc7p+fZuMgmlocUpselSfooF4irB5e8"+
          "Rxf4l3aTWQSoxuijSPUmlUmFekt5N5fqp1X1KvgWuCpJOgd2ecgpp+YXsofp1ufYeSbv+ApEGhgk9Hj3mBa2JhL3qMgoV2pIhejVhabKRkojt0j3en"+
          "XlmPjEGQjAGNg0t8imRio2FPn22MnWIUT2twgHxaf4iRmyKgc5KJeaCFT5Rzk0SQgIWBvE6Wgod7p6JGnYaJrwGZkYA4jKOIgExgk2aAHJ2GqWNSnY"+
          "+CVYWbmXxkhlO3O2l9gnh0RJpzV16bnWp4dnlmgZoBhZGRqTB6AWJ6aoVklIN4qCylUI+lpr9KbHXffXSakE2Xu1Ndr1GYflGHxAmSRoWjflOCfGZ4"+
          "V4acwHFunJKTg3qKepaLjKKUUZJ5T5Obg26ItI6SgVFydn1ZhwGTYnKMdZYnLIMBnSrEGl9glFl1nFyG0DgLfc6KDH1xlD1kqiDMSEluzp+MfPtQCl"+
          "+DXUlqsIVtd2AsOpOGAaaRfVJvbx1plWxZe594kFC5vmithiR+bmZ8mo8xn3ZmkDBee2inqG69Yh8WPLZlPq7D5pRPhKV3Zmuta82igwGUoGLOfZCI"+
          "U5cilGJRlE6JjQ9ZizeVhn0yR79FdLZ4fmFlbJBti6vZkB5+l2b/uT1/kL1HkmM16B44odC5f0O3qPiKfSanZ18udpt+koCUubqK4p6rK6qETl1uqV"+
          "erzGxzQcais2dQr1+0XX0oy6NIAYJEl2oilLBOTSljnKtlWKGKXcKGMqZ1seKcTSxwZaimn6XOgWkcZGmRXVmUxdWxq4qNaFABnlOkn156e3WR/2yC"+
          "CI5nj4XHlZl3moeVbn9lkHpkeJCEXrtrbSGnint0Fd10eIEQtKFtW0QxiIh8rq5cj6WggXL/jyiwgUrAhop3SMdhlHIzhGpNYT6ppYqWdptkt0NrTK"+
          "SVfqNim2tqeaGYs8C9GG+0k1tukg52rZolc6RkZFOPQHupal1Pkx2ARlI9bo7/f9CZf9ow4IU0TXVEfpBBhqmnrqyAhIhMnbTVqydJkXeVAbR8dT2g"+
          "eJut0aeDZICrbko/U9Quq4twyp+TtbJboDJZqp2gmzRkv2W86qf/dlWJpHCnyHyZHXJTZueakH8Tnay+X5F3kXpPqpqtkHNZAXiQamOTnJCqr2link"+
          "NLlXaNPlZfo2OCgKWbh6ChSJrCm3+hZmxDvn0BU6qhsX1dNILFqERovhaYqGiOiY2Ha2A7hFcjqJ5JfxmHEKINXYOtp7KOVmBXL4NVUXWQyHZJlrCZ"+
          "Oauah7pwpz/TgWS4pi9UPJcwmWKCg12EswGVTWi8gImVjKCNv2peiYtndDphvXmmg3xOfLkBgZh6nTJRll+LUWlyp3Kec6Beoq2JPZX7j3pkcw2Fz3"+
          "ZZS7mwiahdXm+mzzZdAT6cg3zOZHKvYXVolDlHWUSoRpubdYw4gmhKbq5yM20nl5xfn0GHpXyBdUuLl5/VfoVRn0PAal3ToT6PcjyWX/9Lg3OCtHGL"+
          "iXqff9bJgIxcXXKItIFelXhObVN/nF58bqt5VQe8cnVruTBhkZQtorvMjHXDLf+Hbn1rgZeXdEtsi55oW4p/i5hpfJGhbHODjXp0a22PbGZEloB/bX"+
          "tugn2QhWt+aZmHgXEBhnZ1bhhSnJVkAYqSth9wZHurZVqwVIJ8X4x1rYcujm5xVKhKjkxxbaRuk/5Mc4y+WZiNR08tgoE1oGyeVV10YK9qjqSYZaFd"+
          "q54BJ4WHY46Io41+z2x1jIRdmktCSLGGkZeOUVljimOOYXQwa4KFZWuLh5JdnZCMh2ikfaGCeo5ZjVmNYbZkk5mcdrizY2gBfMJyicV/nlVhT1w6lp"+
          "0jkYSNaq5tkolaiabOoyUBsV12WzZyo6umbF5q63Bje2nxj5qTVUUwf21+cH+bh56KVH2XmoaZo695qFuiio2CkmSEbnsxfwGBk5yAbSt3fkyC"
         ),
         [0.004601038,0.007909432,0.007914796,0.009304022,0.005955003,0.008131831,0.005971431,0.007573375,0.003214567,0.006909577,0.003452167,0.002832829,0.003935028,0.003610492,0.005424177,0.004350186,0.005521466,0.003734877,0.003539599,0.005465613,0.006518237,0.005468084,0.004949969,0.005707306,0.005514114,0.004503165,0.01077885,0.006342383,0.00595262,0.008002336,0.00557845,0.007756008],
         [0.0616453,0.1425243,-0.007804457,-0.00471577,-0.01713798,0.1742623,-0.03370759,-0.1099805,-0.02532803,-0.09689162,0.07127716,0.01500056,0.03026998,0.0118086,-0.007064571,-0.03716296,-0.001655871,0.1683482,-0.07171243,0.1041424,0.03821529,-0.00603315,0.02557713,0.05864393,-0.02529788,-0.04256663,0.003760789,0.06760173,-0.105152,-0.02320567,0.07778076,0.04323949]],
        [unpack(
          "bYyIjJkgM1T/mVl5gKCZgJxSckqYXtlKnbk03dDZ9jRSXISmmYV8mYWEjqZvq5RfVJABgU51lktWiJWu0JyWdFs/qEWKa16Najqzh3yUe3KGflFxoQ"+
          "HDXXqnuae1ppluf32AgoGDf4F+foR+goOAgHx/f38BgoZieoV6g4KJfXxOaZCQlnp4jnocjXh8i4d5ZYtodwF8mFdvmHqViZmWam9tkhmGin18fomH"+
          "iYB7h3Vse12AAXucWkqOeZmxoIlpbI2HdpNLU3TLknJ5gZeXemhmdmEBba4qmZlSq5+r109+pouUjUlVYcyHdYGJfJR5aFttXQFwuC5/oWGs1b3OSA"
         ),
         [0.002635093,0.001264987,0.003118372,0.005175123,0.004376794,0.00438472,0.004741971,0.004616755],
         [-0.005369041,-0.008277339,0.009365121,-0.002321906,-0.01362062,-0.004668486,-0.01674492,-0.01362429]]
      ];
    }
    return infer(v, M.actionWeights, false);
  }
  if (
    !team &&
    duelOnly &&
    !fresh &&
    !completingStart &&
    focus.open &&
    !bank &&
    focus.r >= 49 &&
    focus.r <= 172 &&
    !M.escape &&
    !focus.empty &&
    abs(wrap(bearing - A)) < 1.12 &&
    focus.delay < 0.34 &&
    (!incoming || nearest > 0.075) &&
    now() < deadline
  )
    scoreAction();
  function scoreAction() {
    let pick = 0,
      edge = 0.09;
    {
      const point = observe(m, focus.z, oldTrack["#" + focus.z.id], M.turn, world.bullets);
      point[26] = move;
      point[27] = ray(X, Y, cos(A), sin(A), 86, B) / 86;
      point[28] = +shoot;
      point[29] = ray(X, Y, -cos(A), -sin(A), 86, B) / 86;
      point[30] = +incoming;
      point[31] = min(nearest, 0.65) / 0.65;
      const v = rateAction(point);
      for (let i = 0; i < 8; i++)
        if (v[i] > edge) {
          edge = v[i];
          pick = i + 1;
        }
    }
    if (pick && (!shoot || (pick <= 3 && !shot.back.length && shot.hit > 0.11))) {
      const mv = pick === 1 || pick >= 7 ? 1 : pick === 2 || pick === 5 || pick === 6 ? -1 : pick === 3 ? 0 : move;
      const tr = pick >= 5 ? (pick % 2 ? -1 : 1) : turn;
      let ok = true;
      if (incoming || bins[0].length || bins[1].length) {
        let x = X,
          y = Y,
          b = A;
        for (let j = 0; j < 3; j++) {
          let aa = b + tr * O * h * 0.6;
          const vel = mv === 1 ? F : mv < 0 ? -c.tankReverseSpeed : 0;
          slide(x, y, x + cos(aa) * vel * h, y + sin(aa) * vel * h);
          if (sweep(bins[j], x, y, (projected.x - x) / h, (projected.y - y) / h) > 55) {
            ok = false;
            break;
          }
          x = projected.x;
          y = projected.y;
          b += tr * O * h;
        }
      }
      if (ok) {
        move = mv;
        turn = tr;
        if (pick >= 4) shoot = false;
      }
    }
  }
  // 紧急时按 60Hz 的真实顺序再检查短路线。首个决策与后续控制分开比较。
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

  return finish(move, turn, shoot);
}
