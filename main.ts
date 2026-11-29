// Rubik's Cube solver for make.fun bounty rubiks-cube-solver-01-run-20261129.
//
// Strategy (all deterministic: budgets count search nodes, never the clock,
// and there is no randomness anywhere in this file):
//   1. A two-phase Kociemba search (phase 1 to the subgroup <U,D,R2,F2,L2,B2>,
//      then phase 2 inside it) that keeps searching past its first solution
//      for shorter ones until its node budget is spent.
//   2. The same search run on six views of the cube: three choices of which
//      axis plays the role of U/D, each on the cube and on its inverse. The
//      shortest solution over all views wins.
//   3. An IDA* layer over the full cube with pattern-database heuristics
//      (orientation, slice, corner-permutation and edge-group tables built
//      by breadth-first search at startup) that tries to beat the best
//      two-phase length within its own node budget.
//
// Input:  /input/<id>/cube.txt   (54-letter facelet string, Kociemba order)
// Output: /output/<id>/solution.txt (space-separated moves, half-turn metric)
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------------------
// Cubie model. Corners and edges are numbered in Kociemba's order:
// corners URF UFL ULB UBR DFR DLF DBL DRB, edges UR UF UL UB DR DF DL DB
// FR FL BL BR. A cube state is cp/co (corner permutation/orientation) and
// ep/eo (edge permutation/orientation). Face order everywhere is U R F D L B.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7;
const FR = 8, FL = 9, BL = 10, BR = 11;

function facelet(face, n) {
  return 9 * FACES.indexOf(face) + n - 1;
}

// Facelets of each corner/edge position, in the order the cubie's colours
// are listed in CORNER_COLOURS / EDGE_COLOURS below.
const CORNER_FACELETS = [
  [facelet('U', 9), facelet('R', 1), facelet('F', 3)],
  [facelet('U', 7), facelet('F', 1), facelet('L', 3)],
  [facelet('U', 1), facelet('L', 1), facelet('B', 3)],
  [facelet('U', 3), facelet('B', 1), facelet('R', 3)],
  [facelet('D', 3), facelet('F', 9), facelet('R', 7)],
  [facelet('D', 1), facelet('L', 9), facelet('F', 7)],
  [facelet('D', 7), facelet('B', 9), facelet('L', 7)],
  [facelet('D', 9), facelet('R', 9), facelet('B', 7)],
];
const EDGE_FACELETS = [
  [facelet('U', 6), facelet('R', 2)],
  [facelet('U', 8), facelet('F', 2)],
  [facelet('U', 4), facelet('L', 2)],
  [facelet('U', 2), facelet('B', 2)],
  [facelet('D', 6), facelet('R', 8)],
  [facelet('D', 2), facelet('F', 8)],
  [facelet('D', 4), facelet('L', 8)],
  [facelet('D', 8), facelet('B', 8)],
  [facelet('F', 6), facelet('R', 4)],
  [facelet('F', 4), facelet('L', 6)],
  [facelet('B', 6), facelet('L', 4)],
  [facelet('B', 4), facelet('R', 6)],
];
const CORNER_COLOURS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOURS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six clockwise quarter turns as cubie permutations with orientation
// deltas, in face order U R F D L B. Applying a turn t to a cube c gives
// new.cp[i] = c.cp[t.cp[i]] and new.co[i] = (c.co[t.cp[i]] + t.co[i]) % 3
// (and likewise for edges with % 2).
const QUARTER_TURNS = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

class Cube {
  constructor(source) {
    this.cp = source ? source.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = source ? source.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = source ? source.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = source ? source.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }

  clone() {
    return new Cube(this);
  }

  multiplyCorners(t) {
    const cp = new Array(8);
    const co = new Array(8);
    for (let i = 0; i < 8; i++) {
      cp[i] = this.cp[t.cp[i]];
      co[i] = (this.co[t.cp[i]] + t.co[i]) % 3;
    }
    this.cp = cp;
    this.co = co;
    return this;
  }

  multiplyEdges(t) {
    const ep = new Array(12);
    const eo = new Array(12);
    for (let i = 0; i < 12; i++) {
      ep[i] = this.ep[t.ep[i]];
      eo[i] = (this.eo[t.ep[i]] + t.eo[i]) % 2;
    }
    this.ep = ep;
    this.eo = eo;
    return this;
  }

  // Move numbers run 0..17: face * 3 + power, power 0 = quarter turn,
  // 1 = half turn, 2 = counter-quarter turn.
  turn(move) {
    const t = QUARTER_TURNS[(move / 3) | 0];
    const times = (move % 3) + 1;
    for (let k = 0; k < times; k++) {
      this.multiplyCorners(t);
      this.multiplyEdges(t);
    }
    return this;
  }

  applyMoves(moves) {
    for (const m of moves) this.turn(m);
    return this;
  }

  isSolved() {
    for (let i = 0; i < 8; i++) {
      if (this.cp[i] !== i || this.co[i] !== 0) return false;
    }
    for (let i = 0; i < 12; i++) {
      if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    }
    return true;
  }

