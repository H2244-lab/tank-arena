/**
 * Tank Arena Core Physics Engine (1:1 Tank Trouble Deterministic Simulation)
 * - Fixed timestep dt = 1/60s (100% deterministic & headless-capable)
 * - Smooth circle-vs-wall-AABB tank collision (zero corner snagging)
 * - Continuous swept ray-vs-AABB bullet ricochet (anti-tunneling, multi-bounce)
 * - Classic Tank Trouble rules: 5-bullet cap, 9s bullet lifetime, self-hit enabled,
 *   2.0s last-tank-standing grace period (mutual kills result in draw), 120s match timer
 * - Classic Tank Trouble Power-ups (toggleable, 100% deterministic):
 *   1. laser   : Multi-bounce instant lethal laser beam (with live aim-sight preview)
 *   2. gatling : 10-round rapid-fire high-velocity machine gun burst
 *   3. frag    : Bouncing frag shell that detonates into 12 ricocheting shrapnel shards
 *   4. homing  : Maze-navigating (BFS) homing missile that hunts the nearest alive tank
 *   5. mine    : Stealth proximity landmine (2 charges, arms after 1.2s, lethal to all)
 */
(function initPhysics(global) {
  'use strict';

  const POWERUP_TYPES = Object.freeze([
    { id: 'laser',   label: '激光', short: 'LSR', color: '#E11D48', charges: 1 },
    { id: 'gatling', label: '机枪', short: 'GAT', color: '#D97706', charges: 10 },
    { id: 'frag',    label: '破片', short: 'FRG', color: '#EA580C', charges: 1 },
    { id: 'homing',  label: '导弹', short: 'HOM', color: '#0284C7', charges: 1 },
    { id: 'mine',    label: '地雷', short: 'MNE', color: '#334155', charges: 2 }
  ]);

  const POWERUP_MAP = {};
  POWERUP_TYPES.forEach((p) => { POWERUP_MAP[p.id] = p; });

  const CONSTANTS = Object.freeze({
    dt: 1 / 60,
    tankRadius: 13.5,
    tankWidth: 28,
    tankHeight: 22,
    barrelLength: 21,
    tankSpeed: 138,        // px/s forward
    reverseSpeed: 96,      // px/s backward
    turnSpeed: 3.35,       // rad/s
    bulletSpeed: 245,      // px/s
    bulletRadius: 3.6,     // px
    bulletLifetime: 9.0,   // seconds
    selfHitGrace: 0.16,    // seconds before own unbounced bullet can kill shooter
    fireCooldown: 0.22,    // seconds between shots
    maxAmmo: 5,            // max simultaneous active normal bullets per tank
    matchDuration: 120.0,  // seconds (2:00.0)
    graceDuration: 2.0,    // seconds after <= 1 tank remains (classic Tank Trouble rule)
    // Power-up constants
    pickupRadius: 13.5,
    powerupFirstDelay: 3.5,
    powerupInterval: 6.2,
    laserMaxBounces: 2,
    laserMaxDist: 400,
    laserChargeTime: 0.38,
    gatlingCooldown: 0.065,
    gatlingSpeed: 290,
    fragSpeed: 205,
    fragFuseTime: 1.35,
    fragShrapnelCount: 12,
    homingSpeed: 132,
    homingArmTime: 1.15,
    homingTurnRate: 3.1,
    homingLifetime: 4.5,
    mineArmTime: 1.2,
    mineLifetime: 26.0,
    mineTriggerRadius: 24,
    mineBlastRadius: 32,
    // Stuck-in-place detection constants
    stuckRadius: 16,
    stuckThreshold: 4.5
  });

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function normalizeAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function rayVsAABB(ox, oy, dx, dy, minX, minY, maxX, maxY) {
    let tMin = 0;
    let tMax = 1;
    let nx = 0;
    let ny = 0;

    if (Math.abs(dx) < 1e-9) {
      if (ox < minX || ox > maxX) return null;
    } else {
      const invD = 1 / dx;
      let t1 = (minX - ox) * invD;
      let t2 = (maxX - ox) * invD;
      let s = -1;
      if (t1 > t2) {
        const tmp = t1; t1 = t2; t2 = tmp;
        s = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        nx = s;
        ny = 0;
      }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }

    if (Math.abs(dy) < 1e-9) {
      if (oy < minY || oy > maxY) return null;
    } else {
      const invD = 1 / dy;
      let t1 = (minY - oy) * invD;
      let t2 = (maxY - oy) * invD;
      let s = -1;
      if (t1 > t2) {
        const tmp = t1; t1 = t2; t2 = tmp;
        s = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        nx = 0;
        ny = s;
      }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }

    if (tMin < 0 || tMin > 1) return null;
    return { t: tMin, nx, ny };
  }

  function distSqPointToSegment(px, py, x1, y1, x2, y2) {
    const vx = x2 - x1;
    const vy = y2 - y1;
    const lenSq = vx * vx + vy * vy;
    if (lenSq < 1e-9) {
      const dx = px - x1;
      const dy = py - y1;
      return dx * dx + dy * dy;
    }
    const t = clamp(((px - x1) * vx + (py - y1) * vy) / lenSq, 0, 1);
    const cx = x1 + t * vx;
    const cy = y1 + t * vy;
    const dx = px - cx;
    const dy = py - cy;
    return dx * dx + dy * dy;
  }

  function resolveCircleAABB(tank, r, w) {
    const closestX = clamp(tank.x, w.minX, w.maxX);
    const closestY = clamp(tank.y, w.minY, w.maxY);
    const dx = tank.x - closestX;
    const dy = tank.y - closestY;
    const distSq = dx * dx + dy * dy;

    if (distSq >= r * r) return false;

    if (distSq > 1e-9) {
      const dist = Math.sqrt(distSq);
      const overlap = r - dist;
      tank.x += (dx / dist) * overlap;
      tank.y += (dy / dist) * overlap;
      return true;
    } else {
      const leftPen = tank.x - w.minX;
      const rightPen = w.maxX - tank.x;
      const topPen = tank.y - w.minY;
      const bottomPen = w.maxY - tank.y;
      const minPen = Math.min(leftPen, rightPen, topPen, bottomPen);
      if (minPen === leftPen) tank.x = w.minX - r;
      else if (minPen === rightPen) tank.x = w.maxX + r;
      else if (minPen === topPen) tank.y = w.minY - r;
      else tank.y = w.maxY + r;
      return true;
    }
  }

  function castRayAgainstWalls(walls, ox, oy, dx, dy, maxDist, pad) {
    const padR = pad || 0;
    const endDx = dx * maxDist;
    const endDy = dy * maxDist;
    let bestT = Infinity;
    let bestHit = null;

    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      const hit = rayVsAABB(
        ox, oy, endDx, endDy,
        w.minX - padR, w.minY - padR, w.maxX + padR, w.maxY + padR
      );
      if (hit && hit.t < bestT) {
        bestT = hit.t;
        bestHit = hit;
      }
    }
    if (!bestHit) return null;
    return {
      dist: bestHit.t * maxDist,
      x: ox + endDx * bestHit.t,
      y: oy + endDy * bestHit.t,
      nx: bestHit.nx,
      ny: bestHit.ny
    };
  }

  /**
   * Trace a multi-bounce laser path (used both for live aim sight preview and actual laser firing)
   */
  function traceLaserPath(walls, startX, startY, angle, maxBounces, maxDist) {
    const segments = [];
    let x = startX;
    let y = startY;
    let dx = Math.cos(angle);
    let dy = Math.sin(angle);
    let distLeft = maxDist;

    for (let b = 0; b <= maxBounces && distLeft > 1; b++) {
      const hit = castRayAgainstWalls(walls, x, y, dx, dy, distLeft, 1.5);
      if (hit) {
        segments.push({ x1: x, y1: y, x2: hit.x, y2: hit.y, bounce: b });
        distLeft -= hit.dist;
        x = hit.x + hit.nx * 0.25;
        y = hit.y + hit.ny * 0.25;
        if (hit.nx !== 0) dx = -dx;
        if (hit.ny !== 0) dy = -dy;
      } else {
        segments.push({ x1: x, y1: y, x2: x + dx * distLeft, y2: y + dy * distLeft, bounce: b });
        break;
      }
    }
    return segments;
  }

  /**
   * Lightweight BFS over maze grid to steer Homing Missiles around walls
   */
  function bfsMazeNextCell(maze, sr, sc, tr, tc) {
    if (sr === tr && sc === tc) return { r: tr, c: tc, steps: 0 };
    const { rows, cols, grid } = maze;
    const prev = Array.from({ length: rows }, () => Array(cols).fill(null));
    const q = [[sr, sc, 0]];
    prev[sr][sc] = [-1, -1];
    let head = 0;
    let foundSteps = Infinity;

    while (head < q.length) {
      const [r, c, d] = q[head++];
      if (r === tr && c === tc) {
        foundSteps = d;
        break;
      }
      const cell = grid[r][c];
      if (!cell.top && r > 0 && !prev[r - 1][c]) { prev[r - 1][c] = [r, c]; q.push([r - 1, c, d + 1]); }
      if (!cell.bottom && r < rows - 1 && !prev[r + 1][c]) { prev[r + 1][c] = [r, c]; q.push([r + 1, c, d + 1]); }
      if (!cell.left && c > 0 && !prev[r][c - 1]) { prev[r][c - 1] = [r, c]; q.push([r, c - 1, d + 1]); }
      if (!cell.right && c < cols - 1 && !prev[r][c + 1]) { prev[r][c + 1] = [r, c]; q.push([r, c + 1, d + 1]); }
    }
    if (!prev[tr][tc]) return { r: sr, c: sc, steps: Infinity };
    let cr = tr, cc = tc;
    while (prev[cr][cc][0] !== sr || prev[cr][cc][1] !== sc) {
      const p = prev[cr][cc];
      cr = p[0]; cc = p[1];
    }
    return { r: cr, c: cc, steps: foundSteps };
  }

  function createMatch(options) {
    const mapPreset = options.mapPreset || 'small';
    const seed = (options.seed >>> 0) || (Date.now() >>> 0);
    const matchDuration = options.matchDuration || CONSTANTS.matchDuration;
    const powerupsEnabled = options.powerupsEnabled !== undefined ? !!options.powerupsEnabled : true;
    const maze = global.TankArenaMaze.generate(mapPreset, seed);
    const participants = options.participants || [];
    const spawns = global.TankArenaMaze.pickSpawnPoints(maze, participants.length, seed);
    const simRng = global.TankArenaPRNG.create((seed ^ 0x4f1bbcdc) >>> 0);

    const maxPowerups = mapPreset === 'large' ? 5 : (mapPreset === 'medium' ? 4 : 3);

    const tanks = participants.map((p, idx) => {
      const sp = spawns[idx] || { x: maze.cellSize * 0.5, y: maze.cellSize * 0.5, angle: 0 };
      const maxHp = clamp(Math.round(Number(p.maxHp) || 1), 1, 4);
      return {
        id: p.id,
        name: p.name,
        color: p.color,
        isHuman: !!p.isHuman,
        controlScheme: p.controlScheme || null,
        bot: p.bot || null,
        x: sp.x,
        y: sp.y,
        vx: 0,
        vy: 0,
        angle: sp.angle,
        radius: CONSTANTS.tankRadius,
        hp: maxHp,
        maxHp,
        noSelfDamage: !!p.noSelfDamage,
        damageGrace: 0,
        hitFlash: 0,
        alive: true,
        cooldown: 0.35,
        weapon: null, // null | { type, charges }
        kills: 0,
        suicides: 0,
        shotsFired: 0,
        deathTick: -1,
        memory: {},
        lastError: null,
        errorCount: 0,
        totalThinkMs: 0,
        thinkTicks: 0,
        stuckAnchorX: sp.x,
        stuckAnchorY: sp.y,
        stuckTime: 0,
        isStuck: false,
        stuckCount: 0,
        lastAction: { throttle: 0, turn: 0, shoot: false }
      };
    });

    const tankById = Object.create(null);
    for (let i = 0; i < tanks.length; i++) {
      tankById[tanks[i].id] = tanks[i];
    }

    return {
      seed,
      simRng,
      mapPreset,
      powerupsEnabled,
      maxPowerups,
      powerupSpawnTimer: CONSTANTS.powerupFirstDelay,
      maze,
      tanks,
      tankById,
      bullets: [],
      powerups: [],
      mines: [],
      pendingLasers: [],
      effects: [],
      nextBulletId: 1,
      nextEntityId: 1,
      tick: 0,
      timeElapsed: 0,
      matchDuration,
      timeLeft: matchDuration,
      graceTimer: -1,
      finished: false,
      winnerId: null,
      isDraw: false,
      finishReason: '',
      events: [],
      headless: !!options.headless,
      arenaSnapshot: Object.freeze({
        width: maze.width,
        height: maze.height,
        cols: maze.cols,
        rows: maze.rows,
        cellSize: maze.cellSize,
        wallThickness: maze.wallThickness,
        walls: maze.walls.map((w) => Object.freeze({
          x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2,
          orientation: w.orientation,
          minX: w.minX, maxX: w.maxX, minY: w.minY, maxY: w.maxY
        })),
        grid: maze.grid
      })
    };
  }

  function countActiveNormalBullets(match, tankId) {
    let c = 0;
    for (let i = 0; i < match.bullets.length; i++) {
      const b = match.bullets[i];
      if (b.ownerId === tankId && b.kind === 'normal') c++;
    }
    return c;
  }

  function buildObservation(match, tank, sharedSnap) {
    const bulletCounts = sharedSnap ? sharedSnap.bulletCounts : null;
    const activeBullets = bulletCounts ? (bulletCounts[tank.id] || 0) : countActiveNormalBullets(match, tank.id);
    const enemies = [];
    for (let i = 0; i < match.tanks.length; i++) {
      const t = match.tanks[i];
      if (t.id === tank.id) continue;
      enemies.push({
        id: t.id,
        name: t.name,
        x: t.x,
        y: t.y,
        vx: t.vx,
        vy: t.vy,
        angle: t.angle,
        radius: t.radius,
        hp: t.hp,
        maxHp: t.maxHp,
        noSelfDamage: t.noSelfDamage,
        alive: t.alive,
        cooldown: t.cooldown,
        activeBullets: bulletCounts ? (bulletCounts[t.id] || 0) : countActiveNormalBullets(match, t.id),
        weapon: t.weapon ? { type: t.weapon.type, charges: t.weapon.charges } : null
      });
    }

    const bullets = sharedSnap ? sharedSnap.bullets.slice() : match.bullets.map((b) => ({
      id: b.id,
      ownerId: b.ownerId,
      kind: b.kind,
      x: b.x,
      y: b.y,
      vx: b.vx,
      vy: b.vy,
      radius: b.radius,
      age: b.age,
      maxAge: b.maxAge,
      timeLeft: Math.max(0, b.maxAge - b.age),
      bounces: b.bounces,
      canHitOwner: b.canHitOwner,
      locked: !!b.homingLocked,
      targetId: b.homingTargetId || null
    }));

    const powerups = sharedSnap ? sharedSnap.powerups.slice() : match.powerups.map((p) => ({
      id: p.id,
      type: p.type,
      x: p.x,
      y: p.y,
      radius: p.radius
    }));

    const mines = sharedSnap ? sharedSnap.mines.slice() : match.mines.map((m) => ({
      id: m.id,
      ownerId: m.ownerId,
      x: m.x,
      y: m.y,
      radius: m.radius,
      triggerRadius: CONSTANTS.mineTriggerRadius,
      armed: m.armed,
      age: m.age,
      timeLeft: Math.max(0, m.maxAge - m.age)
    }));

    return {
      tick: match.tick,
      dt: CONSTANTS.dt,
      timeElapsed: match.timeElapsed,
      timeLeft: match.timeLeft,
      powerupsEnabled: match.powerupsEnabled,
      arena: match.arenaSnapshot,
      constants: CONSTANTS,
      me: {
        id: tank.id,
        name: tank.name,
        x: tank.x,
        y: tank.y,
        vx: tank.vx,
        vy: tank.vy,
        angle: tank.angle,
        radius: tank.radius,
        barrelLength: CONSTANTS.barrelLength,
        hp: tank.hp,
        maxHp: tank.maxHp,
        noSelfDamage: tank.noSelfDamage,
        alive: tank.alive,
        cooldown: tank.cooldown,
        ammoLeft: Math.max(0, CONSTANTS.maxAmmo - activeBullets),
        maxAmmo: CONSTANTS.maxAmmo,
        activeBullets,
        weapon: tank.weapon ? { type: tank.weapon.type, charges: tank.weapon.charges } : null,
        kills: tank.kills
      },
      enemies,
      bullets,
      powerups,
      mines,
      memory: tank.memory
    };
  }

  function spawnEffect(match, type, x, y, color, extra) {
    if (match.headless) return;
    if (type === 'explosion') {
      match.effects.push({ type: 'ring', x, y, color, age: 0, maxAge: 0.45, maxRadius: (extra && extra.radius) || 34 });
      const count = (extra && extra.sparks) || 16;
      for (let i = 0; i < count; i++) {
        const a = (Math.PI * 2 * i) / count + (i % 3) * 0.14;
        const spd = 45 + (i % 5) * 30;
        match.effects.push({
          type: 'spark',
          x, y,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd,
          color: i % 3 === 0 ? '#111111' : color,
          size: 2.5 + (i % 3) * 1.3,
          age: 0,
          maxAge: 0.35 + (i % 4) * 0.08
        });
      }
    } else if (type === 'laser') {
      match.effects.push({
        type: 'laser',
        segments: extra.segments,
        color: color || '#E11D48',
        age: 0,
        maxAge: 0.32
      });
    } else if (type === 'pickup') {
      match.effects.push({ type: 'ring', x, y, color, age: 0, maxAge: 0.32, maxRadius: 24 });
    } else if (type === 'hit_armor') {
      match.effects.push({ type: 'ring', x, y, color: '#F59E0B', age: 0, maxAge: 0.28, maxRadius: 24 });
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI * 2 * i) / 8 + 0.2;
        const spd = 55 + (i % 3) * 28;
        match.effects.push({
          type: 'spark',
          x, y,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd,
          color: i % 2 === 0 ? '#FFFFFF' : (color || '#F59E0B'),
          size: 2.6,
          age: 0,
          maxAge: 0.24
        });
      }
    } else if (type === 'lock_ring') {
      match.effects.push({ type: 'ring', x, y, color: color || '#0284C7', age: 0, maxAge: 0.28, maxRadius: 18 });
    } else if (type === 'homing_smoke') {
      match.effects.push({
        type: 'homing_smoke',
        x, y,
        color: color || '#FFFFFF',
        locked: !!(extra && extra.locked),
        age: 0,
        maxAge: (extra && extra.maxAge) || 0.42,
        maxRadius: (extra && extra.radius) || 5.5
      });
    } else if (type === 'smoke') {
      match.effects.push({ type: 'bounce', x, y, color: color || '#94A3B8', age: 0, maxAge: 0.22, maxRadius: 5.5 });
    } else if (type === 'muzzle') {
      match.effects.push({ type: 'muzzle', x, y, color: color || '#333333', age: 0, maxAge: 0.09, maxRadius: 7 });
    } else if (type === 'bounce') {
      match.effects.push({ type: 'bounce', x, y, color: '#555555', age: 0, maxAge: 0.12, maxRadius: 5 });
    }
  }

  function damageTank(match, victim, killerId) {
    if (!victim || !victim.alive) return false;
    if (victim.noSelfDamage && killerId === victim.id) return false;
    if (victim.damageGrace > 0) return false;

    victim.hp = Math.max(0, (victim.hp || 1) - 1);
    if (victim.hp > 0) {
      victim.damageGrace = 0.25;
      victim.hitFlash = 0.26;
      match.events.push({
        type: 'tank_hit',
        victimId: victim.id,
        killerId,
        hp: victim.hp,
        maxHp: victim.maxHp,
        x: victim.x,
        y: victim.y
      });
      spawnEffect(match, 'hit_armor', victim.x, victim.y, victim.color);
      return false;
    }
    killTank(match, victim, killerId);
    return true;
  }

  function killTank(match, victim, killerId) {
    if (!victim.alive) return;
    victim.alive = false;
    victim.hp = 0;
    victim.deathTick = match.tick;
    victim.weapon = null;
    victim.isStuck = false;
    victim.stuckTime = 0;
    const killer = match.tankById ? match.tankById[killerId] : match.tanks.find((t) => t.id === killerId);
    if (killer) {
      if (killer.id === victim.id) killer.suicides++;
      else killer.kills++;
    }
    match.events.push({
      type: 'kill',
      victimId: victim.id,
      killerId,
      suicide: killerId === victim.id,
      x: victim.x,
      y: victim.y
    });
    spawnEffect(match, 'explosion', victim.x, victim.y, victim.color);
  }

  function detonateFragShell(match, b) {
    const count = CONSTANTS.fragShrapnelCount;
    const baseAngle = match.simRng.range(0, Math.PI * 2);
    for (let i = 0; i < count; i++) {
      const a = baseAngle + (Math.PI * 2 * i) / count;
      match.bullets.push({
        id: match.nextBulletId++,
        ownerId: b.ownerId,
        kind: 'shrapnel',
        x: b.x,
        y: b.y,
        vx: Math.cos(a) * 275,
        vy: Math.sin(a) * 275,
        radius: 2.6,
        age: 0,
        maxAge: 2.1,
        bounces: 0,
        canHitOwner: true
      });
    }
    match.events.push({ type: 'frag_burst', x: b.x, y: b.y });
    spawnEffect(match, 'explosion', b.x, b.y, '#EA580C', { radius: 26, sparks: 12 });
  }

  function detonateMine(match, mine) {
    match.events.push({ type: 'mine_blast', x: mine.x, y: mine.y });
    spawnEffect(match, 'explosion', mine.x, mine.y, '#DC2626', { radius: CONSTANTS.mineBlastRadius + 6, sparks: 18 });
    for (let i = 0; i < match.tanks.length; i++) {
      const t = match.tanks[i];
      if (!t.alive) continue;
      const d = Math.hypot(t.x - mine.x, t.y - mine.y);
      if (d <= CONSTANTS.mineBlastRadius + t.radius) {
        damageTank(match, t, mine.ownerId);
      }
    }
  }

  function spawnProjectileFromBarrel(match, tank, angle, speed, radius, lifetime, kind) {
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const hit = castRayAgainstWalls(match.maze.walls, tank.x, tank.y, dirX, dirY, CONSTANTS.barrelLength + 1, radius);

    let bx, by, bvx, bvy, initialBounces = 0;
    if (hit) {
      const safeDist = Math.max(0, hit.dist - 0.6);
      bx = tank.x + dirX * safeDist;
      by = tank.y + dirY * safeDist;
      let rdx = dirX;
      let rdy = dirY;
      if (hit.nx !== 0) rdx = -rdx;
      if (hit.ny !== 0) rdy = -rdy;
      bvx = rdx * speed;
      bvy = rdy * speed;
      initialBounces = 1;
    } else {
      bx = tank.x + dirX * CONSTANTS.barrelLength;
      by = tank.y + dirY * CONSTANTS.barrelLength;
      bvx = dirX * speed;
      bvy = dirY * speed;
    }

    const bullet = {
      id: match.nextBulletId++,
      ownerId: tank.id,
      kind,
      x: bx,
      y: by,
      vx: bvx,
      vy: bvy,
      radius,
      age: 0,
      maxAge: lifetime,
      bounces: initialBounces,
      canHitOwner: initialBounces > 0
    };
    match.bullets.push(bullet);
    return bullet;
  }

  function resolveLaserBeam(match, pl) {
    const owner = match.tankById ? match.tankById[pl.ownerId] : match.tanks.find((t) => t.id === pl.ownerId);
    // Cancel pending laser if the shooter was destroyed while charging
    if (!owner || !owner.alive) return;

    const segments = pl.segments;
    const hitIds = new Set();
    for (let s = 0; s < segments.length; s++) {
      const sg = segments[s];
      for (let i = 0; i < match.tanks.length; i++) {
        const t = match.tanks[i];
        if (!t.alive || hitIds.has(t.id)) continue;
        if (t.id === pl.ownerId && (t.noSelfDamage || (sg.bounce === 0 && !pl.reflectedAtMuzzle))) continue;
        const dSq = distSqPointToSegment(t.x, t.y, sg.x1, sg.y1, sg.x2, sg.y2);
        if (dSq <= (t.radius + 2.0) * (t.radius + 2.0)) {
          hitIds.add(t.id);
          damageTank(match, t, pl.ownerId);
        }
      }
    }
    // Also detonate mines hit by laser
    const remainingMines = [];
    for (let m = 0; m < match.mines.length; m++) {
      const mn = match.mines[m];
      let hitMine = false;
      for (let s = 0; s < segments.length; s++) {
        const sg = segments[s];
        if (distSqPointToSegment(mn.x, mn.y, sg.x1, sg.y1, sg.x2, sg.y2) <= (mn.radius + 3) * (mn.radius + 3)) {
          hitMine = true;
          break;
        }
      }
      if (hitMine) detonateMine(match, mn);
      else remainingMines.push(mn);
    }
    match.mines = remainingMines;

    spawnEffect(match, 'laser', pl.x, pl.y, '#E11D48', { segments });
    match.events.push({ type: 'laser', tankId: pl.ownerId, x: pl.x, y: pl.y });
  }

  function fireWeapon(match, tank) {
    if (!tank.alive || tank.cooldown > 0) return false;

    // Special Weapon Firing
    if (tank.weapon) {
      const wType = tank.weapon.type;

      if (wType === 'laser') {
        const dirX = Math.cos(tank.angle);
        const dirY = Math.sin(tank.angle);
        const muzzleHit = castRayAgainstWalls(match.maze.walls, tank.x, tank.y, dirX, dirY, CONSTANTS.barrelLength, 1.5);
        let sx = tank.x + dirX * CONSTANTS.barrelLength;
        let sy = tank.y + dirY * CONSTANTS.barrelLength;
        let startAng = tank.angle;
        let reflectedAtMuzzle = false;
        if (muzzleHit) {
          sx = tank.x + dirX * Math.max(0, muzzleHit.dist - 0.5);
          sy = tank.y + dirY * Math.max(0, muzzleHit.dist - 0.5);
          let rdx = dirX, rdy = dirY;
          if (muzzleHit.nx !== 0) rdx = -rdx;
          if (muzzleHit.ny !== 0) rdy = -rdy;
          startAng = Math.atan2(rdy, rdx);
          reflectedAtMuzzle = true;
        }

        const segments = traceLaserPath(match.maze.walls, sx, sy, startAng, CONSTANTS.laserMaxBounces, CONSTANTS.laserMaxDist);
        match.pendingLasers.push({
          ownerId: tank.id,
          x: sx,
          y: sy,
          segments,
          reflectedAtMuzzle,
          timer: CONSTANTS.laserChargeTime,
          maxTimer: CONSTANTS.laserChargeTime
        });
        match.events.push({ type: 'laser_charge', tankId: tank.id, x: sx, y: sy });
        tank.weapon = null;
        tank.cooldown = 0.45;
        tank.shotsFired++;
        return true;
      }

      if (wType === 'gatling') {
        const spread = match.simRng.range(-0.085, 0.085);
        const b = spawnProjectileFromBarrel(
          match, tank, tank.angle + spread,
          CONSTANTS.gatlingSpeed, 2.7, 3.6, 'gatling'
        );
        tank.weapon.charges--;
        if (tank.weapon.charges <= 0) tank.weapon = null;
        tank.cooldown = CONSTANTS.gatlingCooldown;
        tank.shotsFired++;
        match.events.push({ type: 'shoot', tankId: tank.id, x: b.x, y: b.y });
        spawnEffect(match, 'muzzle', b.x, b.y, '#D97706');
        return true;
      }

      if (wType === 'frag') {
        const b = spawnProjectileFromBarrel(
          match, tank, tank.angle,
          CONSTANTS.fragSpeed, 5.2, CONSTANTS.fragFuseTime, 'frag'
        );
        tank.weapon = null;
        tank.cooldown = 0.35;
        tank.shotsFired++;
        match.events.push({ type: 'shoot', tankId: tank.id, x: b.x, y: b.y });
        spawnEffect(match, 'muzzle', b.x, b.y, '#EA580C');
        return true;
      }

      if (wType === 'homing') {
        const b = spawnProjectileFromBarrel(
          match, tank, tank.angle,
          CONSTANTS.homingSpeed, 4.4, CONSTANTS.homingLifetime, 'homing'
        );
        b.homingLocked = false;
        b.homingTargetId = null;
        b.homingTargetColor = null;
        tank.weapon = null;
        tank.cooldown = 0.4;
        tank.shotsFired++;
        match.events.push({ type: 'missile', tankId: tank.id, x: b.x, y: b.y });
        spawnEffect(match, 'muzzle', b.x, b.y, '#94A3B8');
        return true;
      }

      if (wType === 'mine') {
        // Drop stealth proximity mine cleanly behind/under tank
        const mx = clamp(tank.x - Math.cos(tank.angle) * 6, 16, match.maze.width - 16);
        const my = clamp(tank.y - Math.sin(tank.angle) * 6, 16, match.maze.height - 16);
        match.mines.push({
          id: match.nextEntityId++,
          ownerId: tank.id,
          x: mx,
          y: my,
          radius: 9,
          age: 0,
          maxAge: CONSTANTS.mineLifetime,
          armed: false
        });
        tank.weapon.charges--;
        if (tank.weapon.charges <= 0) tank.weapon = null;
        tank.cooldown = 0.45;
        match.events.push({ type: 'mine_drop', tankId: tank.id, x: mx, y: my });
        return true;
      }
    }

    // Standard Classic Tank Trouble Bullet
    if (countActiveNormalBullets(match, tank.id) >= CONSTANTS.maxAmmo) return false;
    const b = spawnProjectileFromBarrel(
      match, tank, tank.angle,
      CONSTANTS.bulletSpeed, CONSTANTS.bulletRadius, CONSTANTS.bulletLifetime, 'normal'
    );
    tank.cooldown = CONSTANTS.fireCooldown;
    tank.shotsFired++;
    match.events.push({ type: 'shoot', tankId: tank.id, x: b.x, y: b.y });
    spawnEffect(match, 'muzzle', b.x, b.y, tank.color);
    return true;
  }

  function trySpawnPowerup(match) {
    if (!match.powerupsEnabled) return;
    if (match.powerups.length >= match.maxPowerups) return;

    const { cols, rows, cellSize } = match.maze;
    const candidates = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = (c + 0.5) * cellSize;
        const cy = (r + 0.5) * cellSize;
        let occupied = false;
        for (let i = 0; i < match.powerups.length; i++) {
          if (Math.hypot(match.powerups[i].x - cx, match.powerups[i].y - cy) < cellSize * 0.5) {
            occupied = true;
            break;
          }
        }
        if (occupied) continue;
        for (let i = 0; i < match.tanks.length; i++) {
          const t = match.tanks[i];
          if (t.alive && Math.hypot(t.x - cx, t.y - cy) < 55) {
            occupied = true;
            break;
          }
        }
        if (!occupied) candidates.push({ x: cx, y: cy });
      }
    }
    if (candidates.length === 0) return;
    const spot = candidates[match.simRng.int(0, candidates.length)];
    const def = POWERUP_TYPES[match.simRng.int(0, POWERUP_TYPES.length)];
    match.powerups.push({
      id: match.nextEntityId++,
      type: def.id,
      x: spot.x,
      y: spot.y,
      radius: CONSTANTS.pickupRadius,
      age: 0
    });
    spawnEffect(match, 'pickup', spot.x, spot.y, def.color);
  }

  function updateHomingSteering(match, b, dt) {
    const curAngle = Math.atan2(b.vy, b.vx);
    const tailX = b.x - Math.cos(curAngle) * 6;
    const tailY = b.y - Math.sin(curAngle) * 6;

    // Phase 1: Initial straight flight with crisp WHITE exhaust before lock-on
    if (b.age < CONSTANTS.homingArmTime) {
      b.homingLocked = false;
      b.homingTargetId = null;
      b.homingTargetColor = null;
      if (!match.headless && match.tick % 2 === 0) {
        spawnEffect(match, 'homing_smoke', tailX, tailY, '#FFFFFF', {
          locked: false,
          radius: 4.8,
          maxAge: 0.38
        });
      }
      return;
    }

    // Phase 2: Armed — locks onto the nearest alive tank (including shooter!) and exhaust turns target's color
    b.canHitOwner = true;

    const cs = match.maze.cellSize;
    const br = clamp(Math.floor(b.y / cs), 0, match.maze.rows - 1);
    const bc = clamp(Math.floor(b.x / cs), 0, match.maze.cols - 1);

    let bestTarget = null;
    let bestNext = null;

    // Keep tracking currently locked target as long as it remains alive
    if (b.homingTargetId) {
      const existing = match.tankById ? match.tankById[b.homingTargetId] : match.tanks.find((t) => t.id === b.homingTargetId);
      if (existing && existing.alive) {
        bestTarget = existing;
        const tr = clamp(Math.floor(existing.y / cs), 0, match.maze.rows - 1);
        const tc = clamp(Math.floor(existing.x / cs), 0, match.maze.cols - 1);
        bestNext = bfsMazeNextCell(match.maze, br, bc, tr, tc);
      }
    }

    // Otherwise acquire the nearest alive unit by maze BFS distance (any alive tank, including owner)
    if (!bestTarget) {
      let bestScore = Infinity;
      for (let i = 0; i < match.tanks.length; i++) {
        const t = match.tanks[i];
        if (!t.alive) continue;
        if (t.id === b.ownerId && t.noSelfDamage) continue;
        const tr = clamp(Math.floor(t.y / cs), 0, match.maze.rows - 1);
        const tc = clamp(Math.floor(t.x / cs), 0, match.maze.cols - 1);
        const step = bfsMazeNextCell(match.maze, br, bc, tr, tc);
        const score = step.steps * cs + Math.hypot(t.x - b.x, t.y - b.y) * 0.25;
        if (score < bestScore) {
          bestScore = score;
          bestTarget = t;
          bestNext = step;
        }
      }
    }

    if (!bestTarget) {
      if (!match.headless && match.tick % 2 === 0) {
        spawnEffect(match, 'homing_smoke', tailX, tailY, '#FFFFFF', {
          locked: false,
          radius: 4.8,
          maxAge: 0.38
        });
      }
      return;
    }

    const newlyLocked = !b.homingLocked || b.homingTargetId !== bestTarget.id;
    b.homingLocked = true;
    b.homingTargetId = bestTarget.id;
    b.homingTargetColor = bestTarget.color;

    if (newlyLocked) {
      match.events.push({ type: 'missile_lock', x: b.x, y: b.y, targetId: bestTarget.id });
      spawnEffect(match, 'lock_ring', b.x, b.y, bestTarget.color);
    }

    // Aim directly at tank if in same cell or clear LOS; else aim at next BFS cell center
    let aimX = bestTarget.x;
    let aimY = bestTarget.y;
    const dx = bestTarget.x - b.x;
    const dy = bestTarget.y - b.y;
    const dist = Math.hypot(dx, dy) || 1;
    const blocked = castRayAgainstWalls(match.maze.walls, b.x, b.y, dx / dist, dy / dist, dist, b.radius + 1);
    if (blocked && bestNext) {
      aimX = (bestNext.c + 0.5) * cs;
      aimY = (bestNext.r + 0.5) * cs;
    }

    const desiredAngle = Math.atan2(aimY - b.y, aimX - b.x);
    const diff = normalizeAngle(desiredAngle - curAngle);
    const maxTurn = CONSTANTS.homingTurnRate * dt;
    const nextAngle = curAngle + clamp(diff, -maxTurn, maxTurn);
    b.vx = Math.cos(nextAngle) * CONSTANTS.homingSpeed;
    b.vy = Math.sin(nextAngle) * CONSTANTS.homingSpeed;

    if (!match.headless && match.tick % 2 === 0) {
      spawnEffect(match, 'homing_smoke', tailX, tailY, bestTarget.color, {
        locked: true,
        radius: 5.4,
        maxAge: 0.44
      });
    }
  }

  function stepMatch(match, humanInputProvider) {
    if (match.finished) return match;

    const dt = CONSTANTS.dt;
    match.events = [];
    match.tick++;
    match.timeElapsed += dt;
    match.timeLeft = Math.max(0, match.matchDuration - match.timeElapsed);

    const walls = match.maze.walls;

    // 0. Spawn classic power-up crates periodically
    if (match.powerupsEnabled) {
      match.powerupSpawnTimer -= dt;
      if (match.powerupSpawnTimer <= 0) {
        trySpawnPowerup(match);
        match.powerupSpawnTimer = CONSTANTS.powerupInterval;
      }
      for (let i = 0; i < match.powerups.length; i++) {
        match.powerups[i].age += dt;
      }
    }

    // 1. Gather simultaneous actions (precompute shared read-only entity snapshots once per tick)
    const actions = new Array(match.tanks.length);
    let sharedSnap = null;
    for (let i = 0; i < match.tanks.length; i++) {
      const tank = match.tanks[i];
      if (!tank.alive) {
        actions[i] = { throttle: 0, turn: 0, shoot: false };
        continue;
      }

      if (tank.isHuman) {
        const inp = humanInputProvider ? humanInputProvider(tank) : null;
        actions[i] = {
          throttle: inp ? clamp(Number(inp.throttle) || 0, -1, 1) : 0,
          turn: inp ? clamp(Number(inp.turn) || 0, -1, 1) : 0,
          shoot: !!(inp && inp.shoot)
        };
      } else if (tank.bot && typeof tank.bot.decide === 'function') {
        if (!sharedSnap) {
          const bulletCounts = Object.create(null);
          const bulletsSnap = new Array(match.bullets.length);
          for (let bi = 0; bi < match.bullets.length; bi++) {
            const b = match.bullets[bi];
            if (b.kind === 'normal') {
              bulletCounts[b.ownerId] = (bulletCounts[b.ownerId] || 0) + 1;
            }
            bulletsSnap[bi] = {
              id: b.id,
              ownerId: b.ownerId,
              kind: b.kind,
              x: b.x,
              y: b.y,
              vx: b.vx,
              vy: b.vy,
              radius: b.radius,
              age: b.age,
              maxAge: b.maxAge,
              timeLeft: Math.max(0, b.maxAge - b.age),
              bounces: b.bounces,
              canHitOwner: b.canHitOwner,
              locked: !!b.homingLocked,
              targetId: b.homingTargetId || null
            };
          }
          const powerupsSnap = new Array(match.powerups.length);
          for (let pi = 0; pi < match.powerups.length; pi++) {
            const p = match.powerups[pi];
            powerupsSnap[pi] = { id: p.id, type: p.type, x: p.x, y: p.y, radius: p.radius };
          }
          const minesSnap = new Array(match.mines.length);
          for (let mi = 0; mi < match.mines.length; mi++) {
            const m = match.mines[mi];
            minesSnap[mi] = {
              id: m.id,
              ownerId: m.ownerId,
              x: m.x,
              y: m.y,
              radius: m.radius,
              triggerRadius: CONSTANTS.mineTriggerRadius,
              armed: m.armed,
              age: m.age,
              timeLeft: Math.max(0, m.maxAge - m.age)
            };
          }
          sharedSnap = { bulletCounts, bullets: bulletsSnap, powerups: powerupsSnap, mines: minesSnap };
        }
        const obs = buildObservation(match, tank, sharedSnap);
        actions[i] = global.TankArenaBots.safeInvoke(tank, obs);
      } else {
        actions[i] = { throttle: 0, turn: 0, shoot: false };
      }
      tank.lastAction = actions[i];
    }

    // 2. Move & rotate tanks + wall sliding
    for (let i = 0; i < match.tanks.length; i++) {
      const tank = match.tanks[i];
      if (!tank.alive) continue;

      const act = actions[i];
      if (tank.cooldown > 0) tank.cooldown = Math.max(0, tank.cooldown - dt);
      if (tank.damageGrace > 0) tank.damageGrace = Math.max(0, tank.damageGrace - dt);
      if (tank.hitFlash > 0) tank.hitFlash = Math.max(0, tank.hitFlash - dt);

      tank.angle = normalizeAngle(tank.angle + act.turn * CONSTANTS.turnSpeed * dt);

      const speed = act.throttle >= 0
        ? act.throttle * CONSTANTS.tankSpeed
        : act.throttle * CONSTANTS.reverseSpeed;

      const prevX = tank.x;
      const prevY = tank.y;
      tank.x += Math.cos(tank.angle) * speed * dt;
      tank.y += Math.sin(tank.angle) * speed * dt;

      for (let pass = 0; pass < 3; pass++) {
        let moved = false;
        for (let w = 0; w < walls.length; w++) {
          if (resolveCircleAABB(tank, tank.radius, walls[w])) moved = true;
        }
        if (!moved) break;
      }

      const pad = tank.radius + match.maze.wallThickness / 2;
      tank.x = clamp(tank.x, pad, match.maze.width - pad);
      tank.y = clamp(tank.y, pad, match.maze.height - pad);

      tank.vx = (tank.x - prevX) / dt;
      tank.vy = (tank.y - prevY) / dt;

      // Stuck-in-place detection for AI tanks
      if (!tank.isHuman) {
        const disp = Math.hypot(tank.x - tank.stuckAnchorX, tank.y - tank.stuckAnchorY);
        if (disp > CONSTANTS.stuckRadius) {
          tank.stuckAnchorX = tank.x;
          tank.stuckAnchorY = tank.y;
          tank.stuckTime = 0;
          tank.isStuck = false;
        } else {
          tank.stuckTime += dt;
          if (!tank.isStuck && tank.stuckTime >= CONSTANTS.stuckThreshold) {
            tank.isStuck = true;
            tank.stuckCount++;
            match.events.push({
              type: 'stuck',
              tankId: tank.id,
              name: tank.name,
              color: tank.color,
              x: tank.x,
              y: tank.y
            });
          }
        }
      }
    }

    // 3. Tank-vs-tank separation
    for (let i = 0; i < match.tanks.length; i++) {
      const a = match.tanks[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < match.tanks.length; j++) {
        const b = match.tanks[j];
        if (!b.alive) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distSq = dx * dx + dy * dy;
        const minDist = a.radius + b.radius;
        if (distSq < minDist * minDist) {
          const dist = Math.sqrt(distSq) || 0.001;
          const overlap = (minDist - dist) * 0.5;
          const nx = dx / dist;
          const ny = dy / dist;
          a.x -= nx * overlap;
          a.y -= ny * overlap;
          b.x += nx * overlap;
          b.y += ny * overlap;
          for (let w = 0; w < walls.length; w++) {
            resolveCircleAABB(a, a.radius, walls[w]);
            resolveCircleAABB(b, b.radius, walls[w]);
          }
        }
      }
    }

    // 3.5 Power-up crate pickups (classic rule: only tanks without a special weapon pick up crates)
    if (match.powerups.length > 0) {
      const remainingPickups = [];
      for (let p = 0; p < match.powerups.length; p++) {
        const item = match.powerups[p];
        let picked = false;
        for (let i = 0; i < match.tanks.length; i++) {
          const t = match.tanks[i];
          if (!t.alive || t.weapon !== null) continue;
          const d = Math.hypot(t.x - item.x, t.y - item.y);
          if (d <= t.radius + item.radius) {
            const def = POWERUP_MAP[item.type];
            t.weapon = { type: def.id, charges: def.charges };
            picked = true;
            match.events.push({ type: 'pickup', tankId: t.id, powerup: def.id, x: item.x, y: item.y });
            spawnEffect(match, 'pickup', item.x, item.y, def.color);
            break;
          }
        }
        if (!picked) remainingPickups.push(item);
      }
      match.powerups = remainingPickups;
    }

    // 4. Fire weapons / bullets
    for (let i = 0; i < match.tanks.length; i++) {
      const tank = match.tanks[i];
      if (tank.alive && actions[i].shoot) {
        fireWeapon(match, tank);
      }
    }

    // 4.2 Update charging pending lasers
    if (match.pendingLasers.length > 0) {
      const stillCharging = [];
      for (let i = 0; i < match.pendingLasers.length; i++) {
        const pl = match.pendingLasers[i];
        const owner = match.tankById ? match.tankById[pl.ownerId] : match.tanks.find((t) => t.id === pl.ownerId);
        if (!owner || !owner.alive) continue;
        pl.timer -= dt;
        if (pl.timer <= 0) {
          resolveLaserBeam(match, pl);
        } else {
          stillCharging.push(pl);
        }
      }
      match.pendingLasers = stillCharging;
    }

    // 4.5 Update Proximity Mines
    if (match.mines.length > 0) {
      const activeMines = [];
      for (let m = 0; m < match.mines.length; m++) {
        const mn = match.mines[m];
        mn.age += dt;
        if (mn.age >= mn.maxAge) continue;
        if (!mn.armed && mn.age >= CONSTANTS.mineArmTime) {
          mn.armed = true;
        }
        let triggered = false;
        if (mn.armed) {
          for (let i = 0; i < match.tanks.length; i++) {
            const t = match.tanks[i];
            if (!t.alive) continue;
            if (t.id === mn.ownerId && t.noSelfDamage) continue;
            if (Math.hypot(t.x - mn.x, t.y - mn.y) <= CONSTANTS.mineTriggerRadius) {
              triggered = true;
              break;
            }
          }
        }
        if (triggered) {
          detonateMine(match, mn);
        } else {
          activeMines.push(mn);
        }
      }
      match.mines = activeMines;
    }

    // 5. Move bullets / frag shells / homing missiles with continuous swept ricochet
    const survivingBullets = [];
    const fragBurstQueue = [];

    for (let i = 0; i < match.bullets.length; i++) {
      const b = match.bullets[i];
      b.age += dt;
      if (b.age >= b.maxAge) {
        if (b.kind === 'frag') fragBurstQueue.push(b);
        else if (b.kind === 'homing') {
          spawnEffect(match, 'homing_smoke', b.x, b.y, b.homingTargetColor || '#FFFFFF', {
            locked: !!b.homingLocked,
            radius: 9,
            maxAge: 0.3
          });
        }
        continue;
      }
      if (b.age >= CONSTANTS.selfHitGrace) b.canHitOwner = true;

      if (b.kind === 'homing') {
        updateHomingSteering(match, b, dt);
      }

      let rem = dt;
      let destroyed = false;

      for (let step = 0; step < 4 && rem > 1e-6 && !destroyed; step++) {
        const dx = b.vx * rem;
        const dy = b.vy * rem;

        let bestT = 1.0;
        let wallHit = null;
        for (let w = 0; w < walls.length; w++) {
          const wl = walls[w];
          const hit = rayVsAABB(
            b.x, b.y, dx, dy,
            wl.minX - b.radius, wl.minY - b.radius,
            wl.maxX + b.radius, wl.maxY + b.radius
          );
          if (hit && hit.t < bestT) {
            bestT = hit.t;
            wallHit = hit;
          }
        }

        const segEndX = b.x + dx * bestT;
        const segEndY = b.y + dy * bestT;

        // Check bullet segment vs alive tanks
        let hitTank = null;
        let hitTankDistSq = Infinity;
        for (let t = 0; t < match.tanks.length; t++) {
          const tank = match.tanks[t];
          if (!tank.alive) continue;
          if (tank.id === b.ownerId && (!b.canHitOwner || tank.noSelfDamage)) continue;
          const hitRad = tank.radius + b.radius - 1.0;
          const dSq = distSqPointToSegment(tank.x, tank.y, b.x, b.y, segEndX, segEndY);
          if (dSq <= hitRad * hitRad) {
            const distFromStart = (tank.x - b.x) * (tank.x - b.x) + (tank.y - b.y) * (tank.y - b.y);
            if (distFromStart < hitTankDistSq) {
              hitTankDistSq = distFromStart;
              hitTank = tank;
            }
          }
        }

        if (hitTank) {
          damageTank(match, hitTank, b.ownerId);
          if (b.kind === 'frag') {
            b.x = hitTank.x;
            b.y = hitTank.y;
            fragBurstQueue.push(b);
          }
          destroyed = true;
          break;
        }

        // Check bullet hitting armed mines
        if (match.mines.length > 0) {
          let hitMineIdx = -1;
          for (let m = 0; m < match.mines.length; m++) {
            const mn = match.mines[m];
            if (!mn.armed) continue;
            const rSum = mn.radius + b.radius;
            if (distSqPointToSegment(mn.x, mn.y, b.x, b.y, segEndX, segEndY) <= rSum * rSum) {
              hitMineIdx = m;
              break;
            }
          }
          if (hitMineIdx !== -1) {
            const mn = match.mines.splice(hitMineIdx, 1)[0];
            detonateMine(match, mn);
            destroyed = true;
            break;
          }
        }

        b.x = segEndX;
        b.y = segEndY;

        if (wallHit) {
          if (wallHit.nx !== 0) b.vx = -b.vx;
          if (wallHit.ny !== 0) b.vy = -b.vy;
          b.x += wallHit.nx * 0.05;
          b.y += wallHit.ny * 0.05;
          b.bounces++;
          b.canHitOwner = true;
          rem *= (1 - bestT);
          match.events.push({ type: 'bounce', x: b.x, y: b.y });
          spawnEffect(match, 'bounce', b.x, b.y, '#444444');

          // Frag bomb bursts on its 2nd wall bounce!
          if (b.kind === 'frag' && b.bounces >= 2) {
            fragBurstQueue.push(b);
            destroyed = true;
            break;
          }
        } else {
          rem = 0;
        }
      }

      if (!destroyed) {
        survivingBullets.push(b);
      }
    }

    match.bullets = survivingBullets;
    for (let i = 0; i < fragBurstQueue.length; i++) {
      detonateFragShell(match, fragBurstQueue[i]);
    }

    // 5.5 Bullet-vs-Homing-Missile interception (allows shooting down incoming missiles!)
    if (match.bullets.length > 1) {
      const deadIds = new Set();
      for (let i = 0; i < match.bullets.length; i++) {
        const m = match.bullets[i];
        if (m.kind !== 'homing' || m.age < 0.12 || deadIds.has(m.id)) continue;
        for (let j = 0; j < match.bullets.length; j++) {
          if (i === j) continue;
          const o = match.bullets[j];
          if (deadIds.has(o.id)) continue;
          if (o.ownerId === m.ownerId && m.age < 0.35) continue;
          const rSum = m.radius + o.radius + 2.0;
          const dx = m.x - o.x;
          const dy = m.y - o.y;
          if (dx * dx + dy * dy <= rSum * rSum) {
            deadIds.add(m.id);
            deadIds.add(o.id);
            spawnEffect(match, 'explosion', m.x, m.y, m.homingTargetColor || '#94A3B8', { radius: 18, sparks: 8 });
            match.events.push({ type: 'bounce', x: m.x, y: m.y });
            break;
          }
        }
      }
      if (deadIds.size > 0) {
        match.bullets = match.bullets.filter((b) => !deadIds.has(b.id));
      }
    }

    // 6. Update visual effects
    if (!match.headless && match.effects.length > 0) {
      const nextEffects = [];
      for (let i = 0; i < match.effects.length; i++) {
        const ef = match.effects[i];
        ef.age += dt;
        if (ef.age < ef.maxAge) {
          if (ef.type === 'spark') {
            ef.x += ef.vx * dt;
            ef.y += ef.vy * dt;
            ef.vx *= 0.94;
            ef.vy *= 0.94;
          }
          nextEffects.push(ef);
        }
      }
      match.effects = nextEffects;
    }

    // 7. Victory / grace window / timeout
    const aliveTanks = match.tanks.filter((t) => t.alive);
    if (aliveTanks.length <= 1) {
      if (match.graceTimer < 0) {
        match.graceTimer = CONSTANTS.graceDuration;
      } else {
        match.graceTimer -= dt;
        const finishNow =
          match.graceTimer <= 0 ||
          (aliveTanks.length === 0 && match.graceTimer <= CONSTANTS.graceDuration - 0.8) ||
          (aliveTanks.length === 1 && match.bullets.length === 0 && match.pendingLasers.length === 0 && match.graceTimer <= CONSTANTS.graceDuration - 0.6);
        if (finishNow) {
          match.finished = true;
          if (aliveTanks.length === 1) {
            match.winnerId = aliveTanks[0].id;
            match.isDraw = false;
            match.finishReason = 'last_standing';
          } else {
            match.winnerId = null;
            match.isDraw = true;
            match.finishReason = 'mutual_kill';
          }
          match.events.push({ type: 'match_end', winnerId: match.winnerId, isDraw: match.isDraw });
        }
      }
    } else if (match.timeLeft <= 0) {
      match.finished = true;
      match.winnerId = null;
      match.isDraw = true;
      match.finishReason = 'timeout';
      match.events.push({ type: 'match_end', winnerId: null, isDraw: true });
    }

    return match;
  }

  global.TankArenaEngine = {
    CONSTANTS,
    POWERUP_TYPES,
    POWERUP_MAP,
    createMatch,
    stepMatch,
    castRayAgainstWalls,
    traceLaserPath,
    rayVsAABB,
    normalizeAngle,
    clamp
  };
  global.__tankArenaInitPhysics = initPhysics;
})(typeof self !== 'undefined' ? self : window);
