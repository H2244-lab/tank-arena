/**
 * 1:1 Tank Arena HiDPI Canvas 2D Renderer (with Classic Tank Trouble Power-ups)
 * - Pure white arena floor & razor-sharp solid black maze walls
 * - Flat vector top-down tanks (hull, dark side treads, circular turret, barrel)
 * - Classic Tank Trouble Power-up Crates, Laser Sight & Beam, Gatling, Frag, Homing Missiles, Stealth Mines
 */
(function (global) {
  'use strict';

  function darkenHex(hex, amount) {
    const h = String(hex || '#333333').replace('#', '');
    if (h.length !== 6) return '#222222';
    const r = Math.max(0, Math.round(parseInt(h.slice(0, 2), 16) * (1 - amount)));
    const g = Math.max(0, Math.round(parseInt(h.slice(2, 4), 16) * (1 - amount)));
    const b = Math.max(0, Math.round(parseInt(h.slice(4, 6), 16) * (1 - amount)));
    return `rgb(${r},${g},${b})`;
  }

  function drawPowerupCrate(ctx, item, timeElapsed) {
    const def = global.TankArenaEngine.POWERUP_MAP[item.type] || { color: '#111111', short: '?' };
    const pulse = 1 + Math.sin(timeElapsed * 5.2 + item.id) * 0.055;
    const s = 12 * pulse;

    ctx.save();
    ctx.translate(item.x, item.y);

    // Subtle ground shadow
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.fillRect(-s + 1.5, -s + 2, s * 2, s * 2);

    // Crisp white tile with colored border
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = def.color;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.roundRect(-s, -s, s * 2, s * 2, 4);
    ctx.fill();
    ctx.stroke();

    // Inner classic vector icon
    ctx.strokeStyle = def.color;
    ctx.fillStyle = def.color;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (item.type === 'laser') {
      // Bouncing laser beam icon
      ctx.beginPath();
      ctx.moveTo(-7, 5);
      ctx.lineTo(0, -6);
      ctx.lineTo(7, 4);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -6, 2.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (item.type === 'gatling') {
      // Triple rapid-fire slugs
      for (let i = -1; i <= 1; i++) {
        ctx.fillRect(-6, i * 4.5 - 1.3, 12, 2.6);
      }
    } else if (item.type === 'frag') {
      // 8-ray starburst frag bomb
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI * 2 * i) / 8;
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * 7.5, Math.sin(a) * 7.5);
      }
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 3.6, 0, Math.PI * 2);
      ctx.fill();
    } else if (item.type === 'homing') {
      // Sleek missile arrow + crosshair ring
      ctx.beginPath();
      ctx.arc(0, 0, 6.8, 0, Math.PI * 2);
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(6, -6);
      ctx.lineTo(-1, -3);
      ctx.lineTo(3, 1);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-5, 5);
      ctx.lineTo(1, -1);
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (item.type === 'mine') {
      // Proximity mine with red LED core
      ctx.beginPath();
      ctx.arc(0, 0, 6.8, 0, Math.PI * 2);
      ctx.fillStyle = '#334155';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, 2.6, 0, Math.PI * 2);
      ctx.fillStyle = '#EF4444';
      ctx.fill();
    }

    ctx.restore();
  }

  function drawMine(ctx, mine, timeElapsed) {
    ctx.save();
    ctx.translate(mine.x, mine.y);

    if (!mine.armed) {
      // Arming phase: clearly visible with blinking red LED
      const blink = Math.sin(timeElapsed * 24) > 0;
      ctx.beginPath();
      ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
      ctx.fillStyle = '#334155';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#0F172A';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = blink ? '#EF4444' : '#991B1B';
      ctx.fill();
    } else {
      // Armed stealth mine (classic Tank Trouble low-visibility ring)
      ctx.beginPath();
      ctx.arc(0, 0, 8.5, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.28)';
      ctx.lineWidth = 1.3;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(0, 0, 2.1, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(220, 38, 38, 0.35)';
      ctx.fill();
    }
    ctx.restore();
  }

  function drawBullet(ctx, b, timeElapsed) {
    if (b.kind === 'homing') {
      const ang = Math.atan2(b.vy, b.vx);
      const locked = !!b.homingLocked;
      const accent = (locked && b.homingTargetColor) ? b.homingTargetColor : '#64748B';
      const flamePulse = 1 + Math.sin(timeElapsed * 42 + b.id) * 0.22;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(ang);
      // Thruster flame behind tail (white when un-locked, target-colored when locked!)
      ctx.beginPath();
      ctx.moveTo(-4, -2.5);
      ctx.lineTo(-9.5 * flamePulse, 0);
      ctx.lineTo(-4, 2.5);
      ctx.closePath();
      ctx.fillStyle = locked ? accent : '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = 1.1;
      ctx.strokeStyle = locked ? darkenHex(accent, 0.25) : '#94A3B8';
      ctx.stroke();

      // Missile fuselage
      ctx.beginPath();
      ctx.moveTo(8.2, 0);
      ctx.lineTo(-5, -4.2);
      ctx.lineTo(-3, 0);
      ctx.lineTo(-5, 4.2);
      ctx.closePath();
      ctx.fillStyle = '#1E293B';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = locked ? accent : '#475569';
      ctx.stroke();

      // Seeker nose cone (neutral silver-gray before lock, target's exact color when locked!)
      ctx.beginPath();
      ctx.arc(4.8, 0, 2.3, 0, Math.PI * 2);
      ctx.fillStyle = locked ? accent : '#E2E8F0';
      ctx.fill();
      ctx.restore();
      return;
    }

    if (b.kind === 'frag') {
      const pulse = 1 + Math.sin(timeElapsed * 28) * 0.14;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius * pulse, 0, Math.PI * 2);
      ctx.fillStyle = '#EA580C';
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#7C2D12';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(b.x, b.y, 2, 0, Math.PI * 2);
      ctx.fillStyle = '#FEF08A';
      ctx.fill();
      return;
    }

    if (b.kind === 'gatling') {
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
      ctx.fillStyle = '#B45309';
      ctx.fill();
      return;
    }

    if (b.kind === 'shrapnel') {
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
      ctx.fillStyle = '#9A3412';
      ctx.fill();
      return;
    }

    // Classic solid black bullet
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
    ctx.fillStyle = '#111111';
    ctx.fill();
  }

  function drawTankBody(ctx, x, y, angle, color, scale, weapon) {
    const s = scale || 1;
    const dark = darkenHex(color, 0.34);
    const tread = darkenHex(color, 0.48);
    const wDef = weapon && global.TankArenaEngine.POWERUP_MAP[weapon.type];

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(s, s);

    // Subtle ground shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.12)';
    ctx.fillRect(-13.5, -10.5, 29, 23);

    // Left & right tank treads
    ctx.fillStyle = tread;
    ctx.fillRect(-14, -12, 28, 4.5);
    ctx.fillRect(-14, 7.5, 28, 4.5);

    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    for (let tx = -11; tx <= 11; tx += 5.5) {
      ctx.fillRect(tx, -12, 1.5, 4.5);
      ctx.fillRect(tx, 7.5, 1.5, 4.5);
    }

    // Main tank hull
    ctx.fillStyle = color;
    ctx.strokeStyle = dark;
    ctx.lineWidth = 1.4;
    ctx.fillRect(-12, -8.5, 24, 17);
    ctx.strokeRect(-12, -8.5, 24, 17);

    // Rear engine accent
    ctx.fillStyle = dark;
    ctx.fillRect(-10.5, -5.5, 3.5, 11);

    // Weapon-specific barrel accent
    if (weapon && weapon.type === 'gatling') {
      // Triple rotary barrel look
      ctx.fillStyle = '#78350F';
      ctx.fillRect(2, -4.0, 20, 2.2);
      ctx.fillRect(2, -1.1, 21, 2.2);
      ctx.fillRect(2, 1.8, 20, 2.2);
    } else if (weapon && weapon.type === 'laser') {
      ctx.fillStyle = '#881337';
      ctx.fillRect(2, -2.6, 20, 5.2);
      ctx.fillStyle = '#FB7185';
      ctx.fillRect(3, -1.2, 18, 2.4);
    } else {
      ctx.fillStyle = dark;
      ctx.fillRect(2, -2.6, 19, 5.2);
      ctx.fillStyle = wDef ? wDef.color : color;
      ctx.fillRect(3, -1.6, 16.5, 3.2);
    }

    // Circular turret dome
    ctx.beginPath();
    ctx.arc(0, 0, 6.8, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = wDef ? 2.2 : 1.6;
    ctx.strokeStyle = wDef ? wDef.color : dark;
    ctx.stroke();

    // Inner hatch highlight
    ctx.beginPath();
    ctx.arc(-1.2, -1.2, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fill();

    ctx.restore();
  }

  function makeTankSVG(color, size) {
    const w = size || 26;
    const h = Math.round(w * 0.78);
    const dark = darkenHex(color, 0.34);
    const tread = darkenHex(color, 0.48);
    return `<svg width="${w}" height="${h}" viewBox="-16 -14 38 28" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <rect x="-14" y="-12" width="28" height="4.6" rx="1" fill="${tread}"/>
      <rect x="-14" y="7.4" width="28" height="4.6" rx="1" fill="${tread}"/>
      <rect x="-12" y="-8.5" width="24" height="17" rx="1.2" fill="${color}" stroke="${dark}" stroke-width="1.5"/>
      <rect x="2" y="-2.7" width="19" height="5.4" rx="1" fill="${dark}"/>
      <rect x="3" y="-1.6" width="16.5" height="3.2" fill="${color}"/>
      <circle cx="0" cy="0" r="6.8" fill="${color}" stroke="${dark}" stroke-width="1.6"/>
    </svg>`;
  }

  function renderMatch(canvas, match, options) {
    if (!canvas || !match) return;
    const opts = options || {};
    const maze = match.maze;
    const padding = 14;
    const logicalW = maze.width + padding * 2;
    const logicalH = maze.height + padding * 2;

    const dpr = Math.min(global.devicePixelRatio || 1, 2);
    const targetW = Math.round(logicalW * dpr);
    const targetH = Math.round(logicalH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);

    // Pure white crisp broadcast background
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, logicalW, logicalH);

    ctx.translate(padding, padding);

    if (opts.showDebug) {
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.045)';
      ctx.lineWidth = 1;
      for (let c = 1; c < maze.cols; c++) {
        ctx.beginPath();
        ctx.moveTo(c * maze.cellSize, 0);
        ctx.lineTo(c * maze.cellSize, maze.height);
        ctx.stroke();
      }
      for (let r = 1; r < maze.rows; r++) {
        ctx.beginPath();
        ctx.moveTo(0, r * maze.cellSize);
        ctx.lineTo(maze.width, r * maze.cellSize);
        ctx.stroke();
      }
    }

    // Draw Mines on floor
    for (let i = 0; i < match.mines.length; i++) {
      drawMine(ctx, match.mines[i], match.timeElapsed);
    }

    // Draw Power-up Crates on floor
    for (let i = 0; i < match.powerups.length; i++) {
      drawPowerupCrate(ctx, match.powerups[i], match.timeElapsed);
    }

    // Draw razor-sharp black maze walls
    ctx.fillStyle = '#141414';
    const walls = maze.walls;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      ctx.fillRect(w.minX, w.minY, w.maxX - w.minX, w.maxY - w.minY);
    }

    // Draw live Laser Sight preview for any alive tank holding Laser!
    const C = global.TankArenaEngine.CONSTANTS;
    for (let i = 0; i < match.tanks.length; i++) {
      const t = match.tanks[i];
      if (!t.alive || !t.weapon || t.weapon.type !== 'laser') continue;
      const sx = t.x + Math.cos(t.angle) * C.barrelLength;
      const sy = t.y + Math.sin(t.angle) * C.barrelLength;
      const segs = global.TankArenaEngine.traceLaserPath(walls, sx, sy, t.angle, C.laserMaxBounces, C.laserMaxDist);
      ctx.save();
      ctx.strokeStyle = 'rgba(225, 29, 72, 0.34)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      for (let s = 0; s < segs.length; s++) {
        ctx.moveTo(segs[s].x1, segs[s].y1);
        ctx.lineTo(segs[s].x2, segs[s].y2);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Draw locked charging Laser telegraph beams (gives targets a brief dodge window!)
    if (match.pendingLasers && match.pendingLasers.length > 0) {
      for (let i = 0; i < match.pendingLasers.length; i++) {
        const pl = match.pendingLasers[i];
        const prog = 1 - Math.max(0, pl.timer / pl.maxTimer);
        const blink = 0.55 + 0.45 * Math.sin(match.timeElapsed * 58);
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (let s = 0; s < pl.segments.length; s++) {
          ctx.moveTo(pl.segments[s].x1, pl.segments[s].y1);
          ctx.lineTo(pl.segments[s].x2, pl.segments[s].y2);
        }
        // Soft outer danger corridor
        ctx.strokeStyle = `rgba(225, 29, 72, ${(0.18 + prog * 0.25) * blink})`;
        ctx.lineWidth = 5.5 - prog * 1.5;
        ctx.stroke();
        // Sharp inner lock-on warning beam
        ctx.strokeStyle = `rgba(225, 29, 72, ${0.55 + prog * 0.4})`;
        ctx.lineWidth = 1.4 + prog * 1.2;
        ctx.setLineDash([7, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
        // Charging core flare at barrel origin
        ctx.beginPath();
        ctx.arc(pl.x, pl.y, 3 + prog * 4.5, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(251, 113, 133, ${0.6 + prog * 0.4})`;
        ctx.fill();
        ctx.restore();
      }
    }

    // Optional debug overlay
    if (opts.showDebug) {
      ctx.save();
      for (let i = 0; i < match.tanks.length; i++) {
        const t = match.tanks[i];
        if (!t.alive) continue;
        const dx = Math.cos(t.angle), dy = Math.sin(t.angle);
        const hit = global.TankArenaEngine.castRayAgainstWalls(walls, t.x, t.y, dx, dy, 320, 3.5);
        const ex = hit ? hit.x : t.x + dx * 320;
        const ey = hit ? hit.y : t.y + dy * 320;
        ctx.beginPath();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = t.color + '55';
        ctx.lineWidth = 1.25;
        ctx.moveTo(t.x, t.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Draw visual effects (explosions, laser beam flashes, rings, sparks)
    for (let i = 0; i < match.effects.length; i++) {
      const ef = match.effects[i];
      const p = ef.age / ef.maxAge;
      const alpha = Math.max(0, 1 - p);

      if (ef.type === 'laser') {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        // Outer glow
        ctx.beginPath();
        for (let s = 0; s < ef.segments.length; s++) {
          ctx.moveTo(ef.segments[s].x1, ef.segments[s].y1);
          ctx.lineTo(ef.segments[s].x2, ef.segments[s].y2);
        }
        ctx.strokeStyle = `rgba(225, 29, 72, ${alpha * 0.55})`;
        ctx.lineWidth = 8 * alpha + 1.5;
        ctx.stroke();
        // Hot inner core
        ctx.strokeStyle = `rgba(255, 241, 242, ${alpha})`;
        ctx.lineWidth = 2.6 * alpha + 0.6;
        ctx.stroke();
        ctx.restore();
      } else if (ef.type === 'ring') {
        ctx.beginPath();
        ctx.arc(ef.x, ef.y, 6 + ef.maxRadius * p, 0, Math.PI * 2);
        ctx.strokeStyle = ef.color;
        ctx.globalAlpha = alpha * 0.7;
        ctx.lineWidth = 3 * (1 - p);
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (ef.type === 'spark') {
        ctx.fillStyle = ef.color;
        ctx.globalAlpha = alpha;
        ctx.fillRect(ef.x - ef.size / 2, ef.y - ef.size / 2, ef.size, ef.size);
        ctx.globalAlpha = 1;
      } else if (ef.type === 'homing_smoke') {
        const rad = 2.6 + ef.maxRadius * p;
        ctx.save();
        if (!ef.locked) {
          // Classic Tank Trouble WHITE un-locked exhaust (crisp white puff with soft gray edge so it pops on white floor)
          ctx.beginPath();
          ctx.arc(ef.x, ef.y, rad + 1.1, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(203, 213, 225, ${alpha * 0.45})`;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(ef.x, ef.y, rad, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(255, 255, 255, ${alpha * 0.96})`;
          ctx.fill();
          ctx.lineWidth = 1.3;
          ctx.strokeStyle = `rgba(100, 116, 139, ${alpha * 0.58})`;
          ctx.stroke();
        } else {
          // Target-locked colored exhaust matching the hunted tank's color!
          ctx.beginPath();
          ctx.arc(ef.x, ef.y, rad, 0, Math.PI * 2);
          ctx.fillStyle = ef.color;
          ctx.globalAlpha = alpha * 0.72;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(ef.x, ef.y, rad * 0.48, 0, Math.PI * 2);
          ctx.fillStyle = '#FFFFFF';
          ctx.globalAlpha = alpha * 0.32;
          ctx.fill();
        }
        ctx.restore();
      } else if (ef.type === 'muzzle' || ef.type === 'bounce') {
        ctx.beginPath();
        ctx.arc(ef.x, ef.y, 1.5 + ef.maxRadius * p, 0, Math.PI * 2);
        ctx.fillStyle = ef.color;
        ctx.globalAlpha = alpha * 0.45;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    // Draw bullets & special projectiles
    for (let i = 0; i < match.bullets.length; i++) {
      drawBullet(ctx, match.bullets[i], match.timeElapsed);
    }

    // Draw alive tanks + floating colored name labels
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (let i = 0; i < match.tanks.length; i++) {
      const t = match.tanks[i];
      if (!t.alive) continue;

      if (t.damageGrace > 0) {
        ctx.save();
        ctx.globalAlpha = 0.65 + 0.35 * Math.sin(match.timeElapsed * 55);
        drawTankBody(ctx, t.x, t.y, t.angle, t.color, 1, t.weapon);
        ctx.restore();
      } else {
        drawTankBody(ctx, t.x, t.y, t.angle, t.color, 1, t.weapon);
      }

      // Brief golden/white armor hit flash ring when a multi-HP tank absorbs a hit
      if (t.hitFlash > 0) {
        const hpAlpha = Math.min(1, t.hitFlash / 0.26);
        ctx.save();
        ctx.beginPath();
        ctx.arc(t.x, t.y, t.radius + 4 + (1 - hpAlpha) * 6, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(245, 158, 11, ${hpAlpha * 0.9})`;
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.restore();
      }

      // Subtle shield ring accent for no-self-damage buffed tanks
      if (t.noSelfDamage && !t.isStuck) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(t.x, t.y, t.radius + 3.2, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(14, 165, 233, 0.38)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.restore();
      }

      // Pulsing stuck-in-place warning halo & badge on canvas
      if (t.isStuck) {
        const pulse = 0.5 + 0.5 * Math.sin(match.timeElapsed * 12);
        ctx.save();
        ctx.beginPath();
        ctx.arc(t.x, t.y, t.radius + 6 + pulse * 5, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(239, 68, 68, ${0.45 + pulse * 0.45})`;
        ctx.lineWidth = 2.4;
        ctx.setLineDash([5, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      if (t.isHuman) {
        ctx.beginPath();
        ctx.arc(t.x, t.y, t.radius + 5.5, 0, Math.PI * 2);
        ctx.strokeStyle = t.color + '66';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      const wDef = t.weapon && global.TankArenaEngine.POWERUP_MAP[t.weapon.type];
      const prefix = t.noSelfDamage ? '🛡 ' : '';
      const labelText = wDef
        ? `${prefix}${t.name} [${wDef.label}${t.weapon.charges > 1 ? '×' + t.weapon.charges : ''}]`
        : `${prefix}${t.name}`;

      const labelY = Math.max(15, t.y - 18);
      ctx.font = '700 12.2px "Inter", "Segoe UI", system-ui, sans-serif';
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.strokeText(labelText, t.x, labelY);
      ctx.fillStyle = t.color;
      ctx.fillText(labelText, t.x, labelY);

      // Segmented HP pips beneath tank when maxHp > 1
      if (t.maxHp > 1) {
        const pipW = 8;
        const pipH = 4.2;
        const gap = 2.2;
        const totalW = t.maxHp * pipW + (t.maxHp - 1) * gap;
        const startX = t.x - totalW / 2;
        const pipY = Math.min(maze.height - pipH - 3, t.y + 17.5);
        ctx.save();
        // Crisp white backdrop plate for readability over maze walls
        ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.beginPath();
        ctx.roundRect(startX - 2, pipY - 1.5, totalW + 4, pipH + 3, 3);
        ctx.fill();
        for (let h = 0; h < t.maxHp; h++) {
          const px = startX + h * (pipW + gap);
          ctx.fillStyle = h < t.hp ? (t.hp === 1 ? '#EF4444' : '#10B981') : '#E2E8F0';
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.45)';
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.roundRect(px, pipY, pipW, pipH, 1.5);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }

      if (t.isStuck) {
        const warnText = `⚠ 卡死 ${t.stuckTime.toFixed(1)}s`;
        ctx.save();
        ctx.font = '800 11px "Inter", "Segoe UI", system-ui, sans-serif';
        const tw = ctx.measureText(warnText).width;
        const bw = tw + 12;
        const bh = 18;
        const bx = Math.max(4, Math.min(maze.width - bw - 4, t.x - bw / 2));
        const by = labelY > 34 ? labelY - 33 : Math.min(maze.height - bh - 4, t.y + 20);
        ctx.fillStyle = '#FEF2F2';
        ctx.strokeStyle = '#EF4444';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#B91C1C';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(warnText, bx + bw / 2, by + bh / 2 + 0.5);
        ctx.restore();
      }
    }

    ctx.restore();
  }

  global.TankArenaRenderer = {
    renderMatch,
    makeTankSVG,
    drawTankBody
  };
})(window);