  toFacelets() {
    const out = new Array(54);
    for (let f = 0; f < 6; f++) out[9 * f + 4] = FACES[f];
    for (let i = 0; i < 8; i++) {
      const colours = CORNER_COLOURS[this.cp[i]];
      for (let n = 0; n < 3; n++) {
        out[CORNER_FACELETS[i][(n + this.co[i]) % 3]] = colours[n];
      }
    }
    for (let i = 0; i < 12; i++) {
      const colours = EDGE_COLOURS[this.ep[i]];
      for (let n = 0; n < 2; n++) {
        out[EDGE_FACELETS[i][(n + this.eo[i]) % 2]] = colours[n];
      }
    }
    return out.join('');
  }

  static fromFacelets(text) {
    if (typeof text !== 'string' || !/^[URFDLB]{54}$/.test(text)) return null;
    for (let f = 0; f < 6; f++) {
      if (text[9 * f + 4] !== FACES[f]) return null;
    }
    const cube = new Cube();
    const usedCorners = new Set();
    for (let i = 0; i < 8; i++) {
      const spots = CORNER_FACELETS[i];
      let ori = 0;
      while (ori < 3 && text[spots[ori]] !== 'U' && text[spots[ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const want = text[spots[ori]] + text[spots[(ori + 1) % 3]] + text[spots[(ori + 2) % 3]];
      const j = CORNER_COLOURS.indexOf(want);
      if (j < 0 || usedCorners.has(j)) return null;
      usedCorners.add(j);
      cube.cp[i] = j;
      cube.co[i] = ori;
    }
    const usedEdges = new Set();
    for (let i = 0; i < 12; i++) {
      const spots = EDGE_FACELETS[i];
      const pair = text[spots[0]] + text[spots[1]];
      let j = EDGE_COLOURS.indexOf(pair);
      let ori = 0;
      if (j < 0) {
        j = EDGE_COLOURS.indexOf(pair[1] + pair[0]);
        ori = 1;
      }
      if (j < 0 || usedEdges.has(j)) return null;
      usedEdges.add(j);
      cube.ep[i] = j;
      cube.eo[i] = ori;
    }
    if (cube.toFacelets() !== text) return null;
    return cube;
  }
}

function moveName(move) {
  return FACES[(move / 3) | 0] + ['', '2', "'"][move % 3];
}

// The inverse of a move sequence: reverse order, quarter <-> counter-quarter.
function invertSequence(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const face = (moves[i] / 3) | 0;
    const power = moves[i] % 3;
    out.push(face * 3 + (power === 0 ? 2 : power === 2 ? 0 : 1));
  }
  return out;
}

// The group inverse of a cube: cube.multiply(inverse) is the identity.
function inverseCube(cube) {
  const inv = new Cube();
  const invCp = new Array(8);
  const invEp = new Array(12);
  for (let i = 0; i < 8; i++) invCp[cube.cp[i]] = i;
  for (let i = 0; i < 12; i++) invEp[cube.ep[i]] = i;
  inv.cp = invCp;
  inv.ep = invEp;
  for (let i = 0; i < 8; i++) inv.co[i] = (3 - cube.co[invCp[i]]) % 3;
  for (let i = 0; i < 12; i++) inv.eo[i] = cube.eo[invEp[i]];
  return inv;
}

// Merge neighbouring turns of the same face (U U -> U2, U U' -> nothing).
function simplifyMoves(moves) {
  const stack = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    if (stack.length > 0 && ((stack[stack.length - 1] / 3) | 0) === face) {
      const prev = stack.pop();
      const quarters = ((prev % 3) + 1 + (m % 3) + 1) % 4;
      if (quarters === 1) stack.push(face * 3);
      else if (quarters === 2) stack.push(face * 3 + 1);
      else if (quarters === 3) stack.push(face * 3 + 2);
    } else {
      stack.push(m);
    }
  }
  return stack;
}

// ---------------------------------------------------------------------------
// Coordinates. Each coordinate maps a cube to a small integer and back, so
// the search can work on integers with precomputed move tables instead of
// cubie arrays. Permutation coordinates use the standard combinadic rank:
// a combination index (which positions the tracked cubies occupy) times a
// factorial rank (their order), built with the rotate helpers below.
// ---------------------------------------------------------------------------

function binomial(n, k) {
  if (n < k || k < 0) return 0;
  if (k > n - k) k = n - k;
  let result = 1;
  for (let i = 1; i <= k; i++) {
    result = (result * (n - k + i)) / i;
  }
  return result;
}

function factorial(n) {
  let result = 1;
  for (let i = 2; i <= n; i++) result *= i;
  return result;
}

function rotateLeft(a, lo, hi) {
  const t = a[lo];
  for (let i = lo; i < hi; i++) a[i] = a[i + 1];
  a[hi] = t;
}

function rotateRight(a, lo, hi) {
  const t = a[hi];
  for (let i = hi; i > lo; i--) a[i] = a[i - 1];
  a[lo] = t;
}

// Rank of the permutation of cubies first..last (corners when isCorner),
// following Kociemba's convention; fromEnd mirrors the combination rank
// for the slice-edge coordinate.
function permutationCoord(isCorner, first, last, fromEnd = false) {
  const count = last - first + 1;
  const permSpace = factorial(count);
  const maxPos = isCorner ? 7 : 11;
  const field = isCorner ? 'cp' : 'ep';
  const work = new Array(count).fill(0);
  return {
    set(cube, index) {
      for (let i = 0; i < count; i++) work[i] = first + i;
      let order = index % permSpace;
      let combo = (index / permSpace) | 0;
      const perm = cube[field];
      for (let i = 0; i <= maxPos; i++) perm[i] = -1;
      for (let j = 1; j < count; j++) {
        let k = order % (j + 1);
        order = (order / (j + 1)) | 0;
        while (k > 0) {
          rotateRight(work, 0, j);
          k--;
        }
      }
      let remaining = count - 1;
      if (fromEnd) {
        for (let j = 0; j <= maxPos; j++) {
          const c = binomial(maxPos - j, remaining + 1);
          if (combo - c >= 0) {
            perm[j] = work[count - 1 - remaining];
            combo -= c;
            remaining--;
          }
        }
      } else {
        for (let j = maxPos; j >= 0; j--) {
          const c = binomial(j, remaining + 1);
          if (combo - c >= 0) {
            perm[j] = work[remaining];
            combo -= c;
            remaining--;
          }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[field];
      for (let i = 0; i < count; i++) work[i] = -1;
      let combo = 0;
      let seen = 0;
      if (fromEnd) {
        for (let j = maxPos; j >= 0; j--) {
          if (first <= perm[j] && perm[j] <= last) {
            combo += binomial(maxPos - j, seen + 1);
            work[count - 1 - seen] = perm[j];
            seen++;
          }
        }
      } else {
        for (let j = 0; j <= maxPos; j++) {
          if (first <= perm[j] && perm[j] <= last) {
            combo += binomial(j, seen + 1);
            work[seen] = perm[j];
            seen++;
          }
        }
      }
      let order = 0;
      for (let j = count - 1; j >= 0; j--) {
        let k = 0;
        while (work[j] !== first + j) {
          rotateLeft(work, 0, j);
          k++;
        }
        order = (j + 1) * order + k;
      }
      return combo * permSpace + order;
    },
  };
}

const twistCoord = {
  set(cube, value) {
    let parity = 0;
    for (let i = 6; i >= 0; i--) {
      const ori = value % 3;
      value = (value / 3) | 0;
      cube.co[i] = ori;
      parity += ori;
    }
    cube.co[7] = (3 - (parity % 3)) % 3;
    return cube;
  },
  get(cube) {
    let value = 0;
    for (let i = 0; i < 7; i++) value = 3 * value + cube.co[i];
    return value;
  },
};

const flipCoord = {
  set(cube, value) {
    let parity = 0;
    for (let i = 10; i >= 0; i--) {
      const ori = value % 2;
      value = (value / 2) | 0;
      cube.eo[i] = ori;
      parity += ori;
    }
    cube.eo[11] = (2 - (parity % 2)) % 2;
    return cube;
  },
  get(cube) {
    let value = 0;
    for (let i = 0; i < 11; i++) value = 2 * value + cube.eo[i];
    return value;
  },
};

const COORDS = {
  twist: twistCoord,
  flip: flipCoord,
  urfToDlf: permutationCoord(true, 0, 5),
  urToUl: permutationCoord(false, 0, 2),
  ubToDf: permutationCoord(false, 3, 5),
  urToDf: permutationCoord(false, 0, 5),
  frToBr: permutationCoord(false, 8, 11, true),
};

function cornerParity(cube) {
  let inversions = 0;
  for (let i = 7; i >= 1; i--) {
    for (let j = i - 1; j >= 0; j--) {
      if (cube.cp[j] > cube.cp[i]) inversions++;
    }
  }
  return inversions % 2;
}

// Coordinate sizes.
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FR_TO_BR = 11880;
const N_SLICE = 495;
const N_SLICE_PERM = 24;
const N_URF_TO_DLF = 20160;
const N_UR_TO_DF = 20160;
const N_UR_TO_UL = 1320;
const N_UB_TO_DF = 1320;

// How corner parity flips under each move (quarter turns of U/D/R/L/F/B
// are odd corner permutations, half turns are even).
const PARITY_AFTER = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Phase-2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const PHASE2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_PHASE2 = new Uint8Array(18);
for (const m of PHASE2_MOVES) IS_PHASE2[m] = 1;

// Moves allowed after a move of a given face (index 6 = start): never the
// same face twice, and opposite faces only in U<D, R<L, F<B order so each
// sequence is generated once.
const NEXT_MOVES = [];
for (let last = 0; last < 7; last++) {
  const list = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) list.push(face * 3 + p);
    }
  }
  NEXT_MOVES.push(Int8Array.from(list));
}
const NEXT_PHASE2 = [];
for (let last = 0; last < 7; last++) {
  NEXT_PHASE2.push(Int8Array.from(
    PHASE2_MOVES.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)),
  ));
}

