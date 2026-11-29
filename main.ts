// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261129.
//
// Herbert Kociemba's two-phase algorithm, implemented from scratch in this
// file: a cubie model, the standard coordinates (corner twist, edge flip,
// slice-edge permutation, corner/edge permutations), move and pruning tables
// built at start-up, and a search that first finds a solution the fast way
// and then hunts for shorter ones by total length, bounded by node counts
// (never the clock), so two runs write the same bytes.
//
// Usage: node main.ts — reads /input/<id>/cube.txt (or MAKEFUN_INPUT_DIR)
// and writes /output/<id>/solution.txt (or MAKEFUN_OUTPUT_DIR).
// Node 22, no dependencies.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- the cube
// Corner slots URF UFL ULB UBR DFR DLF DBL DRB (0..7), edge slots
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A move is face*3 + power:
// power 0 a quarter turn, 1 a half turn, 2 a counter-clockwise quarter turn.
const FACES = 'URFDLB';
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

function freshCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

// this = this * m (m a BASIC face turn), corners then edges.
function cornerMultiply(c, m) {
  const cp = new Array(8);
  const co = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + m.co[to]) % 3;
  }
  c.cp = cp;
  c.co = co;
}
function edgeMultiply(c, m) {
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + m.eo[to]) % 2;
  }
  c.ep = ep;
  c.eo = eo;
}
// Applies move m (face*3 + power) to cube c.
function turn(c, m) {
  const face = BASIC[(m / 3) | 0];
  for (let k = 0; k <= m % 3; k++) {
    cornerMultiply(c, face);
    edgeMultiply(c, face);
  }
}

// ------------------------------------------------------- facelet string
// Kociemba order: faces U R F D L B, nine facelets each, row by row.
// Facelet indices of each corner (3) and edge (2), in slot order.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ------------------------------------------------- whole-cube orientations
// The two-phase search treats the U/D axis as special, so the same cube can
// be easier or harder under a different axis. Trying the other two axes
// (F/B and R/L on top) often finds a shorter solution. A re-oriented cube
// is the facelet string with its stickers moved (a 3D rotation of every
// facelet's position and normal) and its letters renamed by the same
// rotation; a move found on it maps back through the inverse renaming.
// Facelet 3D positions follow the net: U up, F toward the viewer.
const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FACELET_POS = [];
const FACELET_NORM = [];
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let x;
      let y;
      let z;
      if (f === 0) { x = c - 1; y = 1; z = r - 1; }
      else if (f === 1) { x = 1; y = 1 - r; z = 1 - c; }
      else if (f === 2) { x = c - 1; y = 1 - r; z = 1; }
      else if (f === 3) { x = c - 1; y = -1; z = 1 - r; }
      else if (f === 4) { x = -1; y = 1 - r; z = c - 1; }
      else { x = 1 - c; y = 1 - r; z = -1; }
      FACELET_POS.push([x, y, z]);
      FACELET_NORM.push(FACE_NORMALS[f]);
    }
  }
}
const FACELET_KEY = new Map(FACELET_POS.map((p, i) => [p.join(',') + '|' + FACELET_NORM[i].join(','), i]));
const ROT_X = (p) => [p[0], -p[2], p[1]]; // pitch forward: F/B axis on top
const ROT_Z = (p) => [-p[1], p[0], p[2]]; // roll right: R/L axis on top
// Letter renaming of the same rotations: the face a colour belonged to.
const PI_X = { U: 'F', F: 'D', D: 'B', B: 'U', R: 'R', L: 'L' };
const PI_Z = { R: 'U', D: 'R', L: 'D', U: 'L', F: 'F', B: 'B' };
const ORIENTS = [
  { rot: null, pi: null },
  { rot: ROT_X, pi: PI_X },
  { rot: ROT_Z, pi: PI_Z },
];

function rotateFacelets(s, rot, pi) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const j = FACELET_KEY.get(rot(FACELET_POS[i]).join(',') + '|' + rot(FACELET_NORM[i]).join(','));
    out[j] = pi[s[i]];
  }
  return out.join('');
}

// A move number of the re-oriented cube, back in the cube's own faces.
function unrotateMove(m, pi) {
  const inv = {};
  for (const k of Object.keys(pi)) inv[pi[k]] = k;
  return FACES.indexOf(inv[FACES[(m / 3) | 0]]) * 3 + (m % 3);
}

