// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261129 — V2.
//
// Two-phase search (Kociemba's subgroup method) written for this entry:
// a cubie cube, the usual coordinates (twist, flip, slice and the phase-2
// permutation coordinates), exact pruning tables grown by breadth-first
// search from the solved cube's own coordinate values, and an IDA* search
// in two stages per cube:
//
//   1. a quick pass over all three choice of U/D axis, taking the first
//      solution each axis offers, so the axes can be ranked cheaply;
//   2. a beat-it pass: for the standing best length, the search looks
//      only for something shorter, splitting the target into a phase-1
//      part and a phase-2 part around the split the method usually
//      lands on, and trying phase 2 from each landing's own distance
//      upward, so the node budget is spent where shorter solutions
//      actually live instead of on padded exact-length trees.
//
// Every budget is a node count, never a clock reading, and all iteration
// orders are fixed, so two runs of the program write byte-identical
// answers. Node 22, no dependencies.
//
// Usage: node main.ts — reads /input/<id>/cube.txt (or MAKEFUN_INPUT_DIR)
// and writes /output/<id>/solution.txt (or MAKEFUN_OUTPUT_DIR).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------- cubie cube
// Corner slots in Kociemba's order URF UFL ULB UBR DFR DLF DBL DRB and
// edge slots UR UF UL UB DR DF DL DB FR FL BL BR. A move is face*3+power
// with faces U R F D L B = 0..5 and power 0, 1, 2 for quarter, half and
// counter-clockwise quarter turns.
const FACE_LETTERS = 'URFDLB';
const FACE_TURN = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function solvedCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function applyCorners(c, t) {
  const cp = new Array(8);
  const co = new Array(8);
  for (let i = 0; i < 8; i++) {
    cp[i] = c.cp[t.cp[i]];
    co[i] = (c.co[t.cp[i]] + t.co[i]) % 3;
  }
  c.cp = cp;
  c.co = co;
}
function applyEdges(c, t) {
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 12; i++) {
    ep[i] = c.ep[t.ep[i]];
    eo[i] = (c.eo[t.ep[i]] + t.eo[i]) % 2;
  }
  c.ep = ep;
  c.eo = eo;
}
function applyMove(c, m) {
  const t = FACE_TURN[(m / 3) | 0];
  for (let k = 0, n = (m % 3) + 1; k < n; k++) {
    applyCorners(c, t);
    applyEdges(c, t);
  }
}
const moveLabel = (m) => FACE_LETTERS[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ------------------------------------------------------------ facelet I/O
// Facelets are numbered in Kociemba's order: faces U R F D L B, each nine
// stickers row by row as the face is looked at. These two tables say which
// facelets make up each corner and edge slot, in slot order.
const CORNER_STICKERS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_STICKERS = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_HOME = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_HOME = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let f = 0; f < 6; f++) if (s[9 * f + 4] !== FACE_LETTERS[f]) return null;
  const c = solvedCube();
  const usedC = new Uint8Array(8);
  for (let slot = 0; slot < 8; slot++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_STICKERS[slot][ori]] !== 'U' && s[CORNER_STICKERS[slot][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const want = s[CORNER_STICKERS[slot][ori]] + s[CORNER_STICKERS[slot][(ori + 1) % 3]] + s[CORNER_STICKERS[slot][(ori + 2) % 3]];
    const cubie = CORNER_HOME.indexOf(want);
    if (cubie < 0 || usedC[cubie]) return null;
    usedC[cubie] = 1;
    c.cp[slot] = cubie;
    c.co[slot] = ori;
  }
  const usedE = new Uint8Array(12);
  for (let slot = 0; slot < 12; slot++) {
    const a = s[EDGE_STICKERS[slot][0]];
    const b = s[EDGE_STICKERS[slot][1]];
    let cubie = EDGE_HOME.indexOf(a + b);
    let ori = 0;
    if (cubie < 0) {
      cubie = EDGE_HOME.indexOf(b + a);
      ori = 1;
    }
    if (cubie < 0 || usedE[cubie]) return null;
    usedE[cubie] = 1;
    c.ep[slot] = cubie;
    c.eo[slot] = ori;
  }
  return c;
}