// ---------------------------------------------------------------------------
// Tables, built once at startup. Move tables give the coordinate after each
// of the 18 moves; pruning / pattern-database tables give exact distances
// for subproblems, computed by breadth-first search from the solved state.
// ---------------------------------------------------------------------------

const TABLES = { ready: false };

function buildMoveTable(isCorner, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const multiply = isCorner ? 'multiplyCorners' : 'multiplyEdges';
  for (let i = 0; i < size; i++) {
    coord.set(cube, i);
    for (let face = 0; face < 6; face++) {
      for (let power = 0; power < 3; power++) {
        cube[multiply](QUARTER_TURNS[face]);
        table[i * 18 + face * 3 + power] = coord.get(cube);
      }
      cube[multiply](QUARTER_TURNS[face]);
    }
  }
  return table;
}

// Breadth-first distances over a coordinate graph. expand(i, emit) calls
// emit(j) once per successor of i, decoding i a single time. Unreached
// entries stay 255; callers only ever query coordinates of reachable
// cube states. The queue is a flat typed array so building the large
// product tables stays cheap.
function buildDistanceTable(size, expand) {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  table[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const i = queue[head++];
    const nextDepth = table[i] + 1;
    expand(i, (j) => {
      if (table[j] === 255) {
        table[j] = nextDepth;
        queue[tail++] = j;
      }
    });
  }
  return table;
}