// ------------------------------------------------------------ coordinates
const cnk = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
};
const fact = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const rotLeft = (a, l, r) => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotRight = (a, l, r) => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

// Index of the permutation of cubies start..end of the corners or the
// edges: which slots they sit in (a combination index) times (end-start+1)!
// plus their order (a Lehmer code). fromEnd counts the combination from the
// far end, as the slice-edge coordinate needs.
function permIndex(corners, start, end, fromEnd) {
  const n = end - start;
  const maxB = fact(n + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  return {
    get(cube) {
      const perm = cube[name];
      const our = new Array(n + 1).fill(-1);
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (perm[j] >= start && perm[j] <= end) {
            a += cnk(maxAll - j, x + 1);
            our[n - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (perm[j] >= start && perm[j] <= end) {
            a += cnk(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = n; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) {
          rotLeft(our, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
    set(cube, index) {
      const our = [];
      for (let i = 0; i <= n; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= n; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotRight(our, 0, j);
          k--;
        }
      }
      let x = n;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const cc = cnk(maxAll - j, x + 1);
          if (a >= cc) {
            perm[j] = our[n - x];
            a -= cc;
            x--;
          }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const cc = cnk(j, x + 1);
          if (a >= cc) {
            perm[j] = our[x];
            a -= cc;
            x--;
          }
        }
      }
      return cube;
    },
  };
}

const COORD = {
  twist: {
    get(c) {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + c.co[i];
      return v;
    },
    set(c, v) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = v % 3;
        v = (v / 3) | 0;
        c.co[i] = ori;
        parity += ori;
      }
      c.co[7] = (3 - (parity % 3)) % 3;
      return c;
    },
  },
  flip: {
    get(c) {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + c.eo[i];
      return v;
    },
    set(c, v) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = v % 2;
        v = (v / 2) | 0;
        c.eo[i] = ori;
        parity += ori;
      }
      c.eo[11] = (2 - (parity % 2)) % 2;
      return c;
    },
  },
  URFtoDLF: permIndex(true, 0, 5),
  URtoUL: permIndex(false, 0, 2),
  UBtoDF: permIndex(false, 3, 5),
  URtoDF: permIndex(false, 0, 5),
  FRtoBR: permIndex(false, 8, 11, true),
};

const cornerParity = (c) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
};

// ------------------------------------------------------------------ tables
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE1 = 495; // which 4 edges sit in the middle slice
const N_SLICE2 = 24; // their order inside the slice
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;

const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face f (6 = no previous move): never the
// same face twice, and of an opposite pair only in the order U D, R L, F B.
function nextMoves(moves, last) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    if (last === 6 || (face !== last && face !== last - 3)) out.push(m);
  }
  return out;
}
const ALL18 = Array.from({ length: 18 }, (_, m) => m);
const NEXT1 = Array.from({ length: 7 }, (_, last) => nextMoves(ALL18, last));
const NEXT2 = Array.from({ length: 7 }, (_, last) => nextMoves(MOVES2, last));

const T = {};

function moveTable(corners, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = freshCube();
  const apply = corners ? cornerMultiply : edgeMultiply;
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        apply(cube, BASIC[j]);
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      apply(cube, BASIC[j]);
    }
  }
  return table;
}

