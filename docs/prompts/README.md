# Archived phase implementation prompts

Per `docs/ROADMAP.md` §0's working pattern, each execution unit's final self-contained
prompt is committed here **before** it runs. This folder is a historical record: prompts
describe the contract *as prompted*; where execution diverged, the divergence is written
back into `docs/ROADMAP.md` (see §4.1's `[DIVERGENCE]` markers), never patched here.

| File | Phase |
|---|---|
| `STAGE_1_IMPLEMENTATION_PROMPT.md` | S1 — league calibration (annotated with the §4.1 divergence log and the S1-R repair record) |
| `PHASE_3_IMPLEMENTATION_PROMPT.md` | Transactions Phase 3 — cap & financial state |
| `PHASE_5A_IMPLEMENTATION_PROMPT.md` | Transactions Phase 5a — dead money, exceptions, lifecycle |
| `PHASE_5B_IMPLEMENTATION_PROMPT.md` | Transactions Phase 5b — sign-and-trade |
| `F1_TEAM_SELECTION_IMPLEMENTATION_PROMPT.md` | F1 — controlled-franchise identity (schema v7) |
| `S2C2_IMPLEMENTATION_PROMPT.md` | S2c2 — assist definition and candidate-only diet unwind |
| `S2D_IMPLEMENTATION_PROMPT.md` | S2d — activation, coupled re-baseline, and legacy-ingest retirement |
| `F2_PLAYOFFS_IMPLEMENTATION_PROMPT.md` | F2 — playoffs (schema v8; committed ahead of execution per the working pattern) |
| `S3A_LINEUP_VALIDATION_IMPLEMENTATION_PROMPT.md` | S3.a — historical lineup-model validation and behavior-preserving season-as-of projection seam |
| `S3B1_DEFENDER_ASSIGNMENT_IMPLEMENTATION_PROMPT.md` | S3.b1 — opponent-position defender assignment fidelity |
| `S3B2_DEFENDER_INFLUENCE_IMPLEMENTATION_PROMPT.md` | S3.b2 — zone-specific perimeter/interior defender influence |
| `S3C1_AND_ONE_CONDITIONING_IMPLEMENTATION_PROMPT.md` | S3.c1 — shooting-foul conditioning feasibility and identification gate (read-only; replaced the earlier FTA-neutral implementation contract, which assumed six-zone foul data the normalized PBP does not carry) |
| `S3_CHECKPOINT_A_REVIEW_PROMPT.md` | S3 Checkpoint A — read-only authorization/defer/retire review for the provisional next tranche (run 2026-12-24; outcome in ROADMAP §4.3) |
| `S4_0_ROADMAP_RESET_PROMPT.md` | S4.0 — record Checkpoint A and adopt the touch-by-touch engine plan (docs only) |
| `S4_1_TOUCH_TARGETS_PROMPT.md` | S4.1 — touch-level and player-level targets, tiers and tolerances (no engine change) |
| `S4_2_EVENT_STREAM_PROMPT.md` | S4.2 — completed passes in the play-by-play, with possession and step numbers (no outcome change) |
| `S4_3_CORE_TOUCH_LOOP_PROMPT.md` | S4.3 — the half-court touch loop, on the `touch-engine` branch |
| `S4_4_DEFENSE_PROMPT.md` | S4.4 — help, steals, blocks, fouls and contests by named defenders, on the `touch-engine` branch |
| `S4_5A_REBOUNDS_TRANSITION_PROMPT.md` | S4.5a — rebounds, putbacks, live free throws and fast breaks as real actions, on the `touch-engine` branch |
| `S4_5B_HALF_COURT_PLAYS_PROMPT.md` | S4.5b — screens, handoffs, post-ups and cuts as real actions, on the `touch-engine` branch; runs after S4.5a is reviewed |
| `S4_6_TEAM_EFFECTS_PROMPT.md` | S4.6 — usage and passing, hunting weak defenders, getting back, and the end of periods and games, on the `touch-engine` branch |

The S3 prompts are deliberately sequential. S3.a lands first; S3.b1, S3.b2, and
S3.c1 form the pre-approved first mechanics tranche; then Checkpoint A authorizes at
most one of S3.c2/S3.c3/S3.d/S3.e/S3.f. No later implementation prompt is archived
before that evidence review. S3.g remains dormant under the S2c2 assist decision.
Checkpoint A closed Stage 3 on 2026-12-24. The S4 prompts that follow are also strictly
sequential, one per phase in `docs/TOUCH_ENGINE_PLAN.md`.

**Known archive gap (recorded 2026-07-11):** the prompts for **S2a, S2b/S2b-R, S2c1,
and S2c1-R** (landed 2026-07-07 → 2026-07-10) were never committed here — a lapse, not a
policy change. Their outcome records live in `docs/ROADMAP.md` §4.2 and the generated
`docs/S2A_LEAGUE_COVERAGE.md` / `docs/S2B_RATINGS_CONTRACT.md` / `docs/S2C1_*` reports.
The archive discipline resumes with **S2c2**.
