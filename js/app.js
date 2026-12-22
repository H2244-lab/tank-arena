/**
 * TANK ARENA — Main Web Application Controller
 * Supports 3 complete modes on top of the exact same 1:1 deterministic engine:
 *   1. ai-arena     : Watch multi-AI battles (1x-8x) + Headless Batch Simulation + Replay
 *   2. human-vs-ai  : Human player vs 1-4 AI bots (including custom imported LLM algorithms)
 *   3. pvp          : Classic Tank Trouble 2P / 3P local keyboard multiplayer (+ optional AI fill)
 */
(function (global) {
  'use strict';

  const Engine = global.TankArenaEngine;
  const Bots = global.TankArenaBots;
  const Renderer = global.TankArenaRenderer;
  const AudioSFX = global.TankArenaAudio;
  const Maze = global.TankArenaMaze;

  // ==================== KEYBOARD MANAGER ====================
  const keysDown = new Set();
  const shootLatch = new Set();

  const CONTROL_SCHEMES = {
    wasd: {
      label: 'WASD + Space',
      up: ['KeyW'],
      down: ['KeyS'],
      left: ['KeyA'],
      right: ['KeyD'],
      shoot: ['Space', 'KeyQ', 'KeyF']
    },
    arrows: {
      label: '↑↓←→ + Enter/M',
      up: ['ArrowUp'],
      down: ['ArrowDown'],
      left: ['ArrowLeft'],
      right: ['ArrowRight'],
      shoot: ['Enter', 'KeyM', 'Slash', 'Numpad0']
    },
    ijkl: {
      label: 'IJKL + U/O',
      up: ['KeyI'],
      down: ['KeyK'],
      left: ['KeyJ'],
      right: ['KeyL'],
      shoot: ['KeyU', 'KeyO']
    }
  };

  function isEditableTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  function anyModalOpen() {
    return !!document.querySelector('.modal-backdrop.open');
  }

  window.addEventListener('keydown', (e) => {
    if (isEditableTarget(e.target) || anyModalOpen()) return;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    if (!keysDown.has(e.code)) {
      shootLatch.add(e.code);
    }
    keysDown.add(e.code);
  });

  window.addEventListener('keyup', (e) => {
    keysDown.delete(e.code);
  });

  window.addEventListener('blur', () => {
    keysDown.clear();
    shootLatch.clear();
  });

  function readHumanInput(tank) {
    const scheme = CONTROL_SCHEMES[tank.controlScheme || 'wasd'] || CONTROL_SCHEMES.wasd;
    const has = (codes) => codes.some((c) => keysDown.has(c));
    const hasLatched = (codes) => codes.some((c) => shootLatch.has(c));

    let throttle = 0;
    if (has(scheme.up)) throttle += 1;
    if (has(scheme.down)) throttle -= 1;

    let turn = 0;
    if (has(scheme.right)) turn += 1;
    if (has(scheme.left)) turn -= 1;

    const shoot = has(scheme.shoot) || hasLatched(scheme.shoot);
    if (shoot) {
      scheme.shoot.forEach((c) => shootLatch.delete(c));
    }
    return { throttle, turn, shoot };
  }

  // ==================== APP STATE ====================
  Bots.loadCustomBots();

  const BUFF_STORAGE_KEY = 'tank_arena_bot_buffs_v1';

  function loadBotBuffs() {
    try {
      const raw = global.localStorage.getItem(BUFF_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveBotBuffs(map) {
    try {
      global.localStorage.setItem(BUFF_STORAGE_KEY, JSON.stringify(map));
    } catch (_) {
      // ignore storage errors
    }
  }

  function normalizeBuff(raw) {
    const hp = Math.max(1, Math.min(4, Math.round(Number(raw && raw.maxHp) || 1)));
    return { maxHp: hp, noSelfDamage: !!(raw && raw.noSelfDamage) };
  }

  function getBotBuff(id) {
    return normalizeBuff(state.botBuffs[id]);
  }

  function setBotBuff(id, patch) {
    const cur = getBotBuff(id);
    const next = normalizeBuff({ ...cur, ...patch });
    if (next.maxHp === 1 && !next.noSelfDamage) {
      delete state.botBuffs[id];
    } else {
      state.botBuffs[id] = next;
    }
    saveBotBuffs(state.botBuffs);
    return next;
  }

  function formatBuffSummary(buff) {
    const parts = [];
    if (buff.maxHp > 1) parts.push(`${buff.maxHp}血`);
    if (buff.noSelfDamage) parts.push('免自伤');
    return parts.join('·');
  }

  const state = {
    mode: 'ai-arena', // 'ai-arena' | 'human-vs-ai' | 'pvp'
    mapPreset: 'small',
    seasonName: 'SEASON 1',
    targetGames: 100,
    speed: 1,
    paused: false,
    showDebug: false,
    powerupsEnabled: true,
    botBuffs: loadBotBuffs(),
    expandedBuffBotId: null,

    aiRosterIds: Bots.getAll().map((b) => b.id),
    humanVsAi: {
      humanName: 'Player 1',
      humanColor: '#111827',
      humanScheme: 'wasd',
      botIds: Bots.getAll().slice(0, 2).map((b) => b.id)
    },
    needsBots: false,
    pvp: {
      playerCount: 2,
      players: [
        { id: 'human_p1', name: 'P1', color: '#D93829', scheme: 'wasd' },
        { id: 'human_p2', name: 'P2', color: '#1F78D1', scheme: 'arrows' },
        { id: 'human_p3', name: 'P3', color: '#2E9B47', scheme: 'ijkl' }
      ],
      aiBotIds: []
    },

    match: null,
    roundBannerTimer: 0,
    roundCounted: false,
    seedCounter: ((Date.now() & 0xffffff) ^ 0x5a17c3) >>> 0,

    stats: {
      gamesPlayed: 0,
      draws: 0,
      entries: {} // id -> { id, name, color, wins, kills, suicides }
    },
    history: [], // recent matches for deterministic replay

    replay: {
      active: false,
      gameNumber: 0,
      seed: 0,
      mapPreset: 'small',
      powerupsEnabled: true,
      participants: null
    },

    batch: {
      running: false,
      cancel: false,
      done: 0,
      total: 0,
      startMs: 0,
      workerCount: 1,
      workers: [],
      blobUrl: null,
      fallbackTimer: null,
      lastUiUpdateMs: 0
    },

    selectedNewBotColor: Bots.PALETTE[Bots.getAll().length % Bots.PALETTE.length],
    editingColorBotId: null
  };

  // ==================== DOM REFERENCES ====================
  const $ = (id) => document.getElementById(id);
  const canvas = $('arenaCanvas');
  const broadcastMeta = $('broadcastMeta');
  const elapsedClock = $('elapsedClock');
  const tankStatusList = $('tankStatusList');
  const timeLeftValue = $('timeLeftValue');
  const scoreboardTitle = $('scoreboardTitle');
  const scoreboardGames = $('scoreboardGames');
  const scoreboardDraws = $('scoreboardDraws');
  const scoreboardItems = $('scoreboardItems');
  const canvasBanner = $('canvasBanner');
  const bannerDot = $('bannerDot');
  const bannerText = $('bannerText');
  const humanControlsHint = $('humanControlsHint');
  const replayBadge = $('replayBadge');
  const replaySeedLabel = $('replaySeedLabel');
  const emptyArenaOverlay = $('emptyArenaOverlay');
  const emptyArenaTitle = $('emptyArenaTitle');
  const emptyArenaDesc = $('emptyArenaDesc');
  const toastEl = $('toast');

  let toastTimer = null;
  function showToast(msg, variant) {
    toastEl.textContent = msg;
    toastEl.classList.toggle('toast-warn', variant === 'warn');
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), variant === 'warn' ? 3200 : 2400);
  }

  function formatTime(sec) {
    const s = Math.max(0, sec);
    const m = Math.floor(s / 60);
    const r = s - m * 60;
    const whole = Math.floor(r);
    const tenth = Math.floor((r - whole) * 10);
    return `${m}:${String(whole).padStart(2, '0')}.${tenth}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ==================== PARTICIPANTS & SCORES ====================
  function buildCurrentParticipants() {
    const allBots = Bots.getAll();

    if (state.mode === 'ai-arena') {
      let ids = state.aiRosterIds.filter((id) => !!Bots.getById(id));
      if (ids.length === 0 && allBots.length > 0) {
        ids = allBots.map((b) => b.id);
        state.aiRosterIds = ids;
      }
      return ids.map((id) => {
        const b = Bots.getById(id);
        const buff = getBotBuff(id);
        return {
          id: b.id,
          name: b.name,
          color: b.color,
          isHuman: false,
          maxHp: buff.maxHp,
          noSelfDamage: buff.noSelfDamage,
          bot: b
        };
      });
    }

    if (state.mode === 'human-vs-ai') {
      const list = [
        {
          id: 'human_p1',
          name: state.humanVsAi.humanName || 'Player 1',
          color: state.humanVsAi.humanColor || '#111827',
          isHuman: true,
          controlScheme: state.humanVsAi.humanScheme || 'wasd',
          maxHp: 1,
          noSelfDamage: false,
          bot: null
        }
      ];
      let botIds = state.humanVsAi.botIds.filter((id) => !!Bots.getById(id));
      if (botIds.length === 0 && allBots.length > 0) {
        botIds = [allBots[0].id];
        state.humanVsAi.botIds = botIds;
      }
      botIds.forEach((id) => {
        const b = Bots.getById(id);
        const buff = getBotBuff(id);
        list.push({
          id: b.id,
          name: b.name,
          color: b.color,
          isHuman: false,
          maxHp: buff.maxHp,
          noSelfDamage: buff.noSelfDamage,
          bot: b
        });
      });
      return list;
    }

    // pvp
    const list = [];
    for (let i = 0; i < state.pvp.playerCount; i++) {
      const p = state.pvp.players[i];
      list.push({
        id: p.id,
        name: p.name,
        color: p.color,
        isHuman: true,
        controlScheme: p.scheme,
        maxHp: 1,
        noSelfDamage: false,
        bot: null
      });
    }
    state.pvp.aiBotIds.filter((id) => !!Bots.getById(id)).forEach((id) => {
      const b = Bots.getById(id);
      const buff = getBotBuff(id);
      list.push({
        id: b.id,
        name: b.name,
        color: b.color,
        isHuman: false,
        maxHp: buff.maxHp,
        noSelfDamage: buff.noSelfDamage,
        bot: b
      });
    });
    return list;
  }

  function checkEmptyBotRequirement(participants) {
    if (state.replay.active) return null;
    if (state.mode === 'ai-arena' && participants.length < 2) {
      if (participants.length === 0) {
        return {
          title: '当前暂无已接入的 AI 算法',
          desc: '内置示例 AI 已全部清空。请先点击「复制 AI 提示词」发给 GPT / Claude / Gemini / DeepSeek 等大模型，再点击「+ 接入 AI 算法」粘贴代码（至少 2 个 AI 即可开战）。'
        };
      }
      return {
        title: `已接入 1 个 AI（${participants[0].name}），还差 1 个即可开战`,
        desc: '请继续点击「+ 接入 AI 算法」添加至少 1 个对手，或切换至「人机对战」直接与它单挑！'
      };
    }
    if (state.mode === 'human-vs-ai' && participants.filter((p) => !p.isHuman).length < 1) {
      return {
        title: '当前暂无 AI 对手',
        desc: '请先点击「+ 接入 AI 算法」添加至少 1 个 AI 对手，或直接切换至顶部「真人对战」模式开始本地双人/三人对决。'
      };
    }
    return null;
  }

  function resetStatsForParticipants(participants) {
    state.stats = {
      gamesPlayed: 0,
      draws: 0,
      entries: {}
    };
    state.history = [];
    participants.forEach((p) => {
      state.stats.entries[p.id] = {
        id: p.id,
        name: p.name,
        color: p.color,
        wins: 0,
        kills: 0,
        suicides: 0
      };
    });
  }

  function ensureStatsEntry(tank) {
    if (!state.stats.entries[tank.id]) {
      state.stats.entries[tank.id] = {
        id: tank.id,
        name: tank.name,
        color: tank.color,
        wins: 0,
        kills: 0,
        suicides: 0
      };
    }
    return state.stats.entries[tank.id];
  }

  function recordCompletedMatch(match, participantsForReplay) {
    state.stats.gamesPlayed++;
    if (match.isDraw || !match.winnerId) {
      state.stats.draws++;
    } else {
      const winnerTank = match.tanks.find((t) => t.id === match.winnerId);
      if (winnerTank) {
        ensureStatsEntry(winnerTank).wins++;
      }
    }

    let totalKills = 0;
    match.tanks.forEach((t) => {
      const e = ensureStatsEntry(t);
      e.kills += t.kills;
      e.suicides += t.suicides;
      totalKills += t.kills;
    });

    const winnerTank = match.winnerId ? match.tanks.find((t) => t.id === match.winnerId) : null;
    state.history.unshift({
      gameNumber: state.stats.gamesPlayed,
      seed: match.seed,
      mapPreset: match.mapPreset,
      powerupsEnabled: match.powerupsEnabled,
      winnerId: match.winnerId,
      winnerName: winnerTank ? winnerTank.name : 'DRAW',
      winnerColor: winnerTank ? winnerTank.color : '#6b7280',
      isDraw: match.isDraw,
      duration: match.timeElapsed,
      totalKills,
      participants: participantsForReplay
    });
    if (state.history.length > 600) state.history.pop();
  }

  function nextSeed() {
    state.seedCounter = (Math.imul(state.seedCounter, 1664525) + 1013904223) >>> 0;
    return state.seedCounter || 1;
  }

  // ==================== MATCH LIFECYCLE ====================
  function startNewRound(customSeed) {
    hideBanner();
    const participants = state.replay.active ? state.replay.participants : buildCurrentParticipants();
    const preset = state.replay.active ? state.replay.mapPreset : state.mapPreset;
    const puOn = state.replay.active ? state.replay.powerupsEnabled : state.powerupsEnabled;
    const seed = customSeed !== undefined ? customSeed : nextSeed();
    const emptyNotice = checkEmptyBotRequirement(participants);
    state.needsBots = !!emptyNotice;

    state.match = Engine.createMatch({
      mapPreset: preset,
      seed,
      participants: state.needsBots ? [] : participants,
      powerupsEnabled: puOn,
      headless: false
    });
    state.roundCounted = false;
    state.roundBannerTimer = 0;

    if (emptyNotice) {
      emptyArenaTitle.textContent = emptyNotice.title;
      emptyArenaDesc.textContent = emptyNotice.desc;
      emptyArenaOverlay.classList.add('visible');
    } else {
      emptyArenaOverlay.classList.remove('visible');
    }

    if (!state.replay.active && !state.needsBots) {
      participants.forEach((p) => ensureStatsEntry(p));
    }

    updateModeChrome();
    renderAllUI();
    Renderer.renderMatch(canvas, state.match, { showDebug: state.showDebug });
  }

  function showBanner(text, color) {
    bannerText.textContent = text;
    bannerDot.style.background = color || '#ffffff';
    canvasBanner.classList.add('visible');
  }

  function hideBanner() {
    canvasBanner.classList.remove('visible');
  }

  // ==================== UI RENDERING ====================
  function updateModeChrome() {
    document.querySelectorAll('.mode-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.mode);
    });

    const isAiOnly = state.mode === 'ai-arena';
    $('speedSection').style.display = isAiOnly ? 'flex' : 'none';
    $('batchSection').style.display = isAiOnly ? 'flex' : 'none';
    if (!isAiOnly) {
      setSpeed(1);
    }

    // Human keyboard hints overlay
    const humans = (state.match ? state.match.tanks : []).filter((t) => t.isHuman);
    if (humans.length > 0 && !state.replay.active) {
      humanControlsHint.innerHTML = humans.map((h) => {
        const sc = CONTROL_SCHEMES[h.controlScheme || 'wasd'];
        return `<span><strong style="color:${h.color}">${escapeHtml(h.name)}</strong>: <span class="keycap">${sc.label}</span></span>`;
      }).join('<span style="color:#cbd5e1;">|</span>');
      humanControlsHint.classList.add('visible');
    } else {
      humanControlsHint.classList.remove('visible');
    }

    replayBadge.classList.toggle('visible', state.replay.active);
    if (state.replay.active) {
      replaySeedLabel.textContent = `Game #${state.replay.gameNumber} (Seed ${state.replay.seed})`;
    }
  }

  function renderTopMeta() {
    const presetLabel = (Maze.PRESETS[state.mapPreset] || Maze.PRESETS.small).id.toUpperCase() + ' MAP';
    if (state.replay.active) {
      broadcastMeta.innerHTML = `REPLAY <span class="meta-sub">${presetLabel}</span> Game #${state.replay.gameNumber} <span class="meta-sub">seed ${state.replay.seed}</span>`;
    } else if (state.mode === 'ai-arena') {
      const gameNum = state.stats.gamesPlayed + (state.match && !state.match.finished ? 1 : 0);
      broadcastMeta.innerHTML = `${escapeHtml(state.seasonName)} <span class="meta-sub">${presetLabel} EXHIBITION</span> free-for-all <span class="meta-sub">game ${gameNum}/${state.targetGames}</span>`;
    } else if (state.mode === 'human-vs-ai') {
      broadcastMeta.innerHTML = `HUMAN VS AI <span class="meta-sub">${presetLabel}</span> Round ${state.stats.gamesPlayed + 1}`;
    } else {
      broadcastMeta.innerHTML = `LOCAL PVP <span class="meta-sub">${presetLabel}</span> Round ${state.stats.gamesPlayed + 1}`;
    }
  }

  function renderSidebarTanks() {
    if (!state.match) return;
    if (state.match.tanks.length === 0) {
      tankStatusList.innerHTML = `<div style="font-size:12px;color:#8c95a6;padding:10px 4px;text-align:center;">等待接入 AI 算法...</div>`;
      return;
    }
    const html = state.match.tanks.map((t) => {
      const killBadge = t.kills > 0 ? `K${t.kills}` : '';
      const humanTag = t.isHuman ? `<span class="tank-row-tag">真人</span>` : '';
      const hpTag = t.alive && t.maxHp > 1
        ? `<span class="tank-hp-pill ${t.hp === 1 ? 'low' : ''}" title="剩余血量 ${t.hp}/${t.maxHp}">❤${t.hp}/${t.maxHp}</span>`
        : '';
      const shieldTag = t.noSelfDamage
        ? `<span class="tank-shield-pill" title="不会被自己的子弹/道具误伤">免自伤</span>`
        : '';
      const wDef = t.alive && t.weapon ? Engine.POWERUP_MAP[t.weapon.type] : null;
      const weaponTag = wDef
        ? `<span class="tank-weapon-pill" style="background:${wDef.color}">${wDef.label}${t.weapon.charges > 1 ? '×' + t.weapon.charges : ''}</span>`
        : '';
      const stuckTag = t.alive && t.isStuck
        ? `<span class="tank-stuck-pill" title="已卡死 ${t.stuckTime.toFixed(1)} 秒">⚠ 卡死</span>`
        : '';
      const errTag = t.errorCount > 0 ? `<span class="tank-row-tag" style="background:#fee2e2;color:#b91c1c;" title="${escapeHtml(t.lastError)}">ERR</span>` : '';
      return `
        <div class="tank-row ${t.alive ? '' : 'is-out'}">
          <div class="tank-row-icon">${Renderer.makeTankSVG(t.color, 26)}</div>
          <div class="tank-row-name" style="color:${t.color}"><span class="tank-row-name-text">${escapeHtml(t.name)}</span>${humanTag}${hpTag}${shieldTag}${weaponTag}${stuckTag}${errTag}</div>
          <div class="tank-row-kills">${killBadge}</div>
          <div class="tank-row-state ${t.alive ? 'alive' : 'out'}">${t.alive ? 'ALIVE' : 'OUT'}</div>
        </div>
      `;
    }).join('');
    tankStatusList.innerHTML = html;
  }

  function renderScoreboard() {
    const titleMap = {
      'ai-arena': 'EXHIBITION WINS',
      'human-vs-ai': 'HUMAN VS AI WINS',
      'pvp': 'LOCAL PVP WINS'
    };
    scoreboardTitle.textContent = titleMap[state.mode] || 'WINS';
    scoreboardGames.textContent = `GAMES = ${state.stats.gamesPlayed}`;
    scoreboardDraws.textContent = `DRAWS = ${state.stats.draws}`;

    const participants = state.replay.active ? state.replay.participants : buildCurrentParticipants();
    if (participants.length === 0) {
      scoreboardItems.innerHTML = `<div style="font-size:13px;color:#8c95a6;">尚未添加参赛 AI 算法 · 点击右上角「+ AI 算法库」接入</div>`;
      return;
    }
    const g = Math.max(1, state.stats.gamesPlayed);
    const html = participants.map((p) => {
      const entry = state.stats.entries[p.id] || { wins: 0, kills: 0, suicides: 0 };
      const pct = state.stats.gamesPlayed > 0 ? ((entry.wins / g) * 100).toFixed(1) : '0.0';
      const buffText = formatBuffSummary({ maxHp: p.maxHp || 1, noSelfDamage: !!p.noSelfDamage });
      return `
        <div class="score-card">
          <div class="score-card-left">
            ${Renderer.makeTankSVG(p.color, 34)}
            <div class="score-card-name" style="color:${p.color}">${escapeHtml(p.name)}</div>
            ${buffText ? `<div class="score-card-buff">⚡ ${buffText}</div>` : ''}
          </div>
          <div class="score-card-right">
            <div class="score-card-wins">${entry.wins}</div>
            <div class="score-card-sub">${pct}% · ${entry.kills}K</div>
          </div>
        </div>
      `;
    }).join('');
    scoreboardItems.innerHTML = html;
  }

  function renderClocks() {
    if (!state.match) return;
    elapsedClock.textContent = formatTime(state.match.timeElapsed);
    timeLeftValue.textContent = formatTime(state.match.timeLeft);
    timeLeftValue.classList.toggle('urgent', state.match.timeLeft <= 15);
  }

  function renderAllUI() {
    renderTopMeta();
    renderSidebarTanks();
    renderScoreboard();
    renderClocks();
  }

  // ==================== MAIN ANIMATION LOOP ====================
  let lastFrameTime = performance.now();
  let accumulator = 0;
  let lastTankStateHash = '';

  function tickLoop(now) {
    requestAnimationFrame(tickLoop);

    const frameSec = Math.min(0.1, (now - lastFrameTime) / 1000);
    lastFrameTime = now;

    if (!state.match || state.needsBots || state.paused || state.batch.running || anyModalOpen()) {
      return;
    }

    if (state.match.finished) {
      state.roundBannerTimer -= frameSec;
      if (state.roundBannerTimer <= 0) {
        if (state.replay.active) {
          // Loop replay cleanly or stop at end
          state.paused = true;
          $('btnPlayPause').textContent = '继续';
          showBanner('回放结束 · 可点击下一局重播', '#6b7280');
        } else {
          startNewRound();
        }
      }
      return;
    }

    const effectiveSpeed = state.mode === 'ai-arena' && !state.replay.active ? state.speed : 1;
    accumulator += frameSec * effectiveSpeed;
    const fixedDt = Engine.CONSTANTS.dt;
    let steps = 0;
    const maxStepsPerFrame = Math.min(24, effectiveSpeed * 4);

    while (accumulator >= fixedDt && steps < maxStepsPerFrame && !state.match.finished) {
      Engine.stepMatch(state.match, readHumanInput);
      AudioSFX.processMatchEvents(state.match.events, effectiveSpeed);
      if (effectiveSpeed <= 4 && state.match.events.length > 0) {
        for (let i = 0; i < state.match.events.length; i++) {
          const ev = state.match.events[i];
          if (ev.type === 'stuck') {
            showToast(`⚠ 警告：「${ev.name}」卡死在原地超过 ${Engine.CONSTANTS.stuckThreshold} 秒！`, 'warn');
          }
        }
      }
      accumulator -= fixedDt;
      steps++;
    }
    if (accumulator > fixedDt * 6) accumulator = 0;

    // Handle match end transition
    if (state.match.finished && !state.roundCounted) {
      state.roundCounted = true;
      if (!state.replay.active) {
        recordCompletedMatch(state.match, buildCurrentParticipants());
        renderScoreboard();
        renderTopMeta();
      }
      if (state.match.isDraw) {
        const reason = state.match.finishReason === 'timeout' ? 'TIME UP — DRAW' : 'MUTUAL KILL — DRAW';
        showBanner(reason, '#6b7280');
      } else {
        const w = state.match.tanks.find((t) => t.id === state.match.winnerId);
        showBanner(`${w ? w.name : 'TANK'} WINS!`, w ? w.color : '#111');
      }
      state.roundBannerTimer = effectiveSpeed >= 4 ? 0.45 : 1.5;
    }

    // Update lightweight sidebar only when status/hp/kills/weapon/stuck change
    const hash = state.match.tanks.map((t) => `${t.alive ? 1 : 0}:${t.hp}/${t.maxHp}:${t.noSelfDamage ? 1 : 0}:${t.kills}:${t.errorCount}:${t.isStuck ? 1 : 0}:${t.weapon ? t.weapon.type + t.weapon.charges : ''}`).join('|');
    if (hash !== lastTankStateHash) {
      lastTankStateHash = hash;
      renderSidebarTanks();
    }

    renderClocks();
    Renderer.renderMatch(canvas, state.match, { showDebug: state.showDebug });
  }

  // ==================== HEADLESS MULTI-CORE FAST BATCH SIMULATOR ====================
  function getRecommendedWorkerCount(totalJobs) {
    const cores = Math.max(1, Number(navigator.hardwareConcurrency) || 4);
    const ideal = cores <= 2 ? 1 : Math.min(16, cores - 1);
    return Math.max(1, Math.min(ideal, totalJobs || ideal));
  }

  function formatEtaSeconds(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '0s';
    const s = Math.ceil(sec);
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}分${r < 10 ? '0' : ''}${r}秒`;
  }

  function cleanupBatchWorkers() {
    if (state.batch.fallbackTimer) {
      clearTimeout(state.batch.fallbackTimer);
      state.batch.fallbackTimer = null;
    }
    if (Array.isArray(state.batch.workers) && state.batch.workers.length > 0) {
      state.batch.workers.forEach((w) => {
        try { w.terminate(); } catch (_) {}
      });
      state.batch.workers = [];
    }
    if (state.batch.blobUrl) {
      try { URL.revokeObjectURL(state.batch.blobUrl); } catch (_) {}
      state.batch.blobUrl = null;
    }
  }

  function buildBlobWorkerUrl() {
    if (
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined' ||
      !global.__tankArenaInitPRNG ||
      !global.__tankArenaInitMaze ||
      !global.__tankArenaInitPhysics ||
      !global.__tankArenaInitBotAPI ||
      !global.__tankArenaBatchWorkerMain
    ) {
      return null;
    }
    const src = [
      '(' + global.__tankArenaInitPRNG.toString() + ')(self);',
      '(' + global.__tankArenaInitMaze.toString() + ')(self);',
      '(' + global.__tankArenaInitPhysics.toString() + ')(self);',
      '(' + global.__tankArenaInitBotAPI.toString() + ')(self);',
      '(' + global.__tankArenaBatchWorkerMain.toString() + ')(self);'
    ].join('\n');
    return URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
  }

  function finishBatchRun(wasCanceled) {
    if (!state.batch.running) return;
    cleanupBatchWorkers();
    const elapsed = ((performance.now() - state.batch.startMs) / 1000).toFixed(2);
    const doneCount = state.batch.done;
    const wCount = state.batch.workerCount || 1;
    state.batch.running = false;
    state.batch.cancel = false;
    $('btnBatchStop').style.display = 'none';
    $('btnBatch50').disabled = false;
    $('btnBatch200').disabled = false;
    const modeTag = wCount > 1 ? `${wCount} 线程并行` : '单线程';
    $('batchStatusText').textContent = wasCanceled
      ? `已中止 · 完成 ${doneCount} 局 (${elapsed}s)`
      : `已完成 ${doneCount} 局（${modeTag}，耗时 ${elapsed}s）· 可点下方回放`;
    renderAllUI();
    startNewRound();
    showToast(wasCanceled ? `批跑已停止 (${doneCount} 局)` : `已完成 ${doneCount} 局极速对战 (${modeTag} · ${elapsed}s)`);
  }

  function updateBatchProgressUI(force) {
    const now = performance.now();
    if (!force && now - state.batch.lastUiUpdateMs < 150) return;
    state.batch.lastUiUpdateMs = now;
    const done = state.batch.done;
    const total = state.batch.total;
    const pct = Math.round((done / Math.max(1, total)) * 100);
    const elapsedSec = Math.max(0.05, (now - state.batch.startMs) / 1000);
    const rate = done / elapsedSec;
    const etaText = done > 0 ? ` · 剩余 ~${formatEtaSeconds((total - done) / rate)}` : ' · 计算中...';
    const wCount = state.batch.workerCount || 1;
    const prefix = wCount > 1 ? `⚡ ${wCount} 线程并行` : '单线程推演';
    $('batchProgressFill').style.width = `${pct}%`;
    $('batchStatusText').textContent = `${prefix}: ${done}/${total} 局 (${pct}%)${done > 0 ? ` · ${rate.toFixed(1)} 局/秒` : ''}${etaText}`;
    renderScoreboard();
    renderTopMeta();
  }

  function runFastBatch(count) {
    if (state.mode !== 'ai-arena') {
      showToast('批跑模式仅在「观看 AI 对战」中可用');
      return;
    }
    if (state.batch.running) return;

    state.replay.active = false;
    updateModeChrome();
    const participants = buildCurrentParticipants();
    if (participants.length < 2) {
      showToast('请至少先在「+ AI 算法库」中接入 2 个 AI 算法再批跑');
      return;
    }
    participants.forEach((p) => ensureStatsEntry(p));

    const seeds = new Array(count);
    for (let i = 0; i < count; i++) {
      seeds[i] = nextSeed();
    }

    const canUseWorkers =
      typeof Worker !== 'undefined' &&
      participants.every((p) => p.bot && typeof p.bot.code === 'string' && p.bot.code.trim().length > 0);
    const targetWorkers = canUseWorkers ? getRecommendedWorkerCount(count) : 1;

    state.batch = {
      running: true,
      cancel: false,
      done: 0,
      total: count,
      startMs: performance.now(),
      workerCount: targetWorkers,
      workers: [],
      blobUrl: null,
      fallbackTimer: null,
      lastUiUpdateMs: 0
    };

    $('btnBatchStop').style.display = 'inline-flex';
    $('btnBatch50').disabled = true;
    $('btnBatch200').disabled = true;
    $('batchProgressBar').classList.add('visible');
    $('batchProgressFill').style.width = '0%';
    $('batchStatusText').textContent = targetWorkers > 1
      ? `正在启动 ${targetWorkers} 核并行引擎...`
      : '正在启动无头引擎...';

    const mapPresetSnapshot = state.mapPreset;
    const powerupsSnapshot = state.powerupsEnabled;

    // Smooth tick-sliced single-thread fallback (never freezes UI or Stop button)
    function runMainThreadFallback(remainingSeeds) {
      cleanupBatchWorkers();
      state.batch.workerCount = 1;
      let jobIdx = 0;
      let activeMatch = null;
      let guard = 0;

      function stepSlice() {
        if (!state.batch.running || state.batch.cancel) {
          finishBatchRun(true);
          return;
        }
        const sliceStart = performance.now();
        while (state.batch.done < state.batch.total && performance.now() - sliceStart < 18) {
          if (!activeMatch) {
            if (jobIdx >= remainingSeeds.length) break;
            activeMatch = Engine.createMatch({
              mapPreset: mapPresetSnapshot,
              seed: remainingSeeds[jobIdx++],
              participants,
              powerupsEnabled: powerupsSnapshot,
              headless: true
            });
            guard = 0;
          }
          while (!activeMatch.finished && guard < 8000 && performance.now() - sliceStart < 18) {
            Engine.stepMatch(activeMatch);
            guard++;
          }
          if (activeMatch.finished || guard >= 8000) {
            recordCompletedMatch(activeMatch, participants);
            state.batch.done++;
            activeMatch = null;
          }
        }

        if (state.batch.done >= state.batch.total) {
          $('batchProgressFill').style.width = '100%';
          finishBatchRun(false);
          return;
        }
        updateBatchProgressUI(false);
        state.batch.fallbackTimer = setTimeout(stepSlice, 0);
      }

      updateBatchProgressUI(true);
      stepSlice();
    }

    if (!canUseWorkers || targetWorkers <= 1) {
      runMainThreadFallback(seeds);
      return;
    }

    // Spawn multi-core Web Worker Pool (native script on HTTP/HTTPS, inline Blob Worker on file://)
    const isHttp = global.location && (global.location.protocol === 'http:' || global.location.protocol === 'https:');
    let workerUrl = isHttp ? 'js/batch-worker.js' : null;
    if (!workerUrl) {
      workerUrl = buildBlobWorkerUrl();
      state.batch.blobUrl = workerUrl;
    }
    if (!workerUrl) {
      runMainThreadFallback(seeds);
      return;
    }

    const serializedParticipants = participants.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      maxHp: p.maxHp || 1,
      noSelfDamage: !!p.noSelfDamage,
      code: p.bot.code
    }));

    const completedJobs = new Set();
    let nextJobIdx = 0;
    let readyCount = 0;
    let failed = false;

    function dispatchNext(worker) {
      if (!state.batch.running || state.batch.cancel || failed) return;
      if (nextJobIdx >= seeds.length) return;
      const idx = nextJobIdx++;
      worker.postMessage({
        type: 'run',
        jobIndex: idx,
        seed: seeds[idx]
      });
    }

    function fallbackFromWorkerError(err) {
      if (failed || !state.batch.running) return;
      failed = true;
      console.warn('Batch Web Worker unavailable, falling back to single thread:', err);
      const remaining = seeds.filter((_, idx) => !completedJobs.has(idx));
      runMainThreadFallback(remaining);
    }

    function spawnPool(url) {
      const pool = [];
      for (let w = 0; w < targetWorkers; w++) {
        const worker = new Worker(url);
        pool.push(worker);
        worker.onmessage = function (e) {
          if (!state.batch.running || state.batch.cancel || failed) return;
          const msg = e.data;
          if (!msg) return;
          if (msg.type === 'ready') {
            readyCount++;
            if (readyCount === 1) updateBatchProgressUI(true);
            dispatchNext(worker);
          } else if (msg.type === 'init_error') {
            fallbackFromWorkerError(msg.error);
          } else if (msg.type === 'result') {
            if (completedJobs.has(msg.jobIndex)) return;
            completedJobs.add(msg.jobIndex);
            recordCompletedMatch(msg.match, participants);
            state.batch.done++;
            if (state.batch.done >= state.batch.total) {
              $('batchProgressFill').style.width = '100%';
              finishBatchRun(false);
            } else {
              updateBatchProgressUI(false);
              dispatchNext(worker);
            }
          }
        };
        worker.onerror = function (err) {
          fallbackFromWorkerError(err && err.message ? err.message : 'Worker error');
        };
        worker.postMessage({
          type: 'init',
          workerId: w,
          mapPreset: mapPresetSnapshot,
          powerupsEnabled: powerupsSnapshot,
          participants: serializedParticipants
        });
      }
      state.batch.workers = pool;
    }

    try {
      spawnPool(workerUrl);
    } catch (err) {
      cleanupBatchWorkers();
      if (isHttp) {
        const blobFallback = buildBlobWorkerUrl();
        if (blobFallback) {
          try {
            state.batch.blobUrl = blobFallback;
            spawnPool(blobFallback);
            return;
          } catch (_) {
            cleanupBatchWorkers();
          }
        }
      }
      fallbackFromWorkerError(err);
    }
  }

  // ==================== MODAL HELPERS ====================
  function openModal(id) {
    $(id).classList.add('open');
  }

  function closeModal(id) {
    $(id).classList.remove('open');
  }

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });

  document.querySelectorAll('.modal-backdrop').forEach((bg) => {
    bg.addEventListener('click', (e) => {
      if (e.target === bg) bg.classList.remove('open');
    });
  });

  // ==================== BOT MANAGER MODAL ====================
  function applyLiveBotColor(id, newColor) {
    const updated = Bots.updateBotColor(id, newColor);
    if (!updated) return;
    if (state.match) {
      state.match.tanks.forEach((t) => {
        if (t.id === id) t.color = updated.color;
      });
    }
    if (state.stats.entries[id]) {
      state.stats.entries[id].color = updated.color;
    }
    state.history.forEach((h) => {
      if (h.winnerId === id) h.winnerColor = updated.color;
      if (Array.isArray(h.participants)) {
        h.participants.forEach((p) => {
          if (p.id === id) p.color = updated.color;
        });
      }
    });
    renderBotLibrary();
    renderAllUI();
    if (state.match) {
      Renderer.renderMatch(canvas, state.match, { showDebug: state.showDebug });
    }
    showToast(`已将「${updated.name}」颜色改为 ${updated.color}`);
  }

  function renderBotLibrary() {
    const allBots = Bots.getAll();
    const listEl = $('botLibraryList');
    if (allBots.length === 0) {
      listEl.innerHTML = `
        <div style="border:1px dashed #cbd2dd;border-radius:8px;padding:24px 14px;text-align:center;color:#64748b;font-size:12.5px;line-height:1.6;">
          当前暂无已接入的 AI 算法。<br/>
          请在右侧粘贴大模型生成的 JS 代码或导入 <code>.js</code> 文件。
        </div>
      `;
      return;
    }
    listEl.innerHTML = allBots.map((b) => {
      const isEditing = state.editingColorBotId === b.id;
      return `
      <div class="bot-item">
        <div class="bot-item-top">
          <div class="bot-item-title">
            <span class="color-dot" style="background:${b.color};cursor:pointer;" data-toggle-color="${b.id}" title="点击换色"></span>
            <span>${escapeHtml(b.name)}</span>
            <span class="bot-badge ${b.builtin ? '' : 'custom'}">${b.builtin ? '内置' : '自定义'}</span>
          </div>
          <div style="display:flex;gap:4px;">
            <button class="btn btn-sm ${isEditing ? 'active-toggle' : ''}" data-toggle-color="${b.id}">换色</button>
            ${!b.builtin ? `<button class="btn btn-sm" data-export-bot="${b.id}">导出</button>` : ''}
            ${!b.builtin ? `<button class="btn btn-sm btn-danger" data-delete-bot="${b.id}">删除</button>` : ''}
          </div>
        </div>
        <div class="bot-item-desc">${escapeHtml(b.description || b.author)}</div>
        ${isEditing ? `
          <div class="bot-color-editor">
            ${Bots.PALETTE.map((hex) => `
              <button type="button" class="swatch-btn ${hex.toLowerCase() === b.color.toLowerCase() ? 'selected' : ''}"
                style="background:${hex}" data-pick-bot-id="${b.id}" data-pick-color="${hex}" aria-label="${hex}"></button>
            `).join('')}
            <input type="color" class="bot-color-custom" value="${b.color}" data-custom-color-bot="${b.id}" title="自定义颜色" />
          </div>
        ` : ''}
      </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-toggle-color]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.toggleColor;
        state.editingColorBotId = state.editingColorBotId === id ? null : id;
        renderBotLibrary();
      });
    });

    listEl.querySelectorAll('[data-pick-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyLiveBotColor(btn.dataset.pickBotId, btn.dataset.pickColor);
      });
    });

    listEl.querySelectorAll('[data-custom-color-bot]').forEach((inp) => {
      inp.addEventListener('change', () => {
        applyLiveBotColor(inp.dataset.customColorBot, inp.value);
      });
    });

    listEl.querySelectorAll('[data-delete-bot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.deleteBot;
        Bots.removeCustomBot(id);
        state.aiRosterIds = state.aiRosterIds.filter((x) => x !== id);
        state.humanVsAi.botIds = state.humanVsAi.botIds.filter((x) => x !== id);
        state.pvp.aiBotIds = state.pvp.aiBotIds.filter((x) => x !== id);
        renderBotLibrary();
        startNewRound();
        showToast('已删除自定义算法');
      });
    });

    listEl.querySelectorAll('[data-export-bot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const b = Bots.getById(btn.dataset.exportBot);
        if (!b) return;
        const blob = new Blob([b.code], { type: 'application/javascript;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${b.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.js`;
        a.click();
        URL.revokeObjectURL(url);
      });
    });
  }

  function renderColorSwatches() {
    const box = $('botColorSwatches');
    box.innerHTML = Bots.PALETTE.map((hex) => `
      <button type="button" class="swatch-btn ${hex === state.selectedNewBotColor ? 'selected' : ''}"
        style="background:${hex}" data-color="${hex}" aria-label="${hex}"></button>
    `).join('');
    box.querySelectorAll('.swatch-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedNewBotColor = btn.dataset.color;
        renderColorSwatches();
      });
    });
  }

  function showBotImportStatus(ok, msg) {
    const el = $('botImportStatus');
    el.className = 'status-banner ' + (ok ? 'ok' : 'err');
    el.textContent = msg;
  }

  $('btnOpenBots').addEventListener('click', () => {
    renderBotLibrary();
    renderColorSwatches();
    $('botImportStatus').className = 'status-banner';
    openModal('modalBots');
  });

  $('btnExportPack').addEventListener('click', () => {
    const all = Bots.getAll();
    if (all.length === 0) {
      showToast('当前还没有可导出的 AI 算法，请先添加至少 1 个 AI');
      return;
    }
    const content = Bots.exportBuiltinPackJS();
    const blob = new Blob([content], { type: 'application/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'builtin_pack.js';
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${all.length} 款 AI 至 builtin_pack.js，放入 bots/ 目录覆盖即可分享！`);
  });

  $('inputBotFile').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      $('inputBotCode').value = String(reader.result || '');
      if (!$('inputBotName').value.trim()) {
        $('inputBotName').value = file.name.replace(/\.[^.]+$/, '');
      }
      showBotImportStatus(true, `已读取文件「${file.name}」，请点击“校验并接入赛场”`);
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  });

  $('btnTestBotCode').addEventListener('click', () => {
    try {
      const compiled = Bots.compileBotCode($('inputBotCode').value);
      const res = Bots.validateBotFunction(compiled.decide);
      showBotImportStatus(true, `校验通过！15 帧真实引擎试跑无报错，平均单帧耗时 ${res.avgMs.toFixed(2)} ms`);
    } catch (err) {
      showBotImportStatus(false, err.message || String(err));
    }
  });

  $('btnSaveBotCode').addEventListener('click', () => {
    const name = $('inputBotName').value.trim();
    const author = $('inputBotAuthor').value.trim() || '外部 AI 接入';
    const rawCode = $('inputBotCode').value;
    try {
      const { bot, avgMs } = Bots.addCustomBot({
        name: name || undefined,
        author,
        color: state.selectedNewBotColor
      }, rawCode);

      // Automatically add new custom bot to AI Arena & Human-vs-AI rosters
      if (!state.aiRosterIds.includes(bot.id)) {
        state.aiRosterIds.push(bot.id);
      }
      if (state.humanVsAi.botIds.length === 0) {
        state.humanVsAi.botIds.push(bot.id);
      }

      renderBotLibrary();
      $('inputBotName').value = '';
      $('inputBotAuthor').value = '';
      $('inputBotCode').value = '';
      // Auto-advance default color swatch for the next bot the user adds
      const nextColor = Bots.PALETTE[Bots.getAll().length % Bots.PALETTE.length];
      state.selectedNewBotColor = nextColor;
      renderColorSwatches();

      showBotImportStatus(true, `成功接入「${bot.name}」（单帧 ${avgMs.toFixed(2)} ms）！已自动加入对战阵容。`);

      if (!state.batch.running && (state.mode === 'ai-arena' || state.mode === 'human-vs-ai')) {
        const parts = buildCurrentParticipants();
        parts.forEach((p) => ensureStatsEntry(p));
        startNewRound();
      }
      showToast(`新 AI 算法「${bot.name}」已接入赛场`);
    } catch (err) {
      showBotImportStatus(false, err.message || String(err));
    }
  });

  // ==================== PROMPT MODAL ====================
  $('btnOpenPrompt').addEventListener('click', () => {
    $('promptTextarea').value = global.TankArenaPrompt.TEXT;
    openModal('modalPrompt');
  });

  $('btnCopyPrompt').addEventListener('click', async () => {
    const text = global.TankArenaPrompt.TEXT;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error('fallback');
      }
      showToast('已复制完整 AI 出题提示词，快发给其他大模型吧！');
    } catch (_) {
      const ta = $('promptTextarea');
      ta.focus();
      ta.select();
      document.execCommand('copy');
      showToast('已复制完整 AI 出题提示词！');
    }
  });

  // ==================== SETUP / ROSTER MODAL ====================
  function renderBotRosterCards(allBots, selectedIds, inputName) {
    return `<div class="roster-grid">
      ${allBots.map((b) => {
        const checked = selectedIds.includes(b.id);
        const buff = getBotBuff(b.id);
        const summary = formatBuffSummary(buff);
        const expanded = state.expandedBuffBotId === b.id;
        return `
          <div class="roster-card ${checked ? 'selected' : ''} ${summary ? 'is-buffed' : ''}" data-roster-bot="${b.id}">
            <div class="roster-card-main">
              <label class="roster-card-check">
                <input type="checkbox" name="${inputName}" value="${b.id}" ${checked ? 'checked' : ''} />
                <span class="color-dot" style="background:${b.color}"></span>
                <span class="roster-card-name">${escapeHtml(b.name)}</span>
              </label>
              <button type="button" class="btn btn-sm roster-buff-btn ${summary ? 'buff-active' : ''} ${expanded ? 'buff-open' : ''}" data-toggle-buff="${b.id}" title="自定义血量与防误伤加强">
                ${summary ? `⚡ ${summary}` : '加强'}
              </button>
            </div>
            ${expanded ? `
              <div class="roster-buff-panel">
                <div class="buff-row">
                  <span class="buff-label">血量</span>
                  <div class="buff-hp-group">
                    ${[1, 2, 3, 4].map((hpVal) => `
                      <button type="button" class="buff-hp-pill ${buff.maxHp === hpVal ? 'active' : ''}" data-set-hp-bot="${b.id}" data-set-hp="${hpVal}">${hpVal}血</button>
                    `).join('')}
                  </div>
                </div>
                <div class="buff-row buff-row-between">
                  <label class="buff-checkbox-label">
                    <input type="checkbox" data-set-noself-bot="${b.id}" ${buff.noSelfDamage ? 'checked' : ''} />
                    <span>不会被自己子弹误伤</span>
                  </label>
                  ${summary ? `<button type="button" class="buff-reset-btn" data-reset-buff-bot="${b.id}">还原</button>` : ''}
                </div>
              </div>
            ` : ''}
          </div>
        `;
      }).join('')}
    </div>`;
  }

  function renderSetupModalBody(draftSelections) {
    const body = $('setupModalBody');
    const allBots = Bots.getAll();

    if (state.mode === 'ai-arena') {
      const selIds = (draftSelections && draftSelections.aiRosterIds) || state.aiRosterIds;
      const seasonVal = (draftSelections && draftSelections.seasonName !== undefined) ? draftSelections.seasonName : state.seasonName;
      const targetVal = (draftSelections && draftSelections.targetGames !== undefined) ? draftSelections.targetGames : state.targetGames;
      $('setupModalTitle').textContent = '观看 AI 对战 — 阵容与赛制设置';
      body.innerHTML = `
        <div class="form-grid">
          <div class="form-row-2">
            <div>
              <label class="field-label" for="setupSeason">赛事标题</label>
              <input id="setupSeason" class="text-input" value="${escapeHtml(seasonVal)}" />
            </div>
            <div>
              <label class="field-label" for="setupTargetGames">展示目标总局数</label>
              <input id="setupTargetGames" class="text-input" type="number" min="10" max="5000" value="${targetVal}" />
            </div>
          </div>
          <div>
            <label class="field-label">勾选参赛 AI 算法（建议 2~6 辆 · 点右侧「加强」可单独调血量与免自伤）</label>
            ${allBots.length === 0
              ? '<div style="font-size:12.5px;color:#8c95a6;padding:12px;border:1px dashed #cbd2dd;border-radius:8px;text-align:center;">暂无已接入的 AI 算法，请先点击右上角「+ AI 算法库」添加</div>'
              : renderBotRosterCards(allBots, selIds, 'aiRosterCheck')
            }
          </div>
        </div>
      `;
    } else if (state.mode === 'human-vs-ai') {
      const selIds = (draftSelections && draftSelections.hvaBotIds) || state.humanVsAi.botIds;
      const humanName = (draftSelections && draftSelections.humanName !== undefined) ? draftSelections.humanName : state.humanVsAi.humanName;
      const humanScheme = (draftSelections && draftSelections.humanScheme !== undefined) ? draftSelections.humanScheme : state.humanVsAi.humanScheme;
      $('setupModalTitle').textContent = '人机对战 — 选择你的操控与 AI 对手';
      body.innerHTML = `
        <div class="form-grid">
          <div class="form-row-2">
            <div>
              <label class="field-label" for="setupHumanName">玩家名称</label>
              <input id="setupHumanName" class="text-input" value="${escapeHtml(humanName)}" />
            </div>
            <div>
              <label class="field-label" for="setupHumanScheme">操控键位</label>
              <select id="setupHumanScheme" class="select-input">
                <option value="wasd" ${humanScheme === 'wasd' ? 'selected' : ''}>WASD 移动 + Space 开炮</option>
                <option value="arrows" ${humanScheme === 'arrows' ? 'selected' : ''}>方向键 ↑↓←→ 移动 + Enter/M 开炮</option>
              </select>
            </div>
          </div>
          <div>
            <label class="field-label">选择 AI 对手（可多选 1~5 个 · 点右侧「加强」可调血量与免自伤）</label>
            ${allBots.length === 0
              ? '<div style="font-size:12.5px;color:#8c95a6;padding:12px;border:1px dashed #cbd2dd;border-radius:8px;text-align:center;">暂无已接入的 AI 算法，请先点击右上角「+ AI 算法库」添加</div>'
              : renderBotRosterCards(allBots, selIds, 'hvaBotCheck')
            }
          </div>
        </div>
      `;
    } else {
      const selIds = (draftSelections && draftSelections.pvpAiIds) || state.pvp.aiBotIds;
      const pvpCount = (draftSelections && draftSelections.pvpCount !== undefined) ? draftSelections.pvpCount : state.pvp.playerCount;
      const p1Name = (draftSelections && draftSelections.p1Name !== undefined) ? draftSelections.p1Name : state.pvp.players[0].name;
      const p2Name = (draftSelections && draftSelections.p2Name !== undefined) ? draftSelections.p2Name : state.pvp.players[1].name;
      $('setupModalTitle').textContent = '真人本地对战 — 玩家人数与混战设置';
      body.innerHTML = `
        <div class="form-grid">
          <div>
            <label class="field-label" for="setupPvpCount">同屏真人玩家数量</label>
            <select id="setupPvpCount" class="select-input">
              <option value="2" ${pvpCount === 2 ? 'selected' : ''}>2 人对战（P1: WASD+Space  vs  P2: ↑↓←→+Enter/M）</option>
              <option value="3" ${pvpCount === 3 ? 'selected' : ''}>3 人混战（P1: WASD+Space  vs  P2: ↑↓←→+Enter  vs  P3: IJKL+U）</option>
            </select>
          </div>
          <div class="form-row-2">
            <div>
              <label class="field-label" for="setupP1Name">玩家 1 名称 (WASD + Space)</label>
              <input id="setupP1Name" class="text-input" value="${escapeHtml(p1Name)}" />
            </div>
            <div>
              <label class="field-label" for="setupP2Name">玩家 2 名称 (↑↓←→ + Enter/M)</label>
              <input id="setupP2Name" class="text-input" value="${escapeHtml(p2Name)}" />
            </div>
          </div>
          <div>
            <label class="field-label">可选：额外加入 AI 搅局（可不选 · 点「加强」可调血量与免自伤）</label>
            ${allBots.length === 0
              ? '<div style="font-size:12px;color:#8c95a6;padding:8px 10px;border:1px dashed #cbd2dd;border-radius:8px;">当前暂无自定义 AI（真人对战可直接开玩）</div>'
              : renderBotRosterCards(allBots, selIds, 'pvpAiCheck')
            }
          </div>
        </div>
      `;
    }

    function captureSetupDraft() {
      if (state.mode === 'ai-arena') {
        return {
          aiRosterIds: Array.from(body.querySelectorAll('input[name="aiRosterCheck"]:checked')).map((el) => el.value),
          seasonName: $('setupSeason') ? $('setupSeason').value : state.seasonName,
          targetGames: $('setupTargetGames') ? $('setupTargetGames').value : state.targetGames
        };
      }
      if (state.mode === 'human-vs-ai') {
        return {
          hvaBotIds: Array.from(body.querySelectorAll('input[name="hvaBotCheck"]:checked')).map((el) => el.value),
          humanName: $('setupHumanName') ? $('setupHumanName').value : state.humanVsAi.humanName,
          humanScheme: $('setupHumanScheme') ? $('setupHumanScheme').value : state.humanVsAi.humanScheme
        };
      }
      return {
        pvpAiIds: Array.from(body.querySelectorAll('input[name="pvpAiCheck"]:checked')).map((el) => el.value),
        pvpCount: $('setupPvpCount') ? parseInt($('setupPvpCount').value, 10) : state.pvp.playerCount,
        p1Name: $('setupP1Name') ? $('setupP1Name').value : state.pvp.players[0].name,
        p2Name: $('setupP2Name') ? $('setupP2Name').value : state.pvp.players[1].name
      };
    }

    body.querySelectorAll('.roster-card-check input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener('change', () => {
        cb.closest('.roster-card').classList.toggle('selected', cb.checked);
      });
    });

    body.querySelectorAll('[data-toggle-buff]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const id = btn.dataset.toggleBuff;
        const draft = captureSetupDraft();
        state.expandedBuffBotId = state.expandedBuffBotId === id ? null : id;
        renderSetupModalBody(draft);
      });
    });

    body.querySelectorAll('[data-set-hp-bot]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const id = btn.dataset.setHpBot;
        const hp = parseInt(btn.dataset.setHp, 10) || 1;
        const draft = captureSetupDraft();
        setBotBuff(id, { maxHp: hp });
        renderSetupModalBody(draft);
      });
    });

    body.querySelectorAll('[data-set-noself-bot]').forEach((cb) => {
      cb.addEventListener('change', (e) => {
        e.stopPropagation();
        const id = cb.dataset.setNoselfBot;
        const draft = captureSetupDraft();
        setBotBuff(id, { noSelfDamage: cb.checked });
        renderSetupModalBody(draft);
      });
    });

    body.querySelectorAll('[data-reset-buff-bot]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const id = btn.dataset.resetBuffBot;
        const draft = captureSetupDraft();
        setBotBuff(id, { maxHp: 1, noSelfDamage: false });
        renderSetupModalBody(draft);
      });
    });
  }

  function openSetupModal() {
    state.expandedBuffBotId = null;
    renderSetupModalBody();
    openModal('modalSetup');
  }

  $('btnOpenSetup').addEventListener('click', openSetupModal);

  $('btnApplySetup').addEventListener('click', () => {
    if (state.mode === 'ai-arena') {
      const checked = Array.from(document.querySelectorAll('input[name="aiRosterCheck"]:checked')).map((el) => el.value);
      if (checked.length < 2) {
        showToast('请至少选择 2 个 AI 算法参赛');
        return;
      }
      state.seasonName = $('setupSeason').value.trim() || 'SEASON 1';
      state.targetGames = Math.max(1, parseInt($('setupTargetGames').value, 10) || 100);
      state.aiRosterIds = checked;
    } else if (state.mode === 'human-vs-ai') {
      const checked = Array.from(document.querySelectorAll('input[name="hvaBotCheck"]:checked')).map((el) => el.value);
      if (checked.length < 1) {
        showToast('请至少选择 1 个 AI 对手');
        return;
      }
      state.humanVsAi.humanName = $('setupHumanName').value.trim() || 'Player 1';
      state.humanVsAi.humanScheme = $('setupHumanScheme').value;
      state.humanVsAi.botIds = checked;
    } else {
      state.pvp.playerCount = parseInt($('setupPvpCount').value, 10) || 2;
      state.pvp.players[0].name = $('setupP1Name').value.trim() || 'P1';
      state.pvp.players[1].name = $('setupP2Name').value.trim() || 'P2';
      state.pvp.aiBotIds = Array.from(document.querySelectorAll('input[name="pvpAiCheck"]:checked')).map((el) => el.value);
    }

    state.replay.active = false;
    resetStatsForParticipants(buildCurrentParticipants());
    closeModal('modalSetup');
    startNewRound();
    showToast('已更新阵容并开始新比赛');
  });

  // ==================== HISTORY & REPLAY MODAL ====================
  $('btnOpenHistory').addEventListener('click', () => {
    const tbody = $('historyTableBody');
    if (state.history.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#8c95a6;padding:24px;">暂无已完成的对局记录</td></tr>';
    } else {
      tbody.innerHTML = state.history.slice(0, 150).map((h, idx) => `
        <tr>
          <td><strong>#${h.gameNumber}</strong></td>
          <td><span style="color:${h.winnerColor};font-weight:800;">${escapeHtml(h.winnerName)}</span></td>
          <td>${formatTime(h.duration)}</td>
          <td>${h.totalKills}</td>
          <td style="font-family:monospace;color:#64748b;">${h.seed}</td>
          <td><button class="btn btn-sm" data-replay-idx="${idx}">1x 回放</button></td>
        </tr>
      `).join('');

      tbody.querySelectorAll('[data-replay-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const item = state.history[parseInt(btn.dataset.replayIdx, 10)];
          if (!item) return;
          state.replay = {
            active: true,
            gameNumber: item.gameNumber,
            seed: item.seed,
            mapPreset: item.mapPreset,
            powerupsEnabled: item.powerupsEnabled,
            participants: item.participants
          };
          state.paused = false;
          $('btnPlayPause').textContent = '暂停';
          closeModal('modalHistory');
          startNewRound(item.seed);
          showToast(`正在 1x 确定性回放 Game #${item.gameNumber}`);
        });
      });
    }
    openModal('modalHistory');
  });

  $('btnExitReplay').addEventListener('click', () => {
    state.replay.active = false;
    state.paused = false;
    $('btnPlayPause').textContent = '暂停';
    startNewRound();
  });

  // ==================== CONTROLS WIRING ====================
  function switchMode(newMode) {
    if (state.batch.running) {
      state.batch.cancel = true;
      finishBatchRun(true);
    }
    state.mode = newMode;
    state.replay.active = false;
    state.paused = false;
    $('btnPlayPause').textContent = '暂停';
    resetStatsForParticipants(buildCurrentParticipants());
    startNewRound();
  }

  document.querySelectorAll('.mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchMode(btn.dataset.mode));
  });

  function setSpeed(s) {
    state.speed = s;
    document.querySelectorAll('.speed-btn').forEach((btn) => {
      btn.classList.toggle('active-toggle', Number(btn.dataset.speed) === s);
    });
  }

  document.querySelectorAll('.speed-btn').forEach((btn) => {
    btn.addEventListener('click', () => setSpeed(Number(btn.dataset.speed)));
  });

  $('btnPlayPause').addEventListener('click', () => {
    state.paused = !state.paused;
    $('btnPlayPause').textContent = state.paused ? '继续' : '暂停';
  });

  $('btnNextRound').addEventListener('click', () => {
    if (state.batch.running) return;
    state.paused = false;
    $('btnPlayPause').textContent = '暂停';
    if (state.replay.active) {
      startNewRound(state.replay.seed);
    } else {
      startNewRound();
    }
  });

  $('btnResetScores').addEventListener('click', () => {
    if (state.batch.running) return;
    state.replay.active = false;
    resetStatsForParticipants(buildCurrentParticipants());
    startNewRound();
    showToast('已清零当前累计战绩');
  });

  $('btnBatch50').addEventListener('click', () => runFastBatch(50));
  $('btnBatch200').addEventListener('click', () => runFastBatch(200));
  $('btnBatchStop').addEventListener('click', () => {
    state.batch.cancel = true;
    finishBatchRun(true);
  });

  $('mapPresetSelect').addEventListener('change', (e) => {
    if (state.batch.running) {
      state.batch.cancel = true;
      finishBatchRun(true);
    }
    state.mapPreset = e.target.value;
    state.replay.active = false;
    startNewRound();
  });

  $('btnTogglePowerups').addEventListener('click', () => {
    if (state.batch.running) return;
    state.powerupsEnabled = !state.powerupsEnabled;
    const btn = $('btnTogglePowerups');
    btn.textContent = state.powerupsEnabled ? '经典道具: 开' : '经典道具: 关';
    btn.classList.toggle('active-toggle', state.powerupsEnabled);
    $('powerupLegend').classList.toggle('disabled', !state.powerupsEnabled);
    state.replay.active = false;
    startNewRound();
    showToast(state.powerupsEnabled ? '已开启经典道具（激光/机枪/破片/导弹/地雷）' : '已关闭道具，切换为纯反弹经典赛');
  });

  $('btnToggleMute').addEventListener('click', () => {
    const muted = AudioSFX.toggleMute();
    $('btnToggleMute').textContent = muted ? '音效: 关' : '音效: 开';
  });

  $('btnToggleDebug').addEventListener('click', () => {
    state.showDebug = !state.showDebug;
    $('btnToggleDebug').textContent = state.showDebug ? '弹道线: 开' : '弹道线: 关';
    $('btnToggleDebug').classList.toggle('active-toggle', state.showDebug);
    if (state.match) {
      Renderer.renderMatch(canvas, state.match, { showDebug: state.showDebug });
    }
  });

  $('btnEmptyAddBot').addEventListener('click', () => $('btnOpenBots').click());
  $('btnEmptyCopyPrompt').addEventListener('click', () => $('btnOpenPrompt').click());

  // ==================== BOOT ====================
  const initWorkers = getRecommendedWorkerCount(200);
  if (initWorkers > 1) {
    $('batchStatusText').textContent = `就绪 · 自动 ${initWorkers} 线程并行 · 极速统计胜率并支持回放`;
  }
  resetStatsForParticipants(buildCurrentParticipants());
  startNewRound();
  requestAnimationFrame(tickLoop);
})(window);