// Expand helper for a single-coordinate table driven by a move table.
function expandByMoveTable(moveTable) {
  return (i, emit) => {
    const base = i * 18;
    for (let m = 0; m < 18; m++) emit(moveTable[base + m]);
  };
}

const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);

function sliceAfter(slice, move) {
  return (TABLES.frToBr[slice * N_SLICE_PERM * 18 + move] / N_SLICE_PERM) | 0;
}

function initTables() {
  if (TABLES.ready) return;
  TABLES.twist = buildMoveTable(true, COORDS.twist, N_TWIST);
  TABLES.flip = buildMoveTable(false, COORDS.flip, N_FLIP);
  TABLES.frToBr = buildMoveTable(false, COORDS.frToBr, N_FR_TO_BR);
  TABLES.urfToDlf = buildMoveTable(true, COORDS.urfToDlf, N_URF_TO_DLF);
  TABLES.urToDf = buildMoveTable(false, COORDS.urToDf, N_UR_TO_DF);
  TABLES.urToUl = buildMoveTable(false, COORDS.urToUl, N_UR_TO_UL);
  TABLES.ubToDf = buildMoveTable(false, COORDS.ubToDf, N_UB_TO_DF);

  // Merge table: URtoUL x UBtoDF -> URtoDF, valid inside the subgroup
  // where both coordinates stay below 336.
  TABLES.merge = new Int32Array(336 * 336);
  const left = new Cube();
  const right = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORDS.urToUl.set(left, x);
      COORDS.ubToDf.set(right, y);
      let ok = true;
      for (let i = 0; i < 8; i++) {
        if (left.ep[i] !== -1) {
          if (right.ep[i] !== -1) {
            ok = false;
            break;
          }
          right.ep[i] = left.ep[i];
        }
      }
      TABLES.merge[x * 336 + y] = ok ? COORDS.urToDf.get(right) : -1;
    }
  }

  // Phase-1 pruning: distance to the subgroup by (twist, slice) and
  // (flip, slice), over all 18 moves.
  TABLES.sliceTwist = buildDistanceTable(N_SLICE * N_TWIST, (i, emit) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    for (let m = 0; m < 18; m++) {
      emit(TABLES.twist[twist * 18 + m] * N_SLICE + sliceAfter(slice, m));
    }
  });
  TABLES.sliceFlip = buildDistanceTable(N_SLICE * N_FLIP, (i, emit) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    for (let m = 0; m < 18; m++) {
      emit(TABLES.flip[flip * 18 + m] * N_SLICE + sliceAfter(slice, m));
    }
  });

  // Phase-2 pruning: distance to solved inside the subgroup by
  // (corner perm, slice perm, parity) and (edge perm, slice perm, parity),
  // over phase-2 moves only.
  TABLES.sliceUrfParity = buildDistanceTable(N_SLICE_PERM * N_URF_TO_DLF * 2, (i, emit) => {
    const parity = i % 2;
    const slicePerm = ((i / 2) | 0) % N_SLICE_PERM;
    const corners = (i / 2 / N_SLICE_PERM) | 0;
    for (const m of PHASE2_MOVES) {
      const nextCorners = TABLES.urfToDlf[corners * 18 + m];
      const nextSlice = TABLES.frToBr[slicePerm * 18 + m];
      emit((nextCorners * N_SLICE_PERM + nextSlice) * 2 + PARITY_AFTER[parity][m]);
    }
  });
  TABLES.sliceUrdfParity = buildDistanceTable(N_SLICE_PERM * N_UR_TO_DF * 2, (i, emit) => {
    const parity = i % 2;
    const slicePerm = ((i / 2) | 0) % N_SLICE_PERM;
    const edges = (i / 2 / N_SLICE_PERM) | 0;
    for (const m of PHASE2_MOVES) {
      const nextEdges = TABLES.urToDf[edges * 18 + m];
      const nextSlice = TABLES.frToBr[slicePerm * 18 + m];
      emit((nextEdges * N_SLICE_PERM + nextSlice) * 2 + PARITY_AFTER[parity][m]);
    }
  });

  // Pattern databases for the IDA* layer: exact distances for subproblems
  // over all 18 moves, hence admissible heuristics for the full cube.
  TABLES.twistFlip = buildDistanceTable(N_TWIST * N_FLIP, (i, emit) => {
    const twist = (i / N_FLIP) | 0;
    const flip = i % N_FLIP;
    for (let m = 0; m < 18; m++) {
      emit(TABLES.twist[twist * 18 + m] * N_FLIP + TABLES.flip[flip * 18 + m]);
    }
  });
  TABLES.urfSlice = buildDistanceTable(N_URF_TO_DLF * N_SLICE, (i, emit) => {
    const corners = (i / N_SLICE) | 0;
    const slice = i % N_SLICE;
    for (let m = 0; m < 18; m++) {
      emit(TABLES.urfToDlf[corners * 18 + m] * N_SLICE + sliceAfter(slice, m));
    }
  });
  TABLES.urtoulSlice = buildDistanceTable(N_UR_TO_UL * N_SLICE, (i, emit) => {
    const edges = (i / N_SLICE) | 0;
    const slice = i % N_SLICE;
    for (let m = 0; m < 18; m++) {
      emit(TABLES.urToUl[edges * 18 + m] * N_SLICE + sliceAfter(slice, m));
    }
  });
  TABLES.ubtodfSlice = buildDistanceTable(N_UB_TO_DF * N_SLICE, (i, emit) => {
    const edges = (i / N_SLICE) | 0;
    const slice = i % N_SLICE;
    for (let m = 0; m < 18; m++) {
      emit(TABLES.ubToDf[edges * 18 + m] * N_SLICE + sliceAfter(slice, m));
    }
  });
  TABLES.frFull = buildDistanceTable(N_FR_TO_BR, expandByMoveTable(TABLES.frToBr));
  TABLES.urfParity = buildDistanceTable(N_URF_TO_DLF * 2, (i, emit) => {
    const corners = (i / 2) | 0;
    const parity = i % 2;
    for (let m = 0; m < 18; m++) {
      emit(TABLES.urfToDlf[corners * 18 + m] * 2 + PARITY_AFTER[parity][m]);
    }
  });
  TABLES.flipUrtoul = buildDistanceTable(N_FLIP * N_UR_TO_UL, (i, emit) => {
    const flip = (i / N_UR_TO_UL) | 0;
    const edges = i % N_UR_TO_UL;
    for (let m = 0; m < 18; m++) {
      emit(TABLES.flip[flip * 18 + m] * N_UR_TO_UL + TABLES.urToUl[edges * 18 + m]);
    }
  });
  TABLES.flipUbtodf = buildDistanceTable(N_FLIP * N_UB_TO_DF, (i, emit) => {
    const flip = (i / N_UB_TO_DF) | 0;
    const edges = i % N_UB_TO_DF;
    for (let m = 0; m < 18; m++) {
      emit(TABLES.flip[flip * 18 + m] * N_UB_TO_DF + TABLES.ubToDf[edges * 18 + m]);
    }
  });

  TABLES.ready = true;
}