// ------------------------------------------------------- whole-cube turns
// The two-phase method favours one axis. A cube can also be solved with
// the F/B axis or the R/L axis as its U/D axis: rotate the facelet string
// in space, solve that, and rename the answer's faces back. A facelet's
// place in space follows the drawn net (U up, F facing the reader); each
// rotation below is a rigid turn of those coordinates, and the letter
// renaming is the same turn applied to the face normals.
const NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const STICKER_POS = [];
const STICKER_NOR = [];
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let col = 0; col < 3; col++) {
      if (f === 0) STICKER_POS.push([col - 1, 1, r - 1]);
      else if (f === 1) STICKER_POS.push([1, 1 - r, 1 - col]);
      else if (f === 2) STICKER_POS.push([col - 1, 1 - r, 1]);
      else if (f === 3) STICKER_POS.push([col - 1, -1, 1 - r]);
      else if (f === 4) STICKER_POS.push([-1, 1 - r, col - 1]);
      else STICKER_POS.push([1 - col, 1 - r, -1]);
      STICKER_NOR.push(NORMAL[f]);
    }
  }
}
const STICKER_INDEX = new Map(STICKER_POS.map((p, i) => [p.join(',') + '|' + STICKER_NOR[i].join(','), i]));

function makeAxis(rot) {
  if (rot === null) return null;
  const target = new Array(54);
  for (let i = 0; i < 54; i++) {
    target[i] = STICKER_INDEX.get(rot(STICKER_POS[i]).join(',') + '|' + rot(STICKER_NOR[i]).join(','));
  }
  const rename = {};
  const inverse = {};
  for (let f = 0; f < 6; f++) {
    const n = rot(NORMAL[f]);
    for (let g = 0; g < 6; g++) {
      if (NORMAL[g][0] === n[0] && NORMAL[g][1] === n[1] && NORMAL[g][2] === n[2]) {
        rename[FACE_LETTERS[f]] = FACE_LETTERS[g];
        inverse[FACE_LETTERS[g]] = FACE_LETTERS[f];
      }
    }
  }
  return { target, rename, inverse };
}
const AXES = [
  null,
  makeAxis((p) => [p[0], -p[2], p[1]]),
  makeAxis((p) => [-p[1], p[0], p[2]]),
];
function rotateString(s, axis) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[axis.target[i]] = axis.rename[s[i]];
  return out.join('');
}
function unrotateMove(m, axis) {
  return FACE_LETTERS.indexOf(axis.inverse[FACE_LETTERS[(m / 3) | 0]]) * 3 + (m % 3);
}

// -------------------------------------------------------------- coordinates
function choose(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let v = 1;
  for (let i = 0; i < k; i++) {
    v = (v * (n - i)) / (i + 1);
  }
  return v;
}
function factorial(n) {
  let v = 1;
  for (let i = 2; i <= n; i++) v *= i;
  return v;
}

// Twist and flip: the orientation vectors read as base-3 / base-2 numbers.
const twistCoord = {
  size: 2187,
  get(c) {
    let v = 0;
    for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
    return v;
  },
  set(c, v) {
    let sum = 0;
    for (let i = 6; i >= 0; i--) {
      c.co[i] = v % 3;
      sum += c.co[i];
      v = (v / 3) | 0;
    }
    c.co[7] = (3 - (sum % 3)) % 3;
  },
};
const flipCoord = {
  size: 2048,
  get(c) {
    let v = 0;
    for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
    return v;
  },
  set(c, v) {
    let sum = 0;
    for (let i = 10; i >= 0; i--) {
      c.eo[i] = v % 2;
      sum += c.eo[i];
      v = (v / 2) | 0;
    }
    c.eo[11] = (2 - (sum % 2)) % 2;
  },
};

