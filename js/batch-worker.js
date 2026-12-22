/**
 * TANK ARENA — Multi-Core Headless Batch Simulation Worker
 * - Runs 100% deterministic Engine matches in parallel across CPU cores
 * - Works natively via `new Worker('js/batch-worker.js')` on HTTP(S)
 * - Also exports `window.__tankArenaBatchWorkerMain` so `file://index.html`
 *   can spawn an identical in-memory Blob Worker with zero build step!
 */
(function initBatchWorker(global) {
  'use strict';

  function batchWorkerMain(scope) {
    // When loaded directly as a classic Worker script over HTTP(S), load engine dependencies once
    if (typeof scope.importScripts === 'function' && !scope.TankArenaEngine) {
      scope.importScripts('./prng.js', './maze.js', './physics.js', './bot-api.js');
    }

    let workerId = 0;
    let mapPreset = 'small';
    let powerupsEnabled = true;
    let compiledParticipants = [];

    scope.onmessage = function (e) {
      const msg = e.data;
      if (!msg || !msg.type) return;

      if (msg.type === 'init') {
        workerId = msg.workerId || 0;
        mapPreset = msg.mapPreset || 'small';
        powerupsEnabled = msg.powerupsEnabled !== undefined ? !!msg.powerupsEnabled : true;
        try {
          compiledParticipants = (msg.participants || []).map(function (p) {
            const compiled = scope.TankArenaBots.compileBotCode(p.code);
            return {
              id: p.id,
              name: p.name,
              color: p.color,
              isHuman: false,
              maxHp: p.maxHp || 1,
              noSelfDamage: !!p.noSelfDamage,
              bot: {
                id: p.id,
                name: p.name,
                decide: compiled.decide
              }
            };
          });
          scope.postMessage({ type: 'ready', workerId: workerId });
        } catch (err) {
          scope.postMessage({
            type: 'init_error',
            workerId: workerId,
            error: err && err.message ? err.message : String(err)
          });
        }
        return;
      }

      if (msg.type === 'run') {
        const Engine = scope.TankArenaEngine;
        const m = Engine.createMatch({
          mapPreset: mapPreset,
          seed: msg.seed,
          participants: compiledParticipants,
          powerupsEnabled: powerupsEnabled,
          headless: true
        });
        let guard = 0;
        while (!m.finished && guard < 8000) {
          Engine.stepMatch(m);
          guard++;
        }
        scope.postMessage({
          type: 'result',
          workerId: workerId,
          jobIndex: msg.jobIndex,
          match: {
            seed: m.seed,
            mapPreset: m.mapPreset,
            powerupsEnabled: m.powerupsEnabled,
            winnerId: m.winnerId,
            isDraw: m.isDraw,
            finishReason: m.finishReason,
            timeElapsed: m.timeElapsed,
            tanks: m.tanks.map(function (t) {
              return {
                id: t.id,
                name: t.name,
                color: t.color,
                kills: t.kills,
                suicides: t.suicides
              };
            })
          }
        });
      }
    };
  }

  // Expose factory on main window for file:// Blob Worker fallback; auto-start inside Worker
  if (typeof global.document !== 'undefined') {
    global.__tankArenaBatchWorkerMain = batchWorkerMain;
  } else {
    batchWorkerMain(global);
  }
})(typeof self !== 'undefined' ? self : window);
