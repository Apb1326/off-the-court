# S4.0 — record Checkpoint A and adopt the touch-by-touch engine plan

You are working in the Off the Court repository, a deterministic NBA simulation engine. This is a **docs-only** unit. Do not edit anything under `src/`, `scripts/`, `pipeline/` or `data/`, any generated report, any target or tolerance, or `AGENTS.md`.

## Why

On 2026-12-24 Checkpoint A ran read-only. The maintainer then chose a larger direction than any item on its menu: rebuild the possession engine so that every touch is simulated, the way OOTP simulates every pitch. The maintainer approved the design plan and its four decisions. The repository must say so before any code phase starts, because coding agents have no memory of that conversation.

## Read first

`AGENTS.md`, `CLAUDE.md`, `docs/PROJECT_STATUS.md`, `docs/ROADMAP.md` §0, §3, §4.3, §9 and Appendix A, `docs/prompts/README.md`, `src/engine/possession.ts` and `src/engine/index.ts`.

## Approved decisions (record exactly; do not extend)

1. The two-pass limit (`MAX_EXTRA_PASSES`) is replaced by the shot clock plus a safety cap; a possession may emit many events; each possession gets its own random stream derived from the game seed and the possession number.
2. An assist follows the NBA definition: the last passer is credited when the shooter scores right after the catch or within a quick move.
3. F3 and all later franchise and transaction work pause until the new engine is on `main`.
4. The app shows key actions by default, with every touch available on demand.

All other `AGENTS.md` rules stand. The rule text itself changes on the engine branch in S4.3 and reaches `main` at the S4.8 cutover, when it becomes true.

## Work

1. Add `docs/TOUCH_ENGINE_PLAN.md`: a self-contained plan holding the goal, design, approved exceptions, targets, phases S4.0–S4.8 with gates, risks and stop conditions.
2. `docs/ROADMAP.md`: update the status line; close Checkpoint A in §4.3 with one disposition per unit; add §4.4 for S4 pointing at the plan; update the §3.1 track line, the §3.2 order table and the §3.3 re-baseline matrix. Do not renumber any section.
3. `docs/PROJECT_STATUS.md`: record the Checkpoint A run with hashes, the next unit per track, and the revised gates. Leave dated historical records as written.
4. `CLAUDE.md` docs map and `docs/prompts/README.md`: index the new files.

Label measurements honestly. The Checkpoint A player-level figures came from a scratch script that is not in the repository, so they are motivation, not targets. S4.1 must re-derive them.

## Verification

Capture before and after with `--silent` and compare SHA-256:

```sh
npm run typecheck
npm run profile --silent    # 4d57f971ce39a8c6ef944828c710f31608223bfcb1f6319c6d0daee974a6c368, PASS 32/32
npm run calibrate --silent  # e19d83d8c1dc9c708f66b195fb76a453872ff99953a1aca56c139f047ced8087
node --import tsx scripts/test-determinism.ts
node --import tsx scripts/test-spacing-ab.ts
node --import tsx scripts/test-defense-ab.ts
git diff --check
```

Any difference in profile or calibrate output is a failure. Confirm that every repository path named in the changed docs exists or is explicitly described as future work.

## Out of scope

Engine code, target derivation (S4.1), event-stream changes (S4.2), and edits to `AGENTS.md`.

## Stop and surface

Stop if the source contradicts a claim this unit would record, if either hash changes, or if two canonical documents would disagree after the edit.
