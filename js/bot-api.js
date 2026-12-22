/**
 * Tank Arena Standardized Bot Registry & Sandbox Loader
 * - Supports built-in <script src="bots/*.js"> registration AND live paste/file upload
 * - Persists custom AI algorithms in localStorage so they survive reloads
 * - Automatically strips markdown code fences when pasting directly from ChatGPT/Claude/Gemini/DeepSeek
 * - Isolates runtime errors & tracks per-tick think latency
 */
(function initBotAPI(global) {
  'use strict';

  const STORAGE_KEY = 'tank_arena_custom_bots_v1';
  const COLOR_OVERRIDE_KEY = 'tank_arena_bot_colors_v1';
  const registry = new Map();
  const order = [];
  let colorOverrides = {};

  function loadColorOverrides() {
    try {
      const raw = global.localStorage.getItem(COLOR_OVERRIDE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') colorOverrides = parsed;
      }
    } catch (_) {}
  }

  function saveColorOverrides() {
    try {
      global.localStorage.setItem(COLOR_OVERRIDE_KEY, JSON.stringify(colorOverrides));
    } catch (_) {}
  }

  loadColorOverrides();

  const PALETTE = [
    '#D93829', // Red (GPT)
    '#2E9B47', // Green (Claude)
    '#1F78D1', // Blue (DeepSeek)
    '#F08C19', // Orange (Doubao)
    '#8E3EC8', // Purple (Gemini)
    '#00897B', // Teal
    '#D81B60', // Pink
    '#5D4037', // Brown
    '#3949AB', // Indigo
    '#546E7A'  // Slate
  ];

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function stripMarkdownFences(raw) {
    let s = String(raw || '').trim();
    // Extract first fenced block if the user pasted a whole AI reply containing prose + ```js ... ```
    const fenceMatch = s.match(/```(?:javascript|js|ts|typescript)?\s*\n([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      return fenceMatch[1].trim();
    }
    return s;
  }

  /**
   * Compile raw JS code from any LLM into a callable decide(state) function.
   * Accepts any of:
   *   1. function decide(state) { ... }
   *   2. const decide = (state) => { ... }
   *   3. window.TankArenaBots.register({ name, decide(state) { ... } })
   *   4. module.exports = { decide } / export default function decide(state) ...
   */
  function compileBotCode(rawCode) {
    let code = stripMarkdownFences(rawCode);
    if (!code) {
      throw new Error('代码不能为空');
    }

    // Strip simple ES module export syntax if an AI included it
    code = code
      .replace(/^\s*export\s+default\s+/gm, '')
      .replace(/^\s*export\s+(?=(?:function|const|let|var|class)\b)/gm, '');

    let capturedViaRegister = null;
    const fakeModule = { exports: {} };
    const fakeTankArenaBots = {
      register: function (def) {
        capturedViaRegister = def;
      }
    };

    const wrapper = `
      "use strict";
      ${code}
      ;
      if (typeof decide === "function") return { decide };
      if (typeof bot === "object" && bot && typeof bot.decide === "function") return bot;
      if (typeof TankBot === "function") {
        const inst = new TankBot();
        if (typeof inst.decide === "function") return { decide: (s) => inst.decide(s) };
      }
      if (typeof module !== "undefined" && module.exports) {
        if (typeof module.exports === "function") return { decide: module.exports };
        if (typeof module.exports.decide === "function") return module.exports;
      }
      return null;
    `;

    let factory;
    try {
      factory = new Function('TankArenaBots', 'module', 'exports', wrapper);
    } catch (syntaxErr) {
      throw new Error('语法错误: ' + syntaxErr.message);
    }

    let result;
    try {
      result = factory(fakeTankArenaBots, fakeModule, fakeModule.exports);
    } catch (initErr) {
      throw new Error('初始化执行错误: ' + initErr.message);
    }

    const resolved = capturedViaRegister || result;
    if (!resolved || typeof resolved.decide !== 'function') {
      throw new Error('未找到合法的 decide(state) 函数。请确保代码中定义了 function decide(state) { ... }');
    }

    return {
      decide: resolved.decide,
      detectedName: resolved.name || null,
      detectedAuthor: resolved.author || null,
      detectedColor: resolved.color || null,
      detectedDescription: resolved.description || null,
      cleanedCode: code
    };
  }

  /**
   * Run a quick 15-tick sandbox validation against a tiny real match
   */
  function validateBotFunction(decideFn) {
    if (!global.TankArenaEngine || !global.TankArenaMaze) {
      return { ok: true, avgMs: 0 };
    }
    const testBot = { id: '__test__', name: 'Test', decide: decideFn };
    const dummyBot = { id: '__dummy__', name: 'Dummy', decide: () => ({ throttle: 0, turn: 0, shoot: false }) };
    const match = global.TankArenaEngine.createMatch({
      mapPreset: 'small',
      seed: 123456,
      headless: true,
      participants: [
        { id: '__test__', name: 'Test', color: '#000', isHuman: false, bot: testBot },
        { id: '__dummy__', name: 'Dummy', color: '#888', isHuman: false, bot: dummyBot }
      ]
    });

    const t0 = performance.now();
    for (let i = 0; i < 15; i++) {
      global.TankArenaEngine.stepMatch(match);
      const testTank = match.tanks[0];
      if (testTank.lastError) {
        throw new Error('沙箱试跑报错 (tick ' + (i + 1) + '): ' + testTank.lastError);
      }
    }
    const elapsed = performance.now() - t0;
    return { ok: true, avgMs: elapsed / 15 };
  }

  function register(botDef) {
    if (!botDef || !botDef.id || typeof botDef.decide !== 'function') {
      throw new Error('Invalid bot registration: id and decide() are required');
    }
    const id = String(botDef.id);
    const entry = {
      id,
      name: String(botDef.name || id),
      author: String(botDef.author || 'Built-in'),
      color: colorOverrides[id] || botDef.color || PALETTE[order.length % PALETTE.length],
      description: String(botDef.description || ''),
      builtin: botDef.builtin !== false,
      code: botDef.code || '',
      decide: botDef.decide
    };
    if (!registry.has(entry.id)) {
      order.push(entry.id);
    }
    registry.set(entry.id, entry);
    return entry;
  }

  function updateBotColor(id, newColor) {
    const bot = registry.get(id);
    if (!bot) return null;
    const hex = String(newColor || '').trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
    bot.color = hex;
    colorOverrides[id] = hex;
    saveColorOverrides();
    if (!bot.builtin) saveCustomBots();
    return bot;
  }

  function addCustomBot(meta, rawCode) {
    const compiled = compileBotCode(rawCode);
    const bench = validateBotFunction(compiled.decide);

    const id = meta.id || ('custom_' + Date.now() + '_' + Math.floor(Math.random() * 1000));
    const entry = register({
      id,
      name: (meta.name || compiled.detectedName || 'Custom AI').trim(),
      author: (meta.author || compiled.detectedAuthor || 'External LLM').trim(),
      color: meta.color || compiled.detectedColor || PALETTE[order.length % PALETTE.length],
      description: (meta.description || compiled.detectedDescription || `${meta.author || '外部接入'} · 单帧 ${bench.avgMs.toFixed(2)}ms`).trim(),
      builtin: false,
      code: compiled.cleanedCode,
      decide: compiled.decide
    });

    saveCustomBots();
    return { bot: entry, avgMs: bench.avgMs };
  }

  function removeCustomBot(id) {
    const bot = registry.get(id);
    if (!bot || bot.builtin) return false;
    registry.delete(id);
    delete colorOverrides[id];
    const idx = order.indexOf(id);
    if (idx !== -1) order.splice(idx, 1);
    saveColorOverrides();
    saveCustomBots();
    return true;
  }

  function saveCustomBots() {
    try {
      const list = [];
      for (let i = 0; i < order.length; i++) {
        const b = registry.get(order[i]);
        if (b && !b.builtin) {
          list.push({
            id: b.id,
            name: b.name,
            author: b.author,
            color: b.color,
            description: b.description,
            code: b.code
          });
        }
      }
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch (e) {
      // Ignore storage quota / privacy mode errors
    }
  }

  /**
   * Register a bot packaged inside bots/builtin_pack.js
   */
  function registerPackedBot(item) {
    if (!item || !item.code) return null;
    try {
      const compiled = compileBotCode(item.code);
      return register({
        id: item.id || ('pack_' + order.length),
        name: item.name || compiled.detectedName || 'Packed AI',
        author: item.author || compiled.detectedAuthor || '内置分享',
        color: item.color || compiled.detectedColor || PALETTE[order.length % PALETTE.length],
        description: item.description || compiled.detectedDescription || '内置分享 AI 算法',
        builtin: true,
        code: compiled.cleanedCode,
        decide: compiled.decide
      });
    } catch (err) {
      console.warn('Failed to register packed bot:', item && item.name, err);
      return null;
    }
  }

  /**
   * Export all currently loaded bots (built-in + custom) into a single drop-in bots/builtin_pack.js
   */
  function exportBuiltinPackJS() {
    const all = getAll();
    const payload = all.map((b) => ({
      id: b.id,
      name: b.name,
      author: b.author,
      color: b.color,
      description: b.description,
      code: b.code
    })).filter((b) => !!b.code);

    const json = JSON.stringify(payload, null, 2);
    return [
      '/**',
      ' * TANK ARENA — Built-in Shareable AI Pack',
      ' * 生成时间: ' + new Date().toLocaleString(),
      ' * 包含 AI 数量: ' + payload.length + ' (' + payload.map((b) => b.name).join(', ') + ')',
      ' * 将此文件放入 tank-arena/bots/builtin_pack.js 覆盖原文件即可分享给他人直接使用！',
      ' */',
      '(function initBotAPI(global) {',
      '  "use strict";',
      '  if (!global.TankArenaBots) return;',
      '  const PACKED_BOTS = ' + json + ';',
      '  PACKED_BOTS.forEach(function (item) {',
      '    global.TankArenaBots.registerPackedBot(item);',
      '  });',
      '})(window);',
      ''
    ].join('\n');
  }

  function loadCustomBots() {
    try {
      const raw = global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        // Avoid duplicating a bot that is already loaded from bots/builtin_pack.js
        const existingById = registry.get(item.id);
        if (existingById && existingById.builtin) continue;
        const dupByNameCode = getAll().some((b) => b.builtin && b.name === item.name && b.code === item.code);
        if (dupByNameCode) continue;
        try {
          const compiled = compileBotCode(item.code);
          register({
            id: item.id,
            name: item.name,
            author: item.author,
            color: item.color,
            description: item.description,
            builtin: false,
            code: compiled.cleanedCode,
            decide: compiled.decide
          });
        } catch (err) {
          console.warn('Skipped broken saved bot:', item.name, err);
        }
      }
    } catch (e) {
      // Ignore parse errors
    }
  }

  /**
   * Safely invoke bot.decide(obs) with error isolation & action normalization
   */
  function safeInvoke(tank, obs) {
    const t0 = performance.now();
    try {
      const out = tank.bot.decide(obs);
      const dtMs = performance.now() - t0;
      tank.totalThinkMs += dtMs;
      tank.thinkTicks++;
      if (!out || typeof out !== 'object') {
        return { throttle: 0, turn: 0, shoot: false };
      }
      const rawThrottle = out.throttle !== undefined ? out.throttle : out.move;
      const rawTurn = out.turn !== undefined ? out.turn : out.rotate;
      const rawShoot = out.shoot !== undefined ? out.shoot : out.fire;
      return {
        throttle: Number.isFinite(Number(rawThrottle)) ? clamp(Number(rawThrottle), -1, 1) : 0,
        turn: Number.isFinite(Number(rawTurn)) ? clamp(Number(rawTurn), -1, 1) : 0,
        shoot: Boolean(rawShoot)
      };
    } catch (err) {
      tank.lastError = err && err.message ? err.message : String(err);
      tank.errorCount++;
      return { throttle: 0, turn: 0, shoot: false };
    }
  }

  function getAll() {
    return order.map((id) => registry.get(id)).filter(Boolean);
  }

  function getById(id) {
    return registry.get(id) || null;
  }

  global.TankArenaBots = {
    PALETTE,
    register,
    registerPackedBot,
    updateBotColor,
    exportBuiltinPackJS,
    addCustomBot,
    removeCustomBot,
    loadCustomBots,
    compileBotCode,
    validateBotFunction,
    safeInvoke,
    getAll,
    getById
  };
  global.__tankArenaInitBotAPI = initBotAPI;
})(typeof self !== 'undefined' ? self : window);