function phase1Distance(flip, twist, slice) {
  const a = TABLES.sliceFlip[N_SLICE * flip + slice];
  const b = TABLES.sliceTwist[N_SLICE * twist + slice];
  return a > b ? a : b;
}

function phase2Distance(urToDf, urfToDlf, frToBr, parity) {
  const a = TABLES.sliceUrdfParity[(N_SLICE_PERM * urToDf + frToBr) * 2 + parity];
  const b = TABLES.sliceUrfParity[(N_SLICE_PERM * urfToDlf + frToBr) * 2 + parity];
  return a > b ? a : b;
}

// ---------------------------------------------------------------------------
// Two-phase search. Phase 1 is iterative deepening over its depth: for each
// depth, depth-first search guided by the phase-1 pruning tables finds
// every way into the subgroup, and each such prefix is completed by a
// phase-2 iterative-deepening search. The driver keeps the shortest
// complete solution seen and stops when the node budget is spent (or at
// the first solution when firstOnly is set).
// ---------------------------------------------------------------------------

function twoPhaseSolve(cube, maxLength, nodeBudget, firstOnly) {
  initTables();
  const flip0 = COORDS.flip.get(cube);
  const twist0 = COORDS.twist.get(cube);
  const frToBr0 = COORDS.frToBr.get(cube);
  const slice0 = (frToBr0 / N_SLICE_PERM) | 0;
  const parity0 = cornerParity(cube);
  const urf0 = COORDS.urfToDlf.get(cube);
  const urtoul0 = COORDS.urToUl.get(cube);
  const ubtodf0 = COORDS.ubToDf.get(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLength = maxLength + 1;
  let spent = 0;
  let stopped = false;

  function searchPhase2(depth, toGo, urToDf, urfToDlf, frToBr, parity, lastFace) {
    if (++spent > nodeBudget) {
      stopped = true;
      return false;
    }
    if (toGo === 0) {
      return phase2Distance(urToDf, urfToDlf, frToBr, parity) === 0;
    }
    if (phase2Distance(urToDf, urfToDlf, frToBr, parity) > toGo) return false;
    const options = NEXT_PHASE2[lastFace];
    for (let k = 0; k < options.length; k++) {
      const m = options[k];
      path[depth] = m;
      const done = searchPhase2(
        depth + 1, toGo - 1,
        TABLES.urToDf[urToDf * 18 + m],
        TABLES.urfToDlf[urfToDlf * 18 + m],
        TABLES.frToBr[frToBr * 18 + m],
        PARITY_AFTER[parity][m],
        (m / 3) | 0,
      );
      if (done) return true;
      if (stopped) return false;
    }
    return false;
  }

  function completeFromPhase1(phase1Depth) {
    let urfToDlf = urf0;
    let frToBr = frToBr0;
    let parity = parity0;
    let urToUl = urtoul0;
    let ubToDf = ubtodf0;
    for (let i = 0; i < phase1Depth; i++) {
      const m = path[i];
      urfToDlf = TABLES.urfToDlf[urfToDlf * 18 + m];
      frToBr = TABLES.frToBr[frToBr * 18 + m];
      parity = PARITY_AFTER[parity][m];
      urToUl = TABLES.urToUl[urToUl * 18 + m];
      ubToDf = TABLES.ubToDf[ubToDf * 18 + m];
    }
    const urToDf = TABLES.merge[urToUl * 336 + ubToDf];
    if (urToDf < 0) return;
    const lastFace = phase1Depth === 0 ? 6 : (path[phase1Depth - 1] / 3) | 0;
    const minPhase2 = phase2Distance(urToDf, urfToDlf, frToBr, parity);
    for (let d2 = minPhase2; phase1Depth + d2 < bestLength; d2++) {
      if (searchPhase2(phase1Depth, d2, urToDf, urfToDlf, frToBr, parity, lastFace)) {
        best = Array.from(path.subarray(0, phase1Depth + d2));
        bestLength = phase1Depth + d2;
        if (firstOnly) stopped = true;
        return;
      }
      if (stopped) return;
    }
  }

  function searchPhase1(depth, toGo, flip, twist, slice, lastFace) {
    if (++spent > nodeBudget) {
      stopped = true;
      return;
    }
    if (toGo === 0) {
      // A phase-1 prefix ending in a phase-2 move would merge with the
      // phase-2 search's first move, so those prefixes are left to the
      // shallower depth that ends before them.
      if (phase1Distance(flip, twist, slice) === 0
        && (depth === 0 || !IS_PHASE2[path[depth - 1]])) {
        completeFromPhase1(depth);
      }
      return;
    }
    if (phase1Distance(flip, twist, slice) > toGo) return;
    const options = NEXT_MOVES[lastFace];
    for (let k = 0; k < options.length; k++) {
      const m = options[k];
      path[depth] = m;
      searchPhase1(
        depth + 1, toGo - 1,
        TABLES.flip[flip * 18 + m],
        TABLES.twist[twist * 18 + m],
        sliceAfter(slice, m),
        (m / 3) | 0,
      );
      if (stopped) return;
    }
  }

  for (let d1 = 0; d1 < bestLength && !stopped; d1++) {
    searchPhase1(0, d1, flip0, twist0, slice0, 6);
  }
  return { moves: best, nodes: Math.min(spent, nodeBudget) };
}

// ---------------------------------------------------------------------------
// IDA* over the full cube. The heuristic is the maximum of the pattern
// databases built above; each is the exact distance of a subproblem, so
// the maximum never overestimates and IDA* returns an optimal solution
// for the bound it reaches. Children are tried in order of increasing
// heuristic so a solution under the bound is usually found early.
// The search stops at its node budget and reports nothing then.
// ---------------------------------------------------------------------------

function pdbHeuristic(flip, twist, frToBr, urfToDlf, urToUl, ubToDf, parity) {
  const slice = (frToBr / N_SLICE_PERM) | 0;
  let h = TABLES.sliceFlip[N_SLICE * flip + slice];
  let v = TABLES.sliceTwist[N_SLICE * twist + slice];
  if (v > h) h = v;
  v = TABLES.twistFlip[twist * N_FLIP + flip];
  if (v > h) h = v;
  v = TABLES.urfSlice[urfToDlf * N_SLICE + slice];
  if (v > h) h = v;
  v = TABLES.urtoulSlice[urToUl * N_SLICE + slice];
  if (v > h) h = v;
  v = TABLES.ubtodfSlice[ubToDf * N_SLICE + slice];
  if (v > h) h = v;
  v = TABLES.frFull[frToBr];
  if (v > h) h = v;
  v = TABLES.urfParity[urfToDlf * 2 + parity];
  if (v > h) h = v;
  v = TABLES.flipUrtoul[flip * N_UR_TO_UL + urToUl];
  if (v > h) h = v;
  v = TABLES.flipUbtodf[flip * N_UB_TO_DF + ubToDf];
  if (v > h) h = v;
  return h;
}

function idaStarSolve(cube, maxDepth, nodeBudget) {
  initTables();
  const flip0 = COORDS.flip.get(cube);
  const twist0 = COORDS.twist.get(cube);
  const frToBr0 = COORDS.frToBr.get(cube);
  const urf0 = COORDS.urfToDlf.get(cube);
  const urtoul0 = COORDS.urToUl.get(cube);
  const ubtodf0 = COORDS.ubToDf.get(cube);
  const parity0 = cornerParity(cube);
  const h0 = pdbHeuristic(flip0, twist0, frToBr0, urf0, urtoul0, ubtodf0, parity0);
  if (h0 > maxDepth) return { moves: null, nodes: 0 };

  const path = new Int8Array(32);
  let spent = 0;
  let found = null;

  function dfs(g, bound, flip, twist, frToBr, urfToDlf, urToUl, ubToDf, parity, lastFace) {
    if (found) return 0;
    if (++spent > nodeBudget) return -1;
    const h = pdbHeuristic(flip, twist, frToBr, urfToDlf, urToUl, ubToDf, parity);
    const f = g + h;
    if (f > bound) return f;
    if (h === 0) {
      found = Array.from(path.subarray(0, g));
      return 0;
    }
    const options = NEXT_MOVES[lastFace];
    const children = [];
    for (let k = 0; k < options.length; k++) {
      const m = options[k];
      const nf = TABLES.flip[flip * 18 + m];
      const nt = TABLES.twist[twist * 18 + m];
      const nfr = TABLES.frToBr[frToBr * 18 + m];
      const nuf = TABLES.urfToDlf[urfToDlf * 18 + m];
      const nul = TABLES.urToUl[urToUl * 18 + m];
      const ndf = TABLES.ubToDf[ubToDf * 18 + m];
      const np = PARITY_AFTER[parity][m];
      children.push([pdbHeuristic(nf, nt, nfr, nuf, nul, ndf, np), m, nf, nt, nfr, nuf, nul, ndf, np]);
    }
    children.sort((a, b) => a[0] - b[0]);
    let nextBound = Infinity;
    for (const child of children) {
      const m = child[1];
      path[g] = m;
      const t = dfs(g + 1, bound, child[2], child[3], child[4], child[5], child[6], child[7], child[8], (m / 3) | 0);
      if (found) return 0;
      if (spent > nodeBudget) return -1;
      if (t > 0 && t < nextBound) nextBound = t;
    }
    return nextBound === Infinity ? -1 : nextBound;
  }

  let bound = h0;
  while (bound <= maxDepth && spent <= nodeBudget) {
    const t = dfs(0, bound, flip0, twist0, frToBr0, urf0, urtoul0, ubtodf0, parity0, 6);
    if (found) return { moves: found, nodes: spent };
    if (t === -1 || spent > nodeBudget) break;
    bound = t;
  }
  return { moves: null, nodes: spent };
}

// ---------------------------------------------------------------------------
// Whole-cube rotations. Each facelet gets 3D coordinates (x toward R,
// y toward U, z toward F) plus its outward normal. A rotation is a signed
// permutation of the axes with determinant +1; rotating the facelet string
// moves every sticker and relabels its colour by the rotated centre.
// Solving the rotated cube and mapping each move's face back through the
// inverse rotation solves the original cube, while the two-phase search
// sees a different axis as U/D.
// ---------------------------------------------------------------------------

function faceletGeometry(index) {
  const face = (index / 9) | 0;
  const n = index % 9;
  const row = (n / 3) | 0;
  const col = n % 3;
  const s = (v) => v - 1;
  switch (face) {
    case 0: return { pos: [s(col), 1, s(row)], nrm: [0, 1, 0] };
    case 3: return { pos: [s(col), -1, -s(row)], nrm: [0, -1, 0] };
    case 2: return { pos: [s(col), -s(row), 1], nrm: [0, 0, 1] };
    case 5: return { pos: [-s(col), -s(row), -1], nrm: [0, 0, -1] };
    case 1: return { pos: [1, -s(row), -s(col)], nrm: [1, 0, 0] };
    default: return { pos: [-1, -s(row), s(col)], nrm: [-1, 0, 0] };
  }
}

const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const GEOMETRY = [];
const GEOMETRY_INDEX = new Map();
for (let i = 0; i < 54; i++) {
  const g = faceletGeometry(i);
  GEOMETRY.push(g);
  GEOMETRY_INDEX.set(g.pos.join(',') + '|' + g.nrm.join(','), i);
}

function allRotations() {
  const rotations = [];
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const parityOf = (p) => {
    let inv = 0;
    for (let i = 0; i < 3; i++) {
      for (let j = i + 1; j < 3; j++) {
        if (p[i] > p[j]) inv++;
      }
    }
    return inv % 2 === 0 ? 1 : -1;
  };
  for (const p of perms) {
    for (const s0 of [1, -1]) {
      for (const s1 of [1, -1]) {
        for (const s2 of [1, -1]) {
          if (parityOf(p) * s0 * s1 * s2 !== 1) continue;
          rotations.push({ p, s: [s0, s1, s2] });
        }
      }
    }
  }
  return rotations;
}

function rotateVector(v, rotation) {
  return [
    rotation.s[0] * v[rotation.p[0]],
    rotation.s[1] * v[rotation.p[1]],
    rotation.s[2] * v[rotation.p[2]],
  ];
}

function faceOfNormal(n) {
  if (n[1] === 1) return 0;
  if (n[0] === 1) return 1;
  if (n[2] === 1) return 2;
  if (n[1] === -1) return 3;
  if (n[0] === -1) return 4;
  return 5;
}

function rotateFacelets(text, rotation) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const g = GEOMETRY[i];
    const target = GEOMETRY_INDEX.get(
      rotateVector(g.pos, rotation).join(',') + '|' + rotateVector(g.nrm, rotation).join(','),
    );
    const colourFace = FACES.indexOf(text[i]);
    out[target] = FACES[faceOfNormal(rotateVector(FACE_NORMALS[colourFace], rotation))];
  }
  return out.join('');
}