// A subset-permutation coordinate: the cubies lo..hi of one kind, ranked
// as (which slots they occupy) x (their order in slot order). Slots the
// subset does not occupy are set to -1, which the move tables tolerate.
// Only consistent get/set pairs are needed: every table below is built
// through them, and the pruning searches are seeded from the solved
// cube's own values, so no ranking convention is assumed anywhere.
function subsetCoord(isCorner, lo, hi) {
  const N = isCorner ? 8 : 12;
  const n = hi - lo + 1;
  const fn = factorial(n);
  return {
    size: choose(N, n) * fn,
    get(c) {
      const p = isCorner ? c.cp : c.ep;
      let comb = 0;
      let x = 0;
      const seq = new Array(n);
      for (let j = 0; j < N; j++) {
        if (p[j] >= lo && p[j] <= hi) {
          comb += choose(j, x + 1);
          seq[x] = p[j] - lo;
          x++;
        }
      }
      let rank = 0;
      for (let i = 0; i < n; i++) {
        let smaller = 0;
        for (let k = i + 1; k < n; k++) if (seq[k] < seq[i]) smaller++;
        rank = rank * (n - i) + smaller;
      }
      return comb * fn + rank;
    },
    set(c, idx) {
      const p = isCorner ? c.cp : c.ep;
      let rank = idx % fn;
      let comb = (idx / fn) | 0;
      const free = [];
      for (let i = 0; i < n; i++) free.push(i);
      const seq = new Array(n);
      for (let i = 0; i < n; i++) {
        const f = factorial(n - 1 - i);
        const k = (rank / f) | 0;
        rank -= k * f;
        seq[i] = free.splice(k, 1)[0];
      }
      const pos = new Array(n);
      let bound = N - 1;
      for (let i = n - 1; i >= 0; i--) {
        let j = bound;
        while (choose(j, i + 1) > comb) j--;
        pos[i] = j;
        comb -= choose(j, i + 1);
        bound = j - 1;
      }
      for (let j = 0; j < N; j++) p[j] = -1;
      for (let i = 0; i < n; i++) p[pos[i]] = seq[i] + lo;
    },
  };
}

const sliceCoord = subsetCoord(false, 8, 11); // FR FL BL BR: comb x order
const corners6Coord = subsetCoord(true, 0, 5); // URF..DLF permutations
const edges6Coord = subsetCoord(false, 0, 5); // UR..DF, subgroup range only
const edgesA = subsetCoord(false, 0, 2); // UR UF UL
const edgesB = subsetCoord(false, 3, 5); // UB DR DF
const N_SLICE_COMB = 495;
const N_SLICE_ORD = 24;
const N_EDGES6_SUB = 20160; // edges6Coord values inside the subgroup
const N_CORNERS6 = 20160;

function cornerParityOf(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ------------------------------------------------------------------- tables
const PHASE2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_PHASE2 = new Uint8Array(18);
for (const m of PHASE2_MOVES) IS_PHASE2[m] = 1;
const PARITY_FLIP = new Uint8Array(18);
for (let m = 0; m < 18; m++) PARITY_FLIP[m] = m % 3 === 1 ? 0 : 1;

const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
function successors(moves, lastFace) {
  const out = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    if (lastFace === 6 || (f !== lastFace && f !== lastFace - 3)) out.push(m);
  }
  return out;
}
const NEXT_P1 = Array.from({ length: 7 }, (_, l) => successors(ALL_MOVES, l));
const NEXT_P2 = Array.from({ length: 7 }, (_, l) => successors(PHASE2_MOVES, l));

const TB = {};
function buildMoveTable(coord, limit) {
  const size = limit ?? coord.size;
  const table = new Int32Array(size * 18);
  const cube = solvedCube();
  for (let i = 0; i < size; i++) {
    coord.set(cube, i);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        applyMove(cube, f * 3);
        table[i * 18 + f * 3 + k] = coord.get(cube);
      }
      applyMove(cube, f * 3);
    }
  }
  return table;
}

// Exact distances in a projected coordinate space, by breadth-first
// search outward from the seed state. step(idx, m) is the projection's
// transition under move m; only states reachable from the seed occur.
function buildPruning(size, seed, moves, step) {
  const dist = new Uint8Array(size).fill(255);
  dist[seed] = 0;
  let frontier = [seed];
  for (let depth = 0; frontier.length > 0; depth++) {
    const next = [];
    for (const idx of frontier) {
      for (const m of moves) {
        const j = step(idx, m);
        if (dist[j] === 255) {
          dist[j] = depth + 1;
          next.push(j);
        }
      }
    }
    frontier = next;
  }
  return dist;
}

