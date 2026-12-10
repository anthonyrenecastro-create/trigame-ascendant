// Navigation: A* (fail-clean), exact grid LOS, DDA raycast (all quadrants).
// Grid = array of strings; '#' blocked, anything else free. Cell [x,y],
// x = column, y = row. These contracts fix the foundation bugs audited in
// docs/FOUNDATION_AUDIT.md (no-path routing through walls, sampled LOS,
// single-quadrant DDA).

export const gridWidth = (grid) => grid[0].length;
export const gridHeight = (grid) => grid.length;
export function isBlocked(grid, x, y) {
  if (x < 0 || y < 0 || x >= gridWidth(grid) || y >= gridHeight(grid)) return true;
  return grid[y][x] === '#';
}

/** A* 4-connected. Returns [[x,y],...] incl. start+goal, or [] when no
 *  path exists or start/goal is blocked. Never routes through walls. */
export function astar(grid, start, goal) {
  const [sx, sy] = start, [gx, gy] = goal;
  if (isBlocked(grid, sx, sy) || isBlocked(grid, gx, gy)) return [];
  const W = gridWidth(grid), key = (x, y) => y * W + x;
  const gScore = new Map([[key(sx, sy), 0]]);
  const came = new Map();
  const heap = [[Math.abs(gx - sx) + Math.abs(gy - sy), sx, sy]];
  const push = (item) => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]]; i = p;
    }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        let l = 2 * i + 1, r = l + 1, s = i;
        if (l < heap.length && heap[l][0] < heap[s][0]) s = l;
        if (r < heap.length && heap[r][0] < heap[s][0]) s = r;
        if (s === i) break;
        [heap[s], heap[i]] = [heap[i], heap[s]]; i = s;
      }
    }
    return top;
  };
  const closed = new Set();
  while (heap.length) {
    const [, x, y] = pop();
    const k = key(x, y);
    if (closed.has(k)) continue;
    closed.add(k);
    if (x === gx && y === gy) {
      const path = [[x, y]];
      let cur = k;
      while (came.has(cur)) {
        cur = came.get(cur);
        path.push([cur % W, Math.floor(cur / W)]);
      }
      return path.reverse();
    }
    const g = gScore.get(k);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (isBlocked(grid, nx, ny)) continue;
      const nk = key(nx, ny), ng = g + 1;
      if (ng < (gScore.get(nk) ?? Infinity)) {
        gScore.set(nk, ng);
        came.set(nk, k);
        push([ng + Math.abs(gx - nx) + Math.abs(gy - ny), nx, ny]);
      }
    }
  }
  return [];
}

/** Exact line of sight between cell centres via grid DDA traversal of
 *  every crossed cell (no sampling, no tunnelling). Blocked target cell
 *  is not visible; the observer's own cell never blocks. */
export function lineOfSight(grid, a, b) {
  if (isBlocked(grid, b[0], b[1])) return false;
  const hit = castRayDDA(grid, [a[0] + 0.5, a[1] + 0.5],
    [b[0] - a[0], b[1] - a[1]], Math.hypot(b[0] - a[0], b[1] - a[1]) - 1e-9);
  return !hit.hit;
}

/** DDA raycast in cell units. origin/dir are [x,y]; dir need not be
 *  normalized. distance is along the normalized direction. Sign-aware
 *  initial side distances make all four quadrants correct (the audited
 *  foundation was correct in only one). side: 0 = vertical (x) wall face,
 *  1 = horizontal (y) wall face. */
export function castRayDDA(grid, origin, dir, maxDistance = 64) {
  const len = Math.hypot(dir[0], dir[1]);
  if (len === 0) return { hit: false, distance: Infinity, cell: null, side: -1 };
  const dx = dir[0] / len, dy = dir[1] / len;
  let cx = Math.floor(origin[0]), cy = Math.floor(origin[1]);
  const stepX = dx > 0 ? 1 : -1, stepY = dy > 0 ? 1 : -1;
  const deltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  const deltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
  let sideX = dx !== 0
    ? (dx > 0 ? (cx + 1 - origin[0]) : (origin[0] - cx)) * deltaX : Infinity;
  let sideY = dy !== 0
    ? (dy > 0 ? (cy + 1 - origin[1]) : (origin[1] - cy)) * deltaY : Infinity;
  let side = -1, distance = 0;
  for (let i = 0; i < 512; i++) {
    if (sideX < sideY) { distance = sideX; sideX += deltaX; cx += stepX; side = 0; }
    else { distance = sideY; sideY += deltaY; cy += stepY; side = 1; }
    if (distance > maxDistance) break;
    if (isBlocked(grid, cx, cy)) {
      return { hit: true, distance, cell: [cx, cy], side };
    }
  }
  return { hit: false, distance: Infinity, cell: null, side: -1 };
}
