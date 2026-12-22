/**
 * Deterministic Seeded PRNG (Mulberry32)
 * Ensures identical seeds produce identical mazes, spawns, and replays.
 */
(function initPRNG(global) {
  'use strict';

  function createPRNG(seed) {
    let a = (seed >>> 0) || 1;
    return {
      seed: a,
      next: function () {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      },
      range: function (min, max) {
        return min + this.next() * (max - min);
      },
      int: function (min, maxExclusive) {
        return Math.floor(this.range(min, maxExclusive));
      },
      shuffle: function (arr) {
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(this.next() * (i + 1));
          const tmp = arr[i];
          arr[i] = arr[j];
          arr[j] = tmp;
        }
        return arr;
      }
    };
  }

  global.TankArenaPRNG = { create: createPRNG };
  global.__tankArenaInitPRNG = initPRNG;
})(typeof self !== 'undefined' ? self : window);