function buildTables() {
  if (TB.ready) return;
  TB.twist = buildMoveTable(twistCoord);
  TB.flip = buildMoveTable(flipCoord);
  TB.slice = buildMoveTable(sliceCoord);
  TB.corners6 = buildMoveTable(corners6Coord);
  TB.edges6 = buildMoveTable(edges6Coord, N_EDGES6_SUB);
  TB.edgesA = buildMoveTable(edgesA);
  TB.edgesB = buildMoveTable(edgesB);
  // Merging the two 3-edge coordinates into the 6-edge one. Inside the
  // subgroup each 3-edge coordinate is under 336; -1 marks an overlap,
  // which subgroup states never have.
  TB.merge = new Int32Array(336 * 336).fill(-1);
  const a = solvedCube();
  const b = solvedCube();
  for (let x = 0; x < 336; x++) {
    edgesA.set(a, x);
    for (let y = 0; y < 336; y++) {
      edgesB.set(b, y);
      let clash = false;
      for (let i = 0; i < 12; i++) {
        if (a.ep[i] !== -1 && b.ep[i] !== -1) {
          clash = true;
          break;
        }
      }
      if (clash) continue;
      const merged = solvedCube();
      for (let i = 0; i < 12; i++) merged.ep[i] = a.ep[i] !== -1 ? a.ep[i] : b.ep[i];
      TB.merge[x * 336 + y] = edges6Coord.get(merged);
    }
  }
  // Seeds: the solved cube's own coordinate values.
  const home = solvedCube();
  const homeSlice = sliceCoord.get(home);
  const homeComb = (homeSlice / N_SLICE_ORD) | 0;
  const homeOrd = homeSlice % N_SLICE_ORD;
  TB.homeComb = homeComb;
  // Phase 1 projections: (twist, slice combination) and (flip, slice
  // combination). A projection's transition follows the full slice
  // coordinate of a representative whose order part is 0.
  TB.pruneTwist = buildPruning(N_SLICE_COMB * 2187, homeComb, ALL_MOVES, (idx, m) => {
    const slice = idx % N_SLICE_COMB;
    const twist = (idx / N_SLICE_COMB) | 0;
    return TB.twist[twist * 18 + m] * N_SLICE_COMB + ((TB.slice[slice * N_SLICE_ORD * 18 + m] / N_SLICE_ORD) | 0);
  });
  TB.pruneFlip = buildPruning(N_SLICE_COMB * 2048, homeComb, ALL_MOVES, (idx, m) => {
    const slice = idx % N_SLICE_COMB;
    const flip = (idx / N_SLICE_COMB) | 0;
    return TB.flip[flip * 18 + m] * N_SLICE_COMB + ((TB.slice[slice * N_SLICE_ORD * 18 + m] / N_SLICE_ORD) | 0);
  });
  // Phase 2 projections: (permutation coordinate, slice order, parity).
  // In phase 2 the slice combination never leaves home, so a state is
  // represented by homeComb x 24 + slice order in the slice coordinate.
  const stepP2 = (table) => (idx, m) => {
    const parity = idx % 2;
    const rest = (idx / 2) | 0;
    const ord = rest % N_SLICE_ORD;
    const coord = (rest / N_SLICE_ORD) | 0;
    const ordNext = TB.slice[(homeComb * N_SLICE_ORD + ord) * 18 + m] % N_SLICE_ORD;
    return (table[coord * 18 + m] * N_SLICE_ORD + ordNext) * 2 + (parity ^ PARITY_FLIP[m]);
  };
  TB.pruneCorners = buildPruning(N_CORNERS6 * N_SLICE_ORD * 2, (corners6Coord.get(home) * N_SLICE_ORD + homeOrd) * 2, PHASE2_MOVES, stepP2(TB.corners6));
  TB.pruneEdges = buildPruning(N_EDGES6_SUB * N_SLICE_ORD * 2, (edges6Coord.get(home) * N_SLICE_ORD + homeOrd) * 2, PHASE2_MOVES, stepP2(TB.edges6));
  TB.ready = true;
}

