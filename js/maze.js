/**
 * Tank Trouble Grid Maze Generator
 * Generates classic 1:1 Tank Trouble style mazes:
 * - Connected spanning tree via randomized DFS
 * - Strategic loop carving (~22% interior walls removed) for tactical flanks & ricochets
 * - Exposes exact wall segments, Minkowski AABBs, and cell adjacency grid for AI bots
 */
(function initMaze(global) {
  'use strict';

  const MAP_PRESETS = {
    small:  { id: 'small',  label: 'SMALL MAP (9×5)',   cols: 9,  rows: 5, cellSize: 96, wallThickness: 4, loopRatio: 0.22 },
    medium: { id: 'medium', label: 'MEDIUM MAP (11×7)', cols: 11, rows: 7, cellSize: 80, wallThickness: 4, loopRatio: 0.24 },
    large:  { id: 'large',  label: 'LARGE MAP (13×8)',  cols: 13, rows: 8, cellSize: 68, wallThickness: 4, loopRatio: 0.26 }
  };

  function generateMaze(presetId, seed) {
    const preset = MAP_PRESETS[presetId] || MAP_PRESETS.small;
    const rng = global.TankArenaPRNG.create(seed);
    const { cols, rows, cellSize, wallThickness, loopRatio } = preset;

    // hWalls[r][c] = true means horizontal wall on the TOP edge of cell (r, c), r in [0..rows], c in [0..cols-1]
    // vWalls[r][c] = true means vertical wall on the LEFT edge of cell (r, c), r in [0..rows-1], c in [0..cols]
    const hWalls = Array.from({ length: rows + 1 }, () => Array(cols).fill(true));
    const vWalls = Array.from({ length: rows }, () => Array(cols + 1).fill(true));
    const visited = Array.from({ length: rows }, () => Array(cols).fill(false));

    // Randomized iterative DFS to carve a perfect spanning tree
    const startR = rng.int(0, rows);
    const startC = rng.int(0, cols);
    const stack = [[startR, startC]];
    visited[startR][startC] = true;

    const dirs = [
      { dr: -1, dc: 0, type: 'h', wr: 0, wc: 0 }, // Up
      { dr: 1,  dc: 0, type: 'h', wr: 1, wc: 0 }, // Down
      { dr: 0,  dc: -1, type: 'v', wr: 0, wc: 0 }, // Left
      { dr: 0,  dc: 1,  type: 'v', wr: 0, wc: 1 }  // Right
    ];

    while (stack.length > 0) {
      const [r, c] = stack[stack.length - 1];
      const neighbors = [];
      for (let i = 0; i < 4; i++) {
        const d = dirs[i];
        const nr = r + d.dr;
        const nc = c + d.dc;
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !visited[nr][nc]) {
          neighbors.push({ nr, nc, d });
        }
      }
      if (neighbors.length === 0) {
        stack.pop();
      } else {
        const pick = neighbors[rng.int(0, neighbors.length)];
        if (pick.d.type === 'h') {
          hWalls[r + pick.d.wr][c + pick.d.wc] = false;
        } else {
          vWalls[r + pick.d.wr][c + pick.d.wc] = false;
        }
        visited[pick.nr][pick.nc] = true;
        stack.push([pick.nr, pick.nc]);
      }
    }

    // Collect remaining interior walls and remove a fraction to form Tank Trouble corridors & rooms
    const interiorWalls = [];
    for (let r = 1; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (hWalls[r][c]) interiorWalls.push({ type: 'h', r, c });
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 1; c < cols; c++) {
        if (vWalls[r][c]) interiorWalls.push({ type: 'v', r, c });
      }
    }

    rng.shuffle(interiorWalls);
    const removeCount = Math.floor(interiorWalls.length * loopRatio);
    for (let i = 0; i < removeCount; i++) {
      const w = interiorWalls[i];
      if (w.type === 'h') hWalls[w.r][w.c] = false;
      else vWalls[w.r][w.c] = false;
    }

    // Merge contiguous collinear wall segments for fast collision & clean rendering
    const walls = [];
    const halfT = wallThickness / 2;

    // Horizontal segments
    for (let r = 0; r <= rows; r++) {
      let c = 0;
      while (c < cols) {
        if (!hWalls[r][c]) {
          c++;
          continue;
        }
        const start = c;
        while (c < cols && hWalls[r][c]) c++;
        const x1 = start * cellSize;
        const x2 = c * cellSize;
        const y = r * cellSize;
        walls.push({
          x1, y1: y, x2, y2: y,
          orientation: 'h',
          minX: x1 - halfT,
          maxX: x2 + halfT,
          minY: y - halfT,
          maxY: y + halfT
        });
      }
    }

    // Vertical segments
    for (let c = 0; c <= cols; c++) {
      let r = 0;
      while (r < rows) {
        if (!vWalls[r][c]) {
          r++;
          continue;
        }
        const start = r;
        while (r < rows && vWalls[r][c]) r++;
        const x = c * cellSize;
        const y1 = start * cellSize;
        const y2 = r * cellSize;
        walls.push({
          x1: x, y1, x2: x, y2,
          orientation: 'v',
          minX: x - halfT,
          maxX: x + halfT,
          minY: y1 - halfT,
          maxY: y2 + halfT
        });
      }
    }

    // Build per-cell openness lookup for fast AI BFS/A* pathfinding
    // grid[r][c] = { top, right, bottom, left } (true if wall exists)
    const grid = Array.from({ length: rows }, (_, r) =>
      Array.from({ length: cols }, (_, c) => ({
        top: hWalls[r][c],
        bottom: hWalls[r + 1][c],
        left: vWalls[r][c],
        right: vWalls[r][c + 1]
      }))
    );

    return {
      presetId: preset.id,
      label: preset.label,
      seed,
      cols,
      rows,
      cellSize,
      wallThickness,
      width: cols * cellSize,
      height: rows * cellSize,
      walls,
      grid,
      hWalls,
      vWalls
    };
  }

  /**
   * Pick well-spaced random spawn cells for N tanks using greedy farthest-point sampling
   */
  function pickSpawnPoints(maze, count, seed) {
    const rng = global.TankArenaPRNG.create((seed ^ 0x9e3779b9) >>> 0);
    const cells = [];
    for (let r = 0; r < maze.rows; r++) {
      for (let c = 0; c < maze.cols; c++) {
        cells.push({ r, c });
      }
    }
    rng.shuffle(cells);

    const chosen = [cells[0]];
    while (chosen.length < count && chosen.length < cells.length) {
      let bestCell = null;
      let bestMinDist = -1;
      for (let i = 0; i < cells.length; i++) {
        const cand = cells[i];
        let already = false;
        let minDist = Infinity;
        for (let j = 0; j < chosen.length; j++) {
          const ch = chosen[j];
          if (ch.r === cand.r && ch.c === cand.c) {
            already = true;
            break;
          }
          const d = Math.hypot(ch.r - cand.r, ch.c - cand.c);
          if (d < minDist) minDist = d;
        }
        if (already) continue;
        // Slight random jitter to keep tie-breaking varied
        const score = minDist + rng.next() * 0.35;
        if (score > bestMinDist) {
          bestMinDist = score;
          bestCell = cand;
        }
      }
      if (!bestCell) break;
      chosen.push(bestCell);
    }

    return chosen.map((cell) => ({
      x: (cell.c + 0.5) * maze.cellSize,
      y: (cell.r + 0.5) * maze.cellSize,
      angle: rng.range(-Math.PI, Math.PI),
      col: cell.c,
      row: cell.r
    }));
  }

  global.TankArenaMaze = {
    PRESETS: MAP_PRESETS,
    generate: generateMaze,
    pickSpawnPoints
  };
  global.__tankArenaInitMaze = initMaze;
})(typeof self !== 'undefined' ? self : window);