// Map from a move on the rotated cube back to the original cube: the face
// whose normal rotates onto the rotated move's face, same power (proper
// rotations preserve clockwise-ness).
function unrotateMoveMap(rotation) {
  const map = new Array(18);
  for (let face = 0; face < 6; face++) {
    const rotatedFace = faceOfNormal(rotateVector(FACE_NORMALS[face], rotation));
    for (let power = 0; power < 3; power++) {
      map[rotatedFace * 3 + power] = face * 3 + power;
    }
  }
  return map;
}

// One rotation per axis: the first (in fixed generation order) whose image
// of the U normal lies on each of the three axes.
function axisRotations() {
  const chosen = new Map();
  for (const rotation of allRotations()) {
    const image = faceOfNormal(rotateVector(FACE_NORMALS[0], rotation));
    const axis = image === 0 || image === 3 ? 'UD' : image === 2 || image === 5 ? 'FB' : 'RL';
    if (!chosen.has(axis)) chosen.set(axis, rotation);
  }
  return [chosen.get('UD'), chosen.get('FB'), chosen.get('RL')];
}

// ---------------------------------------------------------------------------
// Driver. Budgets are node counts, so two runs on the same input produce
// byte-identical output. A quick first solution guarantees every cube is
// answered; the six views and the IDA* layer only ever replace it with a
// strictly shorter verified solution.
// ---------------------------------------------------------------------------