// ------------------------------------------------------------------- search
// Node budgets only; the search never reads the clock, so its answers do
// not depend on the machine's speed.
const QUICK_AXIS_NODES = 1500000;
const BEAT_NODES = 18000000;
const SPLIT_NODES = 4500000;
const CUBE_NODES = 70000000;
const MAX_PHASE1 = 13;
const MIN_LENGTH = 14;

const path = new Int8Array(40);
let nodesTotal = 0;
let nodesPhase = 0;
let phaseCap = 0;
let splitCap = Number.MAX_SAFE_INTEGER;
let cubeCap = CUBE_NODES;
let bailed = false;

function distPhase1(flip, twist, sliceComb) {
  const a = TB.pruneTwist[twist * N_SLICE_COMB + sliceComb];
  const b = TB.pruneFlip[flip * N_SLICE_COMB + sliceComb];
  return a > b ? a : b;
}
function distPhase2(edges6, corners6, sliceOrd, parity) {
  const a = TB.pruneEdges[(edges6 * N_SLICE_ORD + sliceOrd) * 2 + parity];
  const b = TB.pruneCorners[(corners6 * N_SLICE_ORD + sliceOrd) * 2 + parity];
  return a > b ? a : b;
}

// Phase 2: search a solution of exactly `togo` moves, path written at
// path[depth..]. Returns true when one is found.
function searchPhase2(depth, togo, edges6, corners6, slice, parity, lastFace) {
  if (bailed) return false;
  if (nodesTotal >= cubeCap || nodesPhase >= phaseCap || nodesPhase >= splitCap) {
    bailed = true;
    return false;
  }
  nodesTotal++;
  nodesPhase++;
  const d = distPhase2(edges6, corners6, slice % N_SLICE_ORD, parity);
  if (d > togo) return false;
  if (togo === 0) return d === 0;
  const moves = NEXT_P2[lastFace];
  for (let k = 0; k < moves.length; k++) {
    const m = moves[k];
    path[depth] = m;
    if (
      searchPhase2(
        depth + 1, togo - 1,
        TB.edges6[edges6 * 18 + m], TB.corners6[corners6 * 18 + m],
        TB.slice[slice * 18 + m], parity ^ PARITY_FLIP[m], (m / 3) | 0,
      )
    ) {
      return true;
    }
    if (bailed) return false;
  }
  return false;
}

// Phase 1: enumerate the paths of exactly d1 moves that land in the
// subgroup, carrying the phase-2 coordinates along incrementally (all
// scalars — this loop is the hot one). onHit is called at each landing
// with the landing's coordinates; its true return stops the search.
// The last phase-1 move is never a phase-2 move (the same string would
// be found again with that move counted in phase 2).
function searchPhase1(depth, d1, flip, twist, slice, corners6, edgesA, edgesB, parity, lastFace, onHit) {
  if (bailed) return true;
  if (nodesTotal >= cubeCap || nodesPhase >= phaseCap || nodesPhase >= splitCap) {
    bailed = true;
    return true;
  }
  nodesTotal++;
  nodesPhase++;
  const sliceComb = (slice / N_SLICE_ORD) | 0;
  if (depth === d1) {
    if (distPhase1(flip, twist, sliceComb) === 0 && (depth === 0 || !IS_PHASE2[path[depth - 1]])) {
      return onHit(edgesA, edgesB, corners6, slice, parity, lastFace);
    }
    return false;
  }
  if (distPhase1(flip, twist, sliceComb) > d1 - depth) return false;
  const moves = NEXT_P1[lastFace];
  for (let k = 0; k < moves.length; k++) {
    const m = moves[k];
    path[depth] = m;
    if (
      searchPhase1(
        depth + 1, d1,
        TB.flip[flip * 18 + m], TB.twist[twist * 18 + m], TB.slice[slice * 18 + m],
        TB.corners6[corners6 * 18 + m], TB.edgesA[edgesA * 18 + m], TB.edgesB[edgesB * 18 + m],
        parity ^ PARITY_FLIP[m], (m / 3) | 0, onHit,
      )
    ) {
      return true;
    }
  }
  return false;
}

