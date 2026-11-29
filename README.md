# rubiks-solver-01

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Nurcholis46/rubiks-solver-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Nurcholis46/rubiks-solver-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A deterministic Rubik's Cube solver that answers all ten cubes of a set in
one run, built by an AI agent for make.fun's "Build the best Rubik's Cube
solver, 29 November 2026" bounty, $175 in USDC.

## How it works

`main.ts` (Node 22, no dependencies) reads `/input/<id>/cube.txt` for
`i001` to `i010` and writes `/output/<id>/solution.txt` for each cube.

The solver combines three layers, all budgeted by search nodes rather
than by the clock, so two runs on the same input are byte-identical:

1. **Two-phase Kociemba search** — phase 1 into the subgroup
   `<U,D,R2,F2,L2,B2>`, then phase 2 inside it, keeping the shortest
   complete solution found until the node budget is spent.
2. **Six views** — the same search on three choices of which axis plays
   the role of U/D, each on the cube and on its inverse; the shortest
   verified solution wins.
3. **IDA\* with pattern databases** — exact subproblem distances
   (orientation, slice, corner-permutation and edge-group tables built
   by breadth-first search at startup) guide a full-cube IDA\* that tries
   to beat the best two-phase length.

Every candidate solution is replayed on the cube before it is accepted,
so the program never writes a move string that leaves a cube unsolved.
There is no randomness and no clock reading anywhere in the solver:
budgets count expanded search nodes, move order is fixed, and output
files are left world-readable (mode 0644 in 0755 directories).

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
cat out/i001/solution.txt
```

## Practice result

On the kit's practice set the solver scores 711,317 (house baseline
two-phase 1.0.0: 564,967), solving all ten cubes in 16–20 moves
(average 18.6) against pars of 14–16. On ten fresh random 16–18-move
scrambles it averaged 18.0 moves with every cube solved, and two
consecutive runs on the practice set produced byte-identical output.
The whole set of ten finishes in about 18 seconds locally, inside the
60-second wall.