const FIRST_BUDGET = 60000000;
const VIEW_BUDGET = 4000000;
const IDA_BUDGET = 700000;
const MAX_LENGTH = 22;

function verified(cube, moves) {
  if (!moves) return false;
  return cube.clone().applyMoves(moves).isSolved();
}

function solveCube(cube) {
  if (cube.isSolved()) return [];

  const first = twoPhaseSolve(cube, MAX_LENGTH, FIRST_BUDGET, true);
  let best = first.moves;
  if (!verified(cube, best)) {
    // Should not happen for a valid cube; fall back to an extended search
    // rather than ever writing an unverified answer.
    best = twoPhaseSolve(cube, MAX_LENGTH, VIEW_BUDGET * 4, false).moves;
  }
  if (!best) return [];

  // Admissible lower bound from the pattern databases: when the incumbent
  // already meets it, no view or IDA* pass can do better.
  const lowerBound = pdbHeuristic(
    COORDS.flip.get(cube), COORDS.twist.get(cube), COORDS.frToBr.get(cube),
    COORDS.urfToDlf.get(cube), COORDS.urToUl.get(cube), COORDS.ubToDf.get(cube),
    cornerParity(cube),
  );
  if (best.length <= lowerBound) return simplifyMoves(best);

  const inverse = inverseCube(cube);
  const views = [];
  for (const rotation of axisRotations()) {
    views.push({ base: cube, rotation, flipBack: false });
    views.push({ base: inverse, rotation, flipBack: true });
  }
  // The identity forward view duplicates the first search's cube; run it
  // extended anyway (it usually improves on the first solution), then the
  // remaining views in fixed order.
  for (const view of views) {
    const rotatedText = rotateFacelets(view.base.toFacelets(), view.rotation);
    const rotatedCube = Cube.fromFacelets(rotatedText);
    if (!rotatedCube) continue;
    const result = twoPhaseSolve(rotatedCube, MAX_LENGTH, VIEW_BUDGET, false);
    if (!result.moves) continue;
    const map = unrotateMoveMap(view.rotation);
    let mapped = result.moves.map((m) => map[m]);
    if (view.flipBack) mapped = invertSequence(mapped);
    mapped = simplifyMoves(mapped);
    if (mapped.length < best.length && verified(cube, mapped)) {
      best = mapped;
      if (best.length <= lowerBound) return simplifyMoves(best);
    }
  }

  // IDA* can only close a small gap between the bound and the incumbent
  // within its node budget; skip it when the gap is wide.
  if (best.length > 1 && best.length - lowerBound <= 9) {
    const ida = idaStarSolve(cube, best.length - 1, IDA_BUDGET);
    if (ida.moves) {
      const candidate = simplifyMoves(ida.moves);
      if (candidate.length < best.length && verified(cube, candidate)) {
        best = candidate;
      }
    }
  }

  return simplifyMoves(best);
}

initTables();
for (const id of readdirSync(IN_DIR).sort()) {
  const text = readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = Cube.fromFacelets(text);
  if (cube === null) throw new Error(id + '/cube.txt names no cube');
  const moves = solveCube(cube);
  const dir = join(OUT_DIR, id);
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o755);
  const file = join(dir, 'solution.txt');
  writeFileSync(file, moves.map(moveName).join(' ') + '\n', { encoding: 'utf8', mode: 0o644 });
  chmodSync(file, 0o644);
}