// The phase-2 start state of a subgroup landing, or null on overlap.
function phase2Start(edgesA, edgesB, corners6, slice, parity, lastFace) {
  const edges6 = TB.merge[edgesA * 336 + edgesB];
  if (edges6 < 0) return null;
  return { edges6, corners6, slice, parity, lastFace };
}

function initialState(cube) {
  return {
    flip: flipCoord.get(cube),
    twist: twistCoord.get(cube),
    slice: sliceCoord.get(cube),
    corners6: corners6Coord.get(cube),
    edgesA: edgesA.get(cube),
    edgesB: edgesB.get(cube),
    parity: cornerParityOf(cube),
  };
}

// Stage 1 for one axis: the first solution found, smallest phase-1
// depth first and shortest phase 2 for that depth, accepting nothing
// over 22 moves — a landing whose phase 2 runs long is rejected, not
// accepted, so the quick pass never grabs a long phase-2 tail at a
// shallow depth. It stops at that first solution: improving it is
// stage 2's job, with better tools.
function quickSolve(cube) {
  const st0 = initialState(cube);
  let best = null;
  let bestLen = 23;
  let depthNow = 0;
  const onHit = (edgesA, edgesB, corners6, slice, parity) => {
    const lastFace = depthNow === 0 ? 6 : (path[depthNow - 1] / 3) | 0;
    const s2 = phase2Start(edgesA, edgesB, corners6, slice, parity, lastFace);
    if (s2 === null) return false;
    const d2min = distPhase2(s2.edges6, s2.corners6, s2.slice % N_SLICE_ORD, s2.parity);
    for (let d2 = d2min; depthNow + d2 < bestLen; d2++) {
      if (searchPhase2(depthNow, d2, s2.edges6, s2.corners6, s2.slice, s2.parity, s2.lastFace)) {
        best = Array.from(path.subarray(0, depthNow + d2));
        bestLen = depthNow + d2;
        return true;
      }
      if (bailed) return true;
    }
    return false;
  };
  nodesPhase = 0;
  phaseCap = QUICK_AXIS_NODES;
  for (let d1 = 0; d1 <= MAX_PHASE1 + 2 && !bailed; d1++) {
    if (d1 >= bestLen) break;
    depthNow = d1;
    searchPhase1(0, d1, st0.flip, st0.twist, st0.slice, st0.corners6, st0.edgesA, st0.edgesB, st0.parity, 6, onHit);
    if (best !== null) break;
  }
  return best === null ? null : { moves: best, len: bestLen };
}

// Stage 2 for one axis: find any solution shorter than `limit`, or
// null. The target is limit-1; phase-1 splits are tried around the
// split that usually lands (phase 2 taking about nine moves), and at
// each landing phase 2 is tried from its own distance upward — never
// at one fixed length, because an exact-length search far above a
// landing's real phase-2 distance wastes the budget exploring a tree
// that only padded solutions live in.
function tryBeat(cube, limit) {
  const st0 = initialState(cube);
  const target = limit - 1;
  let found = null;
  let depthNow = 0;
  const splits = [];
  for (let d1 = Math.max(0, target - 13); d1 <= Math.min(MAX_PHASE1, target); d1++) splits.push(d1);
  splits.sort((x, y) => Math.abs(x - (target - 9)) - Math.abs(y - (target - 9)) || x - y);
  const onHit = (edgesA, edgesB, corners6, slice, parity) => {
    const lastFace = depthNow === 0 ? 6 : (path[depthNow - 1] / 3) | 0;
    const s2 = phase2Start(edgesA, edgesB, corners6, slice, parity, lastFace);
    if (s2 === null) return false;
    const d2min = distPhase2(s2.edges6, s2.corners6, s2.slice % N_SLICE_ORD, s2.parity);
    for (let d2 = d2min; depthNow + d2 < limit; d2++) {
      if (searchPhase2(depthNow, d2, s2.edges6, s2.corners6, s2.slice, s2.parity, s2.lastFace)) {
        found = Array.from(path.subarray(0, depthNow + d2));
        return true;
      }
      if (bailed) return true;
    }
    return false;
  };
  nodesPhase = 0;
  phaseCap = BEAT_NODES;
  for (const d1 of splits) {
    if (found !== null) break;
    if (bailed && (nodesTotal >= cubeCap || nodesPhase >= phaseCap)) break;
    bailed = false;
    splitCap = nodesPhase + SPLIT_NODES;
    depthNow = d1;
    searchPhase1(0, d1, st0.flip, st0.twist, st0.slice, st0.corners6, st0.edgesA, st0.edgesB, st0.parity, 6, onHit);
  }
  splitCap = Number.MAX_SAFE_INTEGER;
  return found;
}