function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) {
          table[j] = depth + 1;
          done++;
        }
      }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  // Merges the two 3-edge coordinates into the 6-edge one. After phase 1
  // the six UD edges sit in the eight UD slots, so each 3-edge coordinate
  // is under 336 (= 8*7*6) and the merged coordinate under 20160.
  T.merge = new Int32Array(336 * 336);
  const a = freshCube();
  const b = freshCube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            v = -1;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  // Phase 1: how far (twist, slice) and (flip, slice) each are from the
  // subgroup, exact. The slice representative is slice*24 (order 0).
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, ALL18, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, ALL18, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase 2: how far (slice order, corner perm, parity) and (slice order,
  // UD-edge perm, parity) each are from solved, exact. In phase 2 the slice
  // edges stay in the slice, so the FRtoBR coordinate is under 24.
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ------------------------------------------------------------------ search
// Budgets are node counts, so two runs write the same bytes. The search
// never reads the clock or the environment.
const QUICK_NODES = 5000000;
const IMPROVE_NODES = 6000000;
const QUICK_MAXLEN = 22;
const MAX_D1 = 13;

function solveCube(cube) {
  initTables();
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const path = new Int8Array(32);
  let nodes = 0;
  let limit = 0;
  let stop = false;
  let best = null;
  let bestLen = QUICK_MAXLEN + 1;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[N_SLICE1 * flip + slice], T.sliceTwist[N_SLICE1 * twist + slice]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) =>
    Math.max(
      T.sliceURtoDFParity[(N_SLICE2 * urtodf + frtobr) * 2 + parity],
      T.sliceURFtoDLFParity[(N_SLICE2 * urftodlf + frtobr) * 2 + parity],
    );

  // Phase 2: a solution of exactly `togo` moves from this subgroup state.
  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++nodes > limit) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          T.URtoDF[urtodf * 18 + m],
          T.URFtoDLF[urftodlf * 18 + m],
          T.FRtoBR[frtobr * 18 + m],
          PARITY_MOVE[parity][m],
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  // The subgroup coordinates after the phase-1 prefix path[0..d1).
  function phase2Start(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    return { urtodf, urftodlf, frtobr, parity, last: d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0 };
  }

  // Phase 1: paths of exactly `togo` more moves that land in the subgroup.
  // onSubgroup(d1) runs when one is found; true stops the whole search.
  // The last phase-1 move is never a phase-2 move: the same move string
  // would be found again with that move counted as phase 2.
  function phase1(depth, togo, flip, twist, slice, last, onSubgroup) {
    if (++nodes > limit) {
      stop = true;
      return false;
    }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) {
        return onSubgroup(depth);
      }
      return false;
    }
    if (dist1(flip, twist, slice) > togo) return false;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase1(
          depth + 1,
          togo - 1,
          T.flip[flip * 18 + m],
          T.twist[twist * 18 + m],
          (T.FRtoBR[slice * 24 * 18 + m] / 24) | 0,
          (m / 3) | 0,
          onSubgroup,
        )
      ) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  // Quick first solution: smallest phase-1 depth first, shortest phase 2
  // for it, stopping at the first solution found.
  function quickSubgroup(d1) {
    const s = phase2Start(d1);
    if (s.urtodf < 0) return false;
    const d2min = dist2(s.urtodf, s.urftodlf, s.frtobr, s.parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, s.urtodf, s.urftodlf, s.frtobr, s.parity, s.last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  // Shorter totals: for each phase-1 solution, phase 2 from its shortest
  // possible depth up while the total can still beat the best.
  function improveShorter() {
    const onSubgroup = (d1) => {
      const s = phase2Start(d1);
      if (s.urtodf < 0) return false;
      const d2min = dist2(s.urtodf, s.urftodlf, s.frtobr, s.parity);
      for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
        if (phase2(d1, d2, s.urtodf, s.urftodlf, s.frtobr, s.parity, s.last)) {
          best = Array.from(path.subarray(0, d1 + d2));
          bestLen = d1 + d2;
          return true;
        }
        if (stop) return false;
      }
      return false;
    };
    for (let d1 = 0; d1 <= MAX_D1 && d1 < bestLen && !stop; d1++) {
      phase1(0, d1, flip0, twist0, slice0, 6, onSubgroup);
    }
  }

  nodes = 0;
  limit = QUICK_NODES;
  stop = false;
  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    if (phase1(0, d1, flip0, twist0, slice0, 6, quickSubgroup)) break;
  }

  // Then hunt for shorter solutions, within the improvement node budget.
  if (best !== null) {
    nodes = 0;
    limit = IMPROVE_NODES;
    stop = false;
    improveShorter();
  }
  return best;
}

// Solves one cube (its facelet string) in every orientation and keeps the
// shortest solution, mapped back to the cube's own faces.
function solveOrientations(facelets) {
  let best = null;
  for (const o of ORIENTS) {
    const s = o.rot === null ? facelets : rotateFacelets(facelets, o.rot, o.pi);
    const cube = fromFacelets(s);
    if (cube === null) continue;
    const moves = solveCube(cube);
    if (moves === null) continue;
    const orig = o.pi === null ? moves : moves.map((m) => unrotateMove(m, o.pi));
    if (best === null || orig.length < best.length) best = orig;
  }
  return best;
}

// ------------------------------------------------------------------- driver
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveOrientations(facelets);
  if (moves === null) throw new Error(`${id}: no solution found`);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