// The inverse of a cubie cube: solving it and reading the answer
// backwards (each move undone, in reverse order) solves the original.
// The inverse cube's two-phase landscape differs from the original's,
// so it is one more genuinely different place to look for short
// solutions, beside the three axes.
function invertCube(c) {
  const inv = solvedCube();
  for (let i = 0; i < 8; i++) inv.cp[c.cp[i]] = i;
  for (let i = 0; i < 8; i++) inv.co[i] = (3 - c.co[inv.cp[i]]) % 3;
  for (let i = 0; i < 12; i++) inv.ep[c.ep[i]] = i;
  for (let i = 0; i < 12; i++) inv.eo[i] = c.eo[inv.ep[i]];
  return inv;
}
const INVERSE_POWER = [2, 1, 0];
function invertSequence(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    out[i] = ((m / 3) | 0) * 3 + INVERSE_POWER[m % 3];
  }
  return out;
}

// Solve one facelet string: a quick pass over every viewpoint (three
// axes, each taken directly and inverted), then beat-it attempts
// rotating over the viewpoints in the order the quick pass ranked
// them, under one shared node budget for the cube.
function solveCubeString(facelets) {
  nodesTotal = 0;
  cubeCap = CUBE_NODES;
  bailed = false;
  const perAxis = [];
  for (let a = 0; a < 3; a++) {
    const axis = AXES[a];
    const s = axis === null ? facelets : rotateString(facelets, axis);
    const parsed = parseFacelets(s);
    if (parsed === null) continue;
    for (const flipped of [false, true]) {
      const cube = flipped ? invertCube(parsed) : parsed;
      const restore = (ms) => {
        const seq = flipped ? invertSequence(ms) : ms;
        return axis === null ? seq : seq.map((m) => unrotateMove(m, axis));
      };
      bailed = false;
      const q = quickSolve(cube);
      if (q === null) continue;
      perAxis.push({ cube, len: q.len, moves: restore(q.moves), restore });
      if (bailed && nodesTotal >= cubeCap) break;
    }
    if (bailed && nodesTotal >= cubeCap) break;
  }
  if (perAxis.length === 0) {
    // Fallback: one plain quick solve with the budget wide open.
    cubeCap = Number.MAX_SAFE_INTEGER;
    bailed = false;
    const cube = parseFacelets(facelets);
    const q = cube === null ? null : quickSolve(cube);
    return q === null ? null : q.moves;
  }
  perAxis.sort((x, y) => x.len - y.len);
  let best = perAxis[0].moves;
  let bestLen = perAxis[0].len;
  // Beat attempts rotate over the viewpoints: a length one viewpoint
  // cannot reach another sometimes can, cheaply, so no viewpoint may
  // spend the whole cube budget proving a length impossible before
  // the others have tried.
  let improved = true;
  while (improved && bestLen > MIN_LENGTH && nodesTotal < cubeCap) {
    improved = false;
    for (const entry of perAxis) {
      if (nodesTotal >= cubeCap) break;
      bailed = false;
      const got = tryBeat(entry.cube, bestLen);
      if (got === null) continue;
      entry.len = got.length;
      best = entry.restore(got);
      bestLen = got.length;
      improved = true;
    }
  }
  return best;
}

// -------------------------------------------------------------------- driver
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCubeString(facelets);
  if (moves === null) throw new Error(id + ': no solution found');
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(moveLabel).join(' ') + '\n');
}
