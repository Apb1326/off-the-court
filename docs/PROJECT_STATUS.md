# Project status — verified snapshot

> **Date:** 2026-12-29 · **Active unit:** S4, the touch-by-touch engine · **Partial S3.b2 acceptance (current engine baseline):** profile PASS 32/32, stdout SHA-256 `4d57f971ce39a8c6ef944828c710f31608223bfcb1f6319c6d0daee974a6c368` · **S3.b2 decision diagnostic:** `c147250bf80c745f700947f92f1585643d8d2cae6ea0fb00269cdd7b47cc448d` · **S3.b1 implementation:** `d574f93` · **Review fix:** `f313250` · **Finalized prompt:** `eaf120c` · **Merged F2 implementation:** `694886f` · **Accepted F2 repair:** `33e4926`, merged by `c8e4b46` · **Save schema:** v8 · **NBA data schema:** 3
>
> This file answers "where is the project right now?" with executable evidence. It owns
> **nothing else**: `AGENTS.md` (hard rules) > `docs/TRANSACTIONS_ROADMAP.md` (transaction
> phase contracts) > `docs/ROADMAP.md` (global sequencing and phase specs) all take
> precedence, and this file never restates their content — it points at it. Statuses here
> follow the roadmap's maintenance rule: **earned by reported acceptance runs, never
> inferred from artifacts.** Update this file when a phase lands or a fresh verification
> run changes the picture; correct stale entries with evidence rather than silently
> rewriting them.

## Verification evidence (through 2026-12-29)

### S3 Checkpoint A (2026-12-24, read-only on `main` at `a60cebd`)

All twelve precondition commands in `docs/prompts/S3_CHECKPOINT_A_REVIEW_PROMPT.md`
exited 0, with no drift from the accepted record:

| Check | Result |
|---|---|
| profile stdout | PASS 32/32; unchanged SHA-256 `4d57f971ce39a8c6ef944828c710f31608223bfcb1f6319c6d0daee974a6c368` |
| calibrate stdout | exit 0; unchanged SHA-256 `e19d83d8c1dc9c708f66b195fb76a453872ff99953a1aca56c139f047ced8087` |
| focused S3.b1 harness stdout | unchanged SHA-256 `7a31a8827044ef5d84a269002b70f1fcb52937e963c0c9eb8e1f81dab89caa55` |
| typecheck, `validate-nba-data`, `build-league --check`, `validate-lineups --check`, S3.b2 harness, S3.c1 `--check` | PASS |
| determinism, spacing A/B, defense A/B | PASS |

The review also compared player-level output with real 2023-24 to 2025-26 box scores
(302 players, seed 2026). They came from a scratch script; S4.1 reproduced all of them with
`scripts/measure-touch-baseline.ts`, which prints this definition last. The accepted targets
use single-season rates instead, so they differ slightly (`docs/TOUCH_TARGETS.md`).

| Per 36 minutes | Engine | Real |
|---|---:|---:|
| Steals, top 15 players | 7.45 | 2.32 |
| Offensive rebounds, top 15 players | 3.67 | 5.38 |
| Defensive rebounds, point guards | 2.42 | 3.83 |
| Defensive rebounds, centers | 9.13 | 7.97 |
| Blocks, top 15 players | 1.22 | 2.60 |

Team totals for steals, rebounds and blocks are on target, so the profile does not show
these gaps. Dispositions are in `docs/ROADMAP.md` §4.3.

### S4.0 roadmap reset (docs only)

Adopts `docs/TOUCH_ENGINE_PLAN.md` and records the Checkpoint A dispositions. No engine,
script, target, tolerance, data or `AGENTS.md` change. Typecheck, determinism, spacing A/B
and defense A/B pass; profile (PASS 32/32) and calibrate stdout reproduce both hashes above.

### S4.1 touch targets

Adds two normalized contracts (`shot_context`, `pass_pairs`), the generated report
`docs/TOUCH_TARGETS.md`, and a read-only engine baseline. No engine, rating, existing
target or tolerance changed.

| Check | Result |
|---|---|
| `docs/TOUCH_TARGETS.md` | SHA-256 `0ae10efe6b4dc431d07d3fef90ca358ecae5e7dcdfe6115736785a420d6c499c` at S4.1; `--check` OK |
| profile / calibrate stdout | PASS 32/32 / exit 0; both hashes above unchanged |
| `normalize.py`, run twice | second run changes nothing; all 3,856 earlier contract files byte-identical, only `manifest.json` differs |
| `validate-nba-data` | 217 passed, 0 failed, 80 skipped |
| typecheck, `build-league --check`, every derivation and lineup `--check`, determinism, spacing A/B, defense A/B | PASS |
| baseline script, seed 2026 run twice | identical output |

**When the targets were fixed.** The first tiers and tolerances were committed (`efc09bc`)
before the engine was measured. Two independent reviews then found errors, so the list
changed after the baseline was known and before any tuning:

- Corrected: the front-court touch definition, leader shares (now over games the leader
  played), the usage input (no longer the same season's own rate), the half-court pass
  share (60%, was 53%), the assist error rates, and the pull-up tolerance (±1.5, was ±1.0,
  because two NBA sources differ by about 1.3).
- Promoted to ENFORCED: the usage gap, and top-15 blocks and assists.
- Moved to VALIDATION: pull-ups, and lost-ball steals (bad-pass steals plus the existing
  steals target already fix them).
- Replaced: wide-open share of all shots, by wide-open share of threes (ENFORCED) and of
  twos (VALIDATION). Late-clock share of attempts was added as VALIDATION.

Current engine against the targets it can already be measured on, seeds 2026, 7, 42 and 123.
The other six of the thirteen ENFORCED measures needed events the engine did not emit then;
S4.2 below adds one of them.

| Measure | Tier | Target | Engine |
|---|---|---:|---:|
| Steals per 36, top 15 | ENFORCED | 2.28 ± 0.22 | 7.28–7.40 |
| Offensive rebounds per 36, top 15 | ENFORCED | 4.84 ± 0.34 | 3.64–3.81 |
| Blocks per 36, top 15 | ENFORCED | 2.55 ± 0.20 | 1.15–1.25 |
| Assists per 36, top 15 | ENFORCED | 9.12 ± 0.40 | 7.23–7.40 |
| Attempts per 36, top usage fifth minus bottom | ENFORCED | 9.33 ± 1.00 | 1.59–1.82 |
| Top scorer's share of team points | ENFORCED | 20.4% ± 1.0 | 17.0–17.1% |
| And-one rate per made field goal | ENFORCED | 5.6% ± 0.5 | 13.7–13.8% |
| Usage against attempts per minute, correlation | VALIDATION | 0.93 ± 0.05 | 0.17–0.20 |
| Defensive rebounds per 36, top 15 | VALIDATION | 9.71 ± 0.40 | 10.02–10.15 |
| Team steal leader's share of steals | VALIDATION | 17.0% ± 1.5 | 47.5–48.5% |
| Defensive rebounds per 36, point guards | VALIDATION | 3.77 ± 0.30 | 2.42–2.47 |

The engine's players also do not match their real selves well. Per-36 correlation with
2025-26 is 0.27–0.30 for attempts and 0.32–0.35 for assists; one real season predicts the
next at 0.84 and 0.90. The baseline script prints this for all six stats.

### S4.2 event stream

Completed passes are now events, numbered by possession and step, and every steal has a
cause. The game loop reads every event a possession adds; momentum, minutes and fatigue
still move once per possession call. No outcome, rating, constant or random draw changed.

| Check | Result |
|---|---|
| 2,580 games (full schedules, seeds 2026 and 7; 50 with forced exits), before against after | result, box score, momentum, dead-ball and shot records identical; the event stream is byte-identical once passes and the new fields are removed |
| profile / calibrate stdout | PASS 32/32 / exit 0; both hashes above unchanged |
| `test-event-stream.ts` (new, 400 games) | PASS; fails as it should when the pass order or the step counter is broken on purpose |
| typecheck, determinism, spacing A/B, defense A/B, foul-out, coasting, forced exits, season, injuries, saves, migration, S3.b1 and S3.b2 harnesses, S3.c1, touch-target and lineup `--check` | PASS |
| `npm run lint` | same 4 errors and 85 warnings as `main` |
| Events per game | 239.5 to 409.8, of which 170.4 are passes |
| Median time per game | 1.32 ms before, 1.33 ms after (budget 10 ms) |
| Franchise save after 30 days | no play-by-play fields |
| Saved single game (`data/seasons/quick-sim/`), which does store its events | about 127 KB before, 213 KB after |
| `docs/TOUCH_TARGETS.md` | one definition reworded to name `stealCause`, no value changed; SHA-256 `0e415267a7ee887777b0ca1a9d8d1021ae343bc62a29ecbe7414e64f569a5bdb` |

Steals by cause per team-game, seeds 2026, 7, 42 and 123: bad pass 0.40–0.43 against
4.98 ± 0.40 (ENFORCED), lost ball 7.60–7.75 against 3.05 ± 0.40 (VALIDATION). S4.4 owns this.

**Open problems found, not caused by S4.2:**

- `buildTeamBoxScore` drops a player whose minutes round to 0.0, even if they scored, so
  the listed points can fall short of the final score. It happened twice in 2,580 games.
- `test-playoffs.ts` fails one check: its stored season hash does not match the current
  player pool. `test-s2c1-r.ts` fails its save check: the test save says version 7, and saves
  are version 8. `test-transactions.ts` and `test-contract-migration.ts` also fail on `main`;
  their failing checks concern roster and payroll figures. None of the four was changed here.

Today's engine averages 0.93 passes per shot possession, capped at two. The 2015-16
half-court average is 2.09 detected, about 2.3 after correcting for missed passes. (This was
the engine before S4.3.)

**New finding: usage hardly affects who shoots.** The player who starts a play is chosen by
usage, but 63% of shots come after a pass, and the receiver is chosen by `openManWeight`
(`src/engine/spacing.ts`), which ignores usage. The current ball-handler is excluded, so
stars give shots away. S4.3 and S4.6 own the repair.

### S4.3 core touch loop (`touch-engine` branch only)

Half-court possessions are played touch by touch. The baselines at the top of this file still
describe `main`. **The profile fails on this branch, as planned, until S4.7.**

Half-court gate, bands fixed before tuning. Eight tuning rounds on seed 2026:

| Measure, per team-game unless noted | Accept | 2026 | 7 | 42 | 123 |
|---|---|---:|---:|---:|---:|
| Passes per half-court possession, before a rebound | 2.10–2.50 | 2.14 | 2.14 | 2.13 | 2.13 |
| Half-court possessions with no pass | 9–18% | 17.0% | 17.0% | 17.0% | 17.1% |
| Half-court passes | 160–189 | 179.5 | 179.4 | 179.3 | 179.0 |
| Front-court touches outside transition | 187–211 | 196.2 | 196.0 | 196.0 | 195.8 |
| Possessions | 99–105 | 103.6 | 103.7 | 103.6 | 103.7 |

The other three seeds were checked twice. Round 7 passed on all four, but reading the sample
games showed players dribbling in place for most of a possession and centers bringing the ball
up. Round 8 fixed both, and all four seeds were run again. A clock fix in transition followed
(a play with under a second left could add time).

**Review fixes (2026-12-28).** Three independent readers of the sample quarters found six
problems, and a separate check of each fix found a few more. The table above is from after
all of them:

- Matchups now hold from one possession to the next while both players are on the floor, and
  a returning player does not take back a defender who has moved on. They were redrawn every
  possession.
- 7% of won drives are backed out, down from 26%.
- Only a steal or a credited defensive rebound can start a fast break, and never across a
  period. `TRANSITION_ELIGIBLE_RATE` was re-measured for this, 0.40 to 0.33.
- A block leaves the shot clock running; a non-shooting foul brings it up to at least 14. A
  foul before the first touch can no longer come after the shot clock has run out.
- Position now weighs on who brings the ball up (centers 1%, down from 5%).
- Foul, block and turnover wording says what happened.

They cost the profile six stats (19 out before, 25 after). With the dead-ball rule alone,
fast breaks fell to 16.5% of possessions and points stood at 114.7. Re-measuring the rate put
fast breaks back at 20.0% (target 19.7%), and with the small finishing change that gave
points 118.4 and pace 103.4. The lower total had come from too few fast breaks. Nothing was
tuned to hide it; S4.7 owns the total. No gate band moved.

**Centers off guards.** Matching one scorer at a time could leave the center on a guard, and
a substitution could do the same. A center in that spot now trades with the teammate that
leaves both pairs fitting best (0.15% of guards start with a center on them, down from 4.7%;
the rest have no bigger player to trade onto). It goes by listed position, so big men listed
as forwards (Holmgren, Hartenstein, Hayes) can still draw a guard. Points 118.4 and pace
103.6; 24 profile stats out.

| Round | Passes per possession | No pass | Passes | Touches | Pace | Points | Main change |
|---|---:|---:|---:|---:|---:|---:|---|
| 1 | 2.15 | 18.1% | 233 | 253 | 136.6 | 154.3 | slower touches, drivers finish more |
| 2 | 2.41 | 17.0% | 233 | 251 | 120.6 | 128.1 | lower late-clock values, more holds and drives |
| 3 | 2.13 | 18.9% | 194 | 212 | 114.9 | 129.1 | inbound time after makes; no credit for shots there is no time for |
| 4 | 2.14 | 16.6% | 184 | 201 | 107.2 | 117.4 | truer late-clock values, fewer early shots |
| 5 | 2.18 | 14.9% | 192 | 210 | 109.7 | 126.5 | sharper choices, fewer unforced losses |
| 6 | 2.26 | 14.1% | 194 | 211 | 106.4 | 121.9 | smaller advantage bonus, longer inbound |
| 7 | 2.13 | 14.9% | 174 | 190 | 100.5 | 113.6 | longer holds |
| 8 | 2.18 | 15.4% | 178 | 195 | 101.0 | 114.0 | repeated holds fade, better handlers bring it up |
| review fixes | 2.14 | 16.9% | 179 | 196 | 103.4 | 118.4 | six fixes above; finish weight 8 to 7 |
| centers off guards | 2.14 | 17.0% | 179 | 196 | 103.6 | 118.4 | no tuning |

| Check | Result |
|---|---|
| profile stdout (branch only) | FAIL, 24 of 32 out; SHA-256 `0b365087544942a034600820665aba3b3df3fbab23c5c5fbfdfa186df2441dd5` |
| calibrate stdout (branch only) | exit 0; SHA-256 `a5f95b0c1944c37053aca1f57ad588eeff886c9fc5f1001f2189111f8ff85bce` |
| `test-touch-loop.ts` (new) | PASS; fails as it should when a perimeter catch may shoot at the rim, when possessions share one random stream, or when any of the reviewed bugs it covers is put back |
| `test-event-stream.ts` (rules 3, 5, 6, 7 and 10 updated) | PASS on 400 games, and on 3,600 in a wider run |
| typecheck, determinism, spacing A/B, defense A/B, coasting, foul-out, forced exits, season, injuries, saves, migration, S3.b1 and S3.b2 harnesses, target, lineup and league `--check` | PASS |
| `derive-s3c1-shooting-fouls.ts --check` | FAIL, expected: the report measures the engine on `main`; S4.4 owns it |
| `test-playoffs.ts`, `test-s2c1-r.ts` | fail as on `main` |
| `npm run lint` | 4 errors, as on `main`; one warning fewer |
| Median time per game | about 8.6 ms (1.3 on `main`, budget 10) |
| `docs/TOUCH_TARGETS.md` | front-court touch definition corrected, no target or tolerance changed; SHA-256 `f15ca19bbe87aff0f7cd9294001980f2c0fa3dd7758743d293e53e0a2d5b56c9` |

Profile misses and who owns them. Points, FG%, assists, turnovers and average margin (12.8) are in band.

| Measure | Target | Engine | Owner |
|---|---:|---:|---|
| Pace (profile band is ±1.0) | 102.0 | 101.0 | S4.7 |
| Rim share / mid share / three share | 28.7 / 30.4 / 40.9% | 21.0 / 35.3 / 43.7% | S4.5 |
| 3P%, long-mid FG%, most other zone percentages | 36.2%, 41.3% | 38.2%, 45.1% | S4.4 (contests), S4.7 |
| FTA | 22.3 | 20.2 | S4.4 |
| Steals, blocks | 8.0, 5.0 | 7.1, 3.9 | S4.4 |
| Rebounds | 43.8 | 44.8 | S4.5 |

Player-level numbers moved toward reality where usage now matters: usage against attempts per
minute 0.70 (0.17–0.20 on `main`, target 0.93), and steals per 36 for the top 15 players 3.08
(7.3 on `main`, target 2.28). The attempts gap between top and bottom usage fifths went from
1.6–1.8 to 11.4 (target 9.33), so it now overshoots.

**Known weak spots, not caught by the gate:**

- 34% of shots come with under 7 seconds on the shot clock, against 18%. Late shots are not hard
  enough yet, so waiting costs too little.
- 9.9 pull-ups per team-game against 22.3.
- Teams do not hold for the last shot of a period.

### S4.4 defense (`touch-engine` branch only)

Matchups by size and skill, help, switches after help, double-teams, steals, openness, blocks
and fouls now happen during the touches, and each is credited to the defender who did it.
**The profile still fails on this branch, as planned, until S4.7.**

Defense gate, bands fixed before tuning. Ten tuning rounds on seed 2026:

| Measure, per team-game unless noted | Accept | 2026 | 7 | 42 | 123 |
|---|---|---:|---:|---:|---:|
| Turnovers | 13.1–15.1 | 13.97 | 14.01 | 14.18 | 14.15 |
| Steals | 7.4–8.6 | 7.49 | 7.52 | 7.65 | 7.60 |
| Half-court steals that come off a pass | 55–69% | 61.6% | 62.0% | 62.4% | 61.0% |
| Steals per 36, top 15 | 1.95–2.75 | 2.16 | 2.13 | 2.15 | 2.04 |
| Team steal leader's share | ≤ 20% | 18.0% | 18.1% | 17.5% | 17.7% |
| Blocks | 4.5–5.5 | 5.12 | 5.13 | 5.12 | 5.10 |
| Blocks per 36, top 15 | 2.1–3.0 | 2.27 | 2.19 | 2.25 | 2.26 |
| Same-player block correlation | ≥ 0.70 | 0.87 | 0.86 | 0.85 | 0.85 |
| And-one rate per made shot | 4.6–6.6% | 5.4% | 5.4% | 5.5% | 5.4% |
| Free-throw attempts | 20.3–24.3 | 22.3 | 22.6 | 22.5 | 22.1 |
| Open share of threes, half court | 44–55% | 47.2% | 47.4% | 47.3% | 47.3% |
| Open share of twos, half court | 4–11% | 6.3% | 6.3% | 6.2% | 6.3% |
| Effective shooting under 4 seconds | 41–46% | 43.6% | 43.5% | 43.4% | 43.6% |
| Passes per half-court possession, before a rebound | 2.10–2.50 | 2.13 | 2.13 | 2.13 | 2.13 |
| Half-court possessions with no pass | 9–18% | 17.0% | 17.0% | 17.1% | 16.9% |
| Half-court passes | 160–189 | 184.9 | 185.3 | 185.0 | 185.3 |
| Front-court touches outside transition | 187–211 | 199.6 | 200.0 | 199.7 | 200.1 |
| Possessions | 99–105 | 102.6 | 102.8 | 102.9 | 102.8 |

The other three seeds were run twice. They passed after round 10. The new tests then found a
bug: when a pass went to a player left open, the defender who had left still counted as
guarding them, and could foul them. It was fixed with no constant changed, and all four seeds were run again; the table is
from after the fix.

**The S3.c1 conflict is resolved.** Free throws, and-ones and attempts are in band together.
Attempts fell from 91.2 to 90.0; the prompt predicted a fall of one to two.

| Round | What changed | What moved |
|---|---|---|
| 1 | first reading | steals 7.1, blocks 3.9, free throws 19.3, attempts 87.2, possessions 98.6 |
| 2 | more steals, blocks and fouls; tighter defense late; shorter holds | all five up |
| 3 | openness of threes; help on paint catches; contest effect re-measured | open threes near 49% |
| 4 | fouls, blocks, late clock, pass weight | free throws in band |
| 5–6 | blocks bend upward for elite blockers; late clock harder | top-15 blocks up |
| 7–8 | more help, given mostly by the best rim protector | gate passed |
| 9 | after reading games: size counts for more in matchups, handlers look for the open man | too many passes |
| 10 | pass weight, open-man weight, charges, elite blocks, holds | gate passed |

| Check | Result |
|---|---|
| profile stdout (branch only) | FAIL, 19 of 32 out (24 before); SHA-256 `a3a47b2ded2e4a29c8b8f86e260120729bcb50420edde9114057c63d60909871` |
| calibrate stdout (branch only) | exit 0; SHA-256 `6bb5bb13a1bd373f66b447a4af6779ea023e54380f5d385c707de9f26ca12a20` |
| `test-touch-loop.ts` (defense rules and mechanics added) | PASS; fails as it should when steals go to the best thief instead of the man in the play, when switches outlive the possession, when penalty free throws go to the wrong player, and when offensive fouls count as team fouls |
| `test-event-stream.ts` (off-ball fouls allowed in rule 5; rules 12 and 13 added) | PASS; fails when a foul is counted twice |
| `test-spacing-ab.ts` | PASS, +7.1 rim and +2.5 TS. Raised from 60 to 300 games, thresholds unchanged: at 60 the new engine read +1.5 and just failed, which was sampling noise |
| typecheck, determinism, defense A/B, coasting, foul-out, forced exits, season, monotonic, injuries, saves, migration, S3.b1 and S3.b2 harnesses, target, lineup and league `--check` | PASS |
| `npm run lint` | 0 errors and 83 warnings (4 and 84 before; the four errors were in the deleted S3.c1 script) |
| `test-playoffs.ts` | fails the one check that it fails on `main` |
| `test-s2c1-r.ts` | fails its save check, as on `main`; the selector band holds on all three seeds |
| Time per game | about 20 ms (8.6 before, budget 50) |
| `scripts/derive-s3c1-shooting-fouls.ts` | deleted; its report is frozen |

Profile misses and who owns them. Pace, attempts, free throws, rebounds, steals, blocks,
turnovers and average margin are in band.

| Measure | Target | Before | Now | Owner |
|---|---:|---:|---:|---|
| Points | 114.5 | 118.4 | 121.7 | S4.7 |
| Points per possession | 1.123 | 1.143 | 1.186 | S4.7 |
| FG% | 47.1% | 47.6% | 49.2% | S4.7 |
| FG% at the rim / short midrange / long midrange | 66.6 / 44.1 / 41.3% | 67.5 / 45.9 / 44.8% | 74.1 / 48.6 / 44.6% | S4.7 |
| 3P% / attempts | 36.2% / 36.6 | 38.6% / 38.2 | 38.6% / 40.6 | S4.5a and S4.5b (shot mix), S4.7 |
| Rim share / mid share / three share | 28.7 / 30.4 / 40.9% | 22.1 / 36.0 / 41.9% | 20.9 / 34.0 / 45.1% | S4.5a, S4.5b |
| Assists | 26.7 | 27.0 | 28.4 | S4.5a, S4.5b, S4.7 |

**Why FG% rose.** A fouled miss is not an attempt, and there
are now far more of them (7.6 fouled missed twos per team-game, NBA 7.3) and fewer and-ones. That lifts
FG% near the rim without the ball going in more often: counting fouled shots and leaving out blocks,
twos went in 52.7% of the time against 53.8% before. The base percentages were tuned for the old foul rule
and must come down in S4.7.

**Known weak spots, not caught by the gate:**

- The best rim protectors are still held back. Wembanyama blocks about 1.8 per 36 against a real 3.8.
- 19.5% of half-court shots have a defender within two feet, against 11.6%. Total openness is
  right at the open end and too tight at the other.
- 25% of shots come with under 7 seconds left, against 18% (31% before).
- 6.9 fouls per team-game away from a shot, against 5.8 plus 1.2 loose-ball fouls.
- 9.9 pull-ups and 44.9 drives per team-game against 22.3 and 47.8 (S4.5b).
- Only guards are protected from centers, so a center can still guard a big wing such as
  Dončić.
- Team fouls carry from the fourth quarter into overtime. This was so before S4.4.

### S4.5a rebounds, second chances and fast breaks (`touch-engine` branch only)

One contest among the ten players decides who gets a rebound and which team does. Missed last free
throws are live, loose-ball fouls happen in the scramble, rebounders go straight back up or kick it out,
and fast breaks are played touch by touch until they score, fail or become a half-court possession.
**The profile still fails on this branch, as planned, until S4.7.**

Gate, bands fixed before tuning. Seven tuning rounds and one correction after review, each on seed 2026, then the other three seeds with no change:

| Measure, per team-game unless noted | NBA | Accept | 2026 | 7 | 42 | 123 |
|---|---:|---|---:|---:|---:|---:|
| Offensive rebounds | 11.0 | 10–12 | 10.83 | 10.74 | 10.89 | 10.87 |
| Defensive rebounds | 32.8 | 31.3–34.3 | 32.32 | 32.32 | 32.31 | 32.47 |
| Offense's share of live rebounds, missed field goals, % | 29.1 | 27–31 | 29.22 | 29.08 | 29.39 | 29.19 |
| – from 0–3 ft, % | 37.6 | 33–42 | 37.74 | 37.36 | 38.80 | 37.22 |
| – from three, % | 25.3 | 23–28 | 25.01 | 24.64 | 24.75 | 24.76 |
| – blocked, % | 41.1 | 36–46 | 39.84 | 40.71 | 40.90 | 40.76 |
| Offensive rebounds per 36, top 15 | 4.84 | 4.2–5.5 | 4.94 | 4.93 | 5.02 | 5.14 |
| Defensive rebounds per 36, point guards | 3.77 | 3.2–4.4 | 3.44 | 3.43 | 3.43 | 3.44 |
| Defensive rebounds per 36, centers | 8.00 | 7.3–8.8 | 7.50 | 7.54 | 7.52 | 7.57 |
| Rebounder's own shot within 3 s | 4.70 | 3.9–5.5 | 4.62 | 4.54 | 4.59 | 4.58 |
| Loose-ball fouls | 1.24 | 0.9–1.6 | 1.12 | 1.09 | 1.09 | 1.10 |
| Transition points per play | 1.14 | 1.05–1.23 | 1.14 | 1.14 | 1.14 | 1.13 |
| Transition plays lost to turnovers, % | 11.8 | 9.5–14.5 | 12.17 | 12.15 | 12.25 | 12.38 |
| Shots within 4 s of a steal | 2.14 | 1.5–2.8 | 2.16 | 2.16 | 2.21 | 2.21 |
| Shots within 7 s of a defensive rebound | 10.3 | 9–11.8 | 11.36 | 11.30 | 11.32 | 11.40 |
| Transition share of plays, % | 19.7 | 17–22 | 19.94 | 19.87 | 19.89 | 20.03 |
| Front-court touches, whole game | 212.12 | 200–224 | 222.28 | 222.47 | 223.32 | 222.46 |

The S4.3 and S4.4 rows, bands unchanged:

| Measure, per team-game unless noted | Accept | 2026 | 7 | 42 | 123 |
|---|---|---:|---:|---:|---:|
| Passes per half-court possession, before a rebound | 2.1–2.5 | 2.28 | 2.28 | 2.29 | 2.28 |
| Half-court possessions with no pass, % | 9–18 | 15.78 | 15.86 | 15.60 | 15.67 |
| Half-court passes | 160–189 | 174.78 | 175.13 | 175.21 | 174.81 |
| Front-court touches outside transition | 187–211 | 187.87 | 188.06 | 188.27 | 187.74 |
| Possessions | 99–105 | 103.73 | 103.77 | 103.70 | 103.85 |
| Turnovers | 13.1–15.1 | 13.47 | 13.52 | 13.54 | 13.67 |
| Steals | 7.4–8.6 | 7.69 | 7.74 | 7.75 | 7.81 |
| Half-court steals that come off a pass, % | 55–69 | 64.95 | 65.07 | 64.48 | 64.82 |
| Steals per 36, top 15 | 1.95–2.75 | 2.33 | 2.31 | 2.38 | 2.31 |
| Team steal leader's share, % | 0–20 | 18.80 | 18.66 | 18.42 | 18.74 |
| Blocks | 4.5–5.5 | 5.14 | 5.09 | 5.09 | 5.09 |
| Blocks per 36, top 15 | 2.1–3 | 2.85 | 2.86 | 2.74 | 2.85 |
| Same-player block correlation | 0.7–1 | 0.89 | 0.90 | 0.89 | 0.89 |
| And-one rate per made shot, % | 4.6–6.6 | 5.60 | 5.61 | 5.70 | 5.59 |
| Free-throw attempts | 20.3–24.3 | 22.60 | 22.78 | 22.52 | 22.85 |
| Open share of threes, half court, % | 44–55 | 46.20 | 46.11 | 46.06 | 45.94 |
| Open share of twos, half court, % | 4–11 | 5.31 | 5.48 | 5.43 | 5.39 |
| Effective shooting under 4 seconds, % | 41–46 | 43.45 | 44.29 | 44.22 | 43.79 |

**Where the points came from.** Full seasons on seed 2026, after each part:

| After | Points | Attempts |
|---|---:|---:|
| S4.4 | 121.7 | 90.0 |
| Rebounds, live free throws, loose-ball fouls | 123.7 | 91.6 |
| Putbacks and kick-outs | 125.1 | 93.2 |
| Fast breaks touch by touch | 125.3 | 92.7 |
| Fast-break rate | 130.4 | 95.3 |
| Tuning | 123.8 | 91.2 |
| Correction after review | 122.0 | 91.1 |

**The fast-break rate stopped the work once.** `TRANSITION_ELIGIBLE_RATE` was measured once, 0.33 to
0.247, which makes transition the same share of plays as the lineups' average `transitionFreq` (19.7%).
It moved three figures in `docs/S3_LINEUP_VALIDATION.md` by 0.0001, so `--check` failed. The maintainer
chose to keep the rate and regenerate the report (2026-12-29). The same rate took points (130.4) and
attempts (+5.3) past the unit's limits of 130 and +4; slower breaks brought both back inside.

| Round | What changed | What moved |
|---|---|---|
| 1 | slower pushes, fewer passes on a break | turnovers on a break in band; pace hardly moved |
| 2 | a pass thrown ahead takes the time a runner needs; more half-court passing | pace, points and attempts inside |
| 3 | fewer passes and stops on a break, more putbacks, riskier passes | touches 240 to 224; quick shots back up |
| 4 | longer pushes, holds and breaks, more strips, fewer blocks | the S4.5a rows all pass |
| 5 | more passing, less reward for elite shot blockers | two rows left |
| 6 | the same again, slower pushes after steals | every row passes |
| 7 | a little more passing | margin on half-court touches; assists up slightly |
| Review, 2026-12-30 | a rebounder's team brings the ball up in 0.8 to 6.1 seconds instead of 3.1 to 5.0, attacks more and pulls up less on a break, and stops more often; more fouls away from a shot; fewer on missed twos; less reward for elite shot blockers | below |

**The correction after review.** The gate passed but hid two faults.

- Shots after a rebound came almost all at once. The gate counts them within 7 seconds and did not see it.
- Fouls away from a shot, loose balls included, had fallen from 6.9 to 5.7 per team-game against 7.05. They are now 7.1. Fouled twos had risen to 31.8% of unblocked misses against the [measured] 27.7%, because more shots came at the rim; they are now 28.1%.

| Shots per team-game, seconds after a player's defensive rebound | 0–4 | 5–7 | 8–11 | 12–15 |
|---|---:|---:|---:|---:|
| NBA | 3.96 | 6.37 | 6.69 | 4.26 |
| Before the correction | 0.97 | 10.21 | 6.31 | 2.97 |
| After | 3.29 | 8.05 | 5.41 | 3.19 |

The engine rows are from 200 and 300 games. The peak is lower but still there.

| Check | Result |
|---|---|
| profile stdout (branch only) | FAIL, 22 of 32 out (19 before S4.5a); SHA-256 `47df3ec9077574943d2e4bdded70112eb3ed09fcac1666d5c670eaec0641ef10` |
| calibrate stdout (branch only) | exit 0; engine row 120.9 to 121.7 points; SHA-256 `434ce7c833fc55c253fa5517e2f400425ffbba96cd53c4ba91308debbd3e1682` |
| `test-touch-loop.ts` (twelve rules added in `scripts/live-ball-checks.ts`; its parts run side by side) | PASS in about 35 s; fails as it should when a rebound goes to the wrong team, a made free throw is rebounded or a missed one is not, players change before a loose-ball foul, a sixth foul leaves the fouler in, a second chance rolls for another break, and a trade of men outlives the possession or comes from nowhere |
| `test-event-stream.ts` (rules 14 and 15 added; assists on a break lose their exception) | PASS |
| `test-spacing-ab.ts` | PASS, +8.7 rim and +2.2 TS |
| typecheck, determinism, defense A/B, coasting, foul-out, forced exits, season, monotonic, injuries, saves, migration, S3.b1 and S3.b2 harnesses, target, lineup and league `--check` | PASS |
| `npm run lint` | 0 errors and 83 warnings, as before |
| `test-playoffs.ts` | fails the one check that it fails on `main` |
| `test-s2c1-r.ts` | still fails. New: its play-type band (6 points) is out, at about 14. It counts the labels on events: breaks now happen more often, putbacks have a label of their own, and plays after a stalled break are labelled by the new table. The selector still picks half-court sets close to its targets. S4.5b finishes the labels and owns this |
| `docs/TOUCH_TARGETS.md` | S4.5 reference rows added, no value, tier or tolerance changed; SHA-256 `c074584561dd004e901eaa80805e3b817bc8c9a61b327cb15c748983d43823e6` |
| `docs/S3_LINEUP_VALIDATION.md` | regenerated; SHA-256 `9eb34b20265e5d5cc8c896442fc2bb6033b253701dfd9ee3b934ae97f0a3d5e9` |
| Time per game | about 39 ms (19.4 before on the same machine). The maintainer lifted the 50 ms limit on 2026-12-30 until the speed pass after S4.6 |
| Starters' minutes | 28.1 to 27.9, from fewer dead balls (55.8 to 52.2 a game) |

Profile misses and who owns them. Rebounds, steals, blocks, free throws,
the rim share and average margin are in band.

| Measure | Target | Before | Now | Owner |
|---|---:|---:|---:|---|
| Pace / attempts | 102.0 / 89.1 | 102.6 / 90.0 | 103.7 / 91.1 | S4.7 |
| Points / points per possession | 114.5 / 1.123 | 121.7 / 1.186 | 122.0 / 1.176 | S4.7 |
| FG% | 47.1% | 49.2% | 50.0% | S4.7 |
| FG% at the rim / short midrange / long midrange | 66.6 / 44.1 / 41.3% | 74.1 / 48.6 / 44.6% | 70.2 / 47.1 / 44.1% | S4.7 |
| 3P% (every zone) | 36.2% | 38.6% | 38.1% | S4.7 |
| Three-point attempts | 36.6 | 40.6 | 34.3 | S4.5b |
| Rim share / mid share / three share | 28.7 / 30.4 / 40.9% | 20.9 / 34.0 / 45.1% | 27.9 (in band) / 34.5 / 37.6% | S4.5b |
| Shares of long midrange, corner, above the break and deep | 7.3 / 10.6 / 23.3 / 7.0% | 5.7 / 14.6 / 23.7 / 6.8% | 4.6 / 12.1 / 20.0 / 5.5% | S4.5b |
| Assists | 26.7 | 28.4 | 23.7 | S4.5b, S4.7 |
| Turnovers | 14.1 | 14.0 | 13.5 | S4.5b (illegal screens), S4.7 |

**Known weak spots, not caught by the gate:**

- Shots within 3 seconds of an offensive rebound go in 59.0% of the time against 53.8%, and 13% of them are
  threes against 23%. The first follows the rim percentage (S4.7); the second needs players placed
  around the floor (S4.5b).
- Too many shots still come 5 to 7 seconds after a rebound, 8.1 against 6.4, and too few from 8 to 15 (S4.7).
- Threes fell with the correction: 34.3 attempts against 36.6, and assists to 23.7 against 26.7 (S4.5b).
- Fewer drives (38.7 against 47.8) and fewer assists for the best passers than before S4.5a (S4.5b, S4.6).
- 26% of shots still come with under 7 seconds left, against 18% (S4.7).
- A guard who wins a long rebound can still tip it in, because every rebounder starts in the paint (S4.5b).

### S4.5b screens, handoffs, post-ups and cuts (`touch-engine` branch only)

A teammate screens for the handler, and the defense drops, switches or traps. The screener rolls or
pops. Players hand it off, run off screens, cut, and back defenders down in the post, and the set decides
which of these starts the possession. A play is labelled by how the player who ended it came to have the
ball. No play adds accuracy by its name any more: `PLAY_TYPE_EFFICIENCY_MOD` is gone.
**The profile still fails on this branch, as planned, until S4.7.**

Gate, bands fixed before tuning. Tuned on seed 2026, then all four seeds were run. Shortly before that run,
long rebounds stopped always starting under the basket, and one constant moved with it:

| Measure, per team-game unless noted | NBA | Accept | 2026 | 7 | 42 | 123 |
|---|---:|---|---:|---:|---:|---:|
| Spot-up, share of plays, % | 25.6 | 22–29 | 28.44 | 28.46 | 28.40 | 28.39 |
| Isolation | 8.2 | 6–10.5 | 7.49 | 7.47 | 7.45 | 7.45 |
| Pick-and-roll, handler | 19.1 | 16–22 | 20.57 | 20.54 | 20.58 | 20.63 |
| Pick-and-roll, roll man | 6.2 | 4.7–7.7 | 5.41 | 5.53 | 5.45 | 5.42 |
| Cut | 7.3 | 5.5–9 | 5.93 | 5.92 | 5.85 | 5.99 |
| Handoff | 5.5 | 4–7 | 5.12 | 5.08 | 5.13 | 5.13 |
| Post-up | 4.2 | 3–5.5 | 3.25 | 3.26 | 3.25 | 3.22 |
| Off screen | 4.1 | 3–5.5 | 3.92 | 3.94 | 3.93 | 3.95 |
| Pull-up attempts | 22.28 | 18–26 | 20.09 | 20.10 | 20.24 | 20.39 |
| Catch-and-shoot attempts | 27.60 | 25–30.5 | 28.12 | 28.21 | 28.19 | 28.10 |
| Drives | 47.76 | 43–52.5 | 44.29 | 44.31 | 44.19 | 44.27 |
| Post touches | 4.36 | 3.5–5.2 | 5.09 | 5.13 | 5.08 | 5.03 |
| Paint touches | 21.96 | 18–26 | 24.74 | 24.76 | 24.63 | 24.84 |
| Offensive fouls | 1.47 | 1.2–1.8 | 1.41 | 1.44 | 1.37 | 1.40 |
| Charges | 0.35 | 0.2–0.6 | 0.45 | 0.46 | 0.45 | 0.44 |

The S4.3, S4.4 and S4.5a rows, bands unchanged:

| Measure, per team-game unless noted | NBA | Accept | 2026 | 7 | 42 | 123 |
|---|---:|---|---:|---:|---:|---:|
| Passes per half-court possession, before a rebound | 2.30 | 2.1–2.5 | 2.27 | 2.27 | 2.27 | 2.27 |
| Half-court possessions with no pass, % | 12-15 | 9–18 | 14.47 | 14.48 | 14.44 | 14.55 |
| Half-court passes | 171 | 160–189 | 175.56 | 175.80 | 175.94 | 176.02 |
| Front-court touches outside transition | 199 | 187–211 | 188.44 | 188.56 | 188.71 | 188.88 |
| Possessions (profile pace) | 101.98 | 99–105 | 103.83 | 103.91 | 103.80 | 103.66 |
| Turnovers | 14.1 | 13.1–15.1 | 13.38 | 13.40 | 13.36 | 13.34 |
| Steals | 8.0 | 7.4–8.6 | 7.78 | 7.77 | 7.76 | 7.71 |
| Half-court steals that come off a pass, % | 62 | 55–69 | 62.94 | 63.14 | 63.68 | 62.89 |
| Steals per 36, top 15 | 2.28 | 1.95–2.75 | 2.31 | 2.26 | 2.29 | 2.23 |
| Team steal leader's share, % | 17.0 | 0–20 | 18.99 | 18.41 | 18.59 | 18.40 |
| Blocks | 5.0 | 4.5–5.5 | 4.82 | 4.77 | 4.80 | 4.71 |
| Blocks per 36, top 15 | 2.55 | 2.1–3 | 2.57 | 2.51 | 2.54 | 2.50 |
| Same-player block correlation | 0.90 | 0.7–1 | 0.87 | 0.88 | 0.89 | 0.88 |
| And-one rate per made shot, % | 5.6 | 4.6–6.6 | 5.93 | 6.15 | 5.94 | 6.03 |
| Free-throw attempts | 22.3 | 20.3–24.3 | 22.77 | 22.92 | 22.51 | 22.49 |
| Open share of threes, half court, % | 49.3 | 44–55 | 50.19 | 49.95 | 50.16 | 50.26 |
| Open share of twos, half court, % | 7.2 | 4–11 | 6.21 | 6.16 | 6.05 | 6.35 |
| Effective shooting under 4 seconds, % | 43.1 | 41–46 | 45.13 | 45.14 | 45.38 | 45.17 |
| Offensive rebounds | 11.0 | 10–12 | 10.68 | 10.58 | 10.59 | 10.59 |
| Defensive rebounds | 32.8 | 31.3–34.3 | 31.46 | 31.42 | 31.50 | 31.37 |
| Offense's share of live rebounds, missed field goals, % | 29.1 | 27–31 | 29.47 | 29.36 | 29.33 | 29.42 |
| – from 0–3 ft, % | 37.6 | 33–42 | 38.62 | 38.47 | 37.47 | 38.52 |
| – from three, % | 25.3 | 23–28 | 24.57 | 24.75 | 24.48 | 24.81 |
| – blocked, % | 41.1 | 36–46 | 40.72 | 40.99 | 40.70 | 40.70 |
| Offensive rebounds per 36, top 15 | 4.84 | 4.2–5.5 | 5.08 | 4.82 | 4.87 | 4.88 |
| Defensive rebounds per 36, point guards | 3.77 | 3.2–4.4 | 3.29 | 3.31 | 3.30 | 3.34 |
| Defensive rebounds per 36, centers | 8.00 | 7.3–8.8 | 7.44 | 7.49 | 7.40 | 7.46 |
| Rebounder's own shot within 3 s | 4.70 | 3.9–5.5 | 4.20 | 4.09 | 4.09 | 4.03 |
| Loose-ball fouls | 1.24 | 0.9–1.6 | 1.06 | 1.09 | 1.11 | 1.07 |
| Transition: points per play | 1.14 | 1.05–1.23 | 1.18 | 1.19 | 1.18 | 1.18 |
| Transition: plays lost to turnovers, % | 11.8 | 9.5–14.5 | 10.20 | 10.19 | 10.44 | 10.02 |
| Shots within 4 s of a steal | 2.14 | 1.5–2.8 | 2.23 | 2.21 | 2.23 | 2.21 |
| Shots within 7 s of a defensive rebound | 10.3 | 9–11.8 | 11.44 | 11.42 | 11.58 | 11.48 |
| Transition, share of plays, % | 19.7 | 17–22 | 19.86 | 19.81 | 19.95 | 19.83 |
| Front-court touches, whole game | 212.12 | 200–224 | 223.02 | 222.84 | 223.36 | 223.22 |

How plays end, seed 2026:

| Play | Share, NBA | Share | Points, NBA | Points |
|---|---:|---:|---:|---:|
| Spot-up | 25.6% | 28.4% | 1.06 | 1.09 |
| Pick-and-roll, handler | 19.1% | 20.6% | 0.90 | 1.01 |
| Transition | 19.7% | 19.9% | 1.14 | 1.18 |
| Isolation | 8.2% | 7.5% | 0.93 | 0.99 |
| Cut | 7.3% | 5.9% | 1.31 | 1.45 |
| Pick-and-roll, roll man | 6.2% | 5.4% | 1.13 | 1.45 |
| Handoff | 5.5% | 5.1% | 0.95 | 1.09 |
| Off screen | 4.1% | 3.9% | 1.00 | 1.11 |
| Post-up | 4.2% | 3.3% | 1.01 | 1.26 |

**The rim prediction held.** Real cuts, rolls and posts took the rim share from 27.9% to 29.1%, against
28.7%, with the zone tables untouched. The same plays pushed threes down, which was not predicted.

**What the play-label bonus was worth.** 1.7 points of percentage on the average two and 2.4 on the average
three, S4.5a's two entries included. Both went into `TOUCH_CONTEST_SHIFT`. Accuracy by zone moved by at most
1.4 points; FG% rose 1.5, mostly because more shots come at the rim.

| Round | What changed | What moved |
|---|---|---|
| 1–2 | far fewer passes to cutters and rollers; quicker shots off a screen held back | cuts 35% to 7% of plays, points 163 to 124 |
| 3–4 | players shoot or go at the moment of the catch | catch-and-shoot 21 to 30 |
| 5–6 | more rolls, handoffs and off-ball screens; more passes and drives | the play mix in band |
| 7–8 | the label bonus folded in; longer holds | threes and rim share up, pace down |
| 9–11 | small moves on late shots, posts and breaks | every row passes |

| Check | Result |
|---|---|
| profile stdout (branch only) | FAIL, 23 of 32 out (22 before); SHA-256 `933dd1b73236587bb9cda1041ba729fdca6b21f414013da95de2c26721f53cc7` |
| calibrate stdout (branch only) | exit 0; engine row 121.7 to 123.5 points; SHA-256 `8d0453d59ffd665c0b054ab6c70e93b742725a857ef55f524b4d45a7fbcaa9ef` |
| `test-touch-loop.ts` | PASS in about 80 s. New rules: switches trade the two defenders they name, switching costs open pull-ups and leaves guards on centers, posts are worth more on a small defender, rolls are better with shooters, illegal screens, labels for all eleven kinds of play. It fails as it should when a switch is hidden, an illegal screen counts on the team, and a cut is mislabelled |
| `test-event-stream.ts` | PASS, with rule 16 for the new fields; rule 13 allows `offBall` on an illegal screen |
| `test-spacing-ab.ts` | PASS, +8.8 rim and +2.1 TS |
| typecheck, determinism, defense A/B, coasting, foul-out, forced exits, season, monotonic, injuries, saves, migration, S3.b1 and S3.b2 harnesses, target, lineup and league `--check` | PASS |
| `npm run lint` | 0 errors and 83 warnings, as before |
| `test-playoffs.ts` | fails the one check that it fails on `main` |
| `test-s2c1-r.ts` | still fails; its play-type band (6 points) is out at 9.3 to 9.4, from about 14 |
| Time per game | about 90 ms (39 before). No limit until the speed pass after S4.6 |

Two tests changed for reasons other than new events. The steals test now uses a lineup that seldom calls for
screens, because a switch puts the other thief on the ball; its limit is unchanged. Two harnesses lost the
play-type argument of `resolveShot`.

Profile misses and who owns them. Free throws, offensive rebounds, steals, blocks, the rim share and average
margin are in band.

| Measure | Target | Before | Now | Owner |
|---|---:|---:|---:|---|
| Pace / attempts | 102.0 / 89.1 | 103.7 / 91.1 | 103.8 / 91.1 | S4.7 |
| Points / points per possession | 114.5 / 1.123 | 122.0 / 1.176 | 123.5 / 1.190 | S4.7 |
| FG% | 47.1% | 50.0% | 51.5% | S4.7 |
| FG% at the rim / short midrange / long midrange | 66.6 / 44.1 / 41.3% | 70.2 / 47.1 / 44.1% | 71.6 / 48.5 / 44.7% | S4.7 |
| 3P% (corner and above the break) | 36.2% | 38.1% | 38.1% | S4.7 |
| Three-point attempts | 36.6 | 34.3 | 31.3 | S4.7 |
| Rim share / mid share / three share | 28.7 / 30.4 / 40.9% | 27.9 / 34.5 / 37.6% | 29.1 (in band) / 36.5 / 34.4% | S4.7 |
| Shares of short midrange, long midrange, corner, above the break and deep | 23.1 / 7.3 / 10.6 / 23.3 / 7.0% | 29.8 / 4.6 / 12.1 / 20.0 / 5.5% | 31.3 / 5.2 / 8.4 / 20.9 / 5.0% | S4.7 |
| Defensive / all rebounds | 32.8 / 43.8 | 32.3 / 43.2 (in band) | 31.5 / 42.1 | S4.7 |
| Assists | 26.7 | 23.7 | 25.6 | S4.6, S4.7 |
| Turnovers | 14.1 | 13.5 | 13.4 | S4.7 |

**Known weak spots, not caught by the gate:**

- **Threes fell again**, to 31.3 attempts against 36.6, and short midrange takes 31.3% of shots against 23.1%. Pull-ups, drives and posts now happen for real, but they share zone tables that were made for whole plays, and this unit was told to leave those tables alone.
- **Rolls and post-ups score too well:** 1.45 points a play for the roll man against 1.13, and 1.26 for post-ups against 1.01. Both follow the high accuracy inside (S4.7).
- **Post touches** end in a turnover 1% of the time against 6%, and in a shot 55% against 45%.
- **Help comes within 3 seconds of 22% of screens.** The 2015-16 detector found 48%, but it counted looser help.
- **On-ball screens:** 0.87 per half-court possession, 19% switched, 6% trapped. The only counts, from 2015-16, are 1.05 and 10%.
- **Screen assists** are 11.1 against 8.05. The tally counts every make straight off a screen or a handoff.
- **Shot attempts land on the right players a little less well:** correlation 0.69 with 2025-26, from 0.74 (S4.6).
- 25% of shots still come with under 7 seconds left, against 18% (S4.7).

### F2 playoffs acceptance repair (accepted and merged)

`694886f` merged the initial F2 implementation but it was not accepted. Repair commit
`33e4926` restores the original contract and merge `c8e4b46` carries it on `main`:
regular-season output is byte-identical to `349575c`;
all completed games live in one append-only `results` ledger; series wins, winners,
status, and champion are derived from bracket construction plus that ledger; candidate-v8
mirrors are canonicalized at the save boundary; and injury history is immutable onset
evidence with its missed-game count derived from results. The live 86-game-per-team
schedule remains at its 1,290-game regular boundary.

| Command | Result |
|---|---|
| `npm run typecheck` | PASS (clean) |
| `node --import tsx scripts/test-playoffs.ts` | PASS — exact `349575c` regular projection SHA, seed-2026 same-date order, regular invalid-roster compatibility, atomic playoff failure/retry, rest boundary, derived champion, replay idempotence, one-shot/day-by-day byte identity |
| `node --import tsx scripts/test-save-migration.ts` | PASS — v7 ownership-before-playoff-stat migration, candidate-v8 mirror reconciliation, duplicate/conflicting result rejection, legacy completion, and second-run byte identity |
| `node --import tsx scripts/test-saves.ts` | PASS — mid-playoff full save → reload → resume byte identity plus derived champion metadata |
| `node --import tsx scripts/test-season-monotonic.ts` | PASS |
| `node --import tsx scripts/test-determinism.ts` | PASS — four seeds identical |
| `node --import tsx scripts/test-spacing-ab.ts` | PASS — +6.5pp rim, +2.9pp TS |
| `node --import tsx scripts/test-injuries.ts` | PASS — same-seed immutable onset histories identical; 9.52 derived missed games/player through the completed postseason |
| profile stdout | PASS 32/32; before = after SHA-256 `c37dfded336b446e344f592e97a8c913aea2d4894602d86b06b3d5392de5438e` |
| calibrate stdout | exit 0; before = after SHA-256 `5d097b907f7869ff9fc97c4c82778fe1b66354008bb38cc479ad262491c4b8c7` |
| `npm run build` | PASS on Next.js 16.2.9 (existing broad-data-pattern warnings only; initial sandbox-only font fetch failed, approved-network rerun passed) |

Regular-season A/B projection (`currentDate`, `gamesPlayed`, ordered `results`,
`standings`, `playerStats`, `injuries`, `recoveries`; excluding F2-only playoff state
and the intentionally changed injury-history representation): `349575c` = repair =
SHA-256 `715ba6504be40472df855565061703710a4186a656a81354fdb02c06397d5800`.

### S3.a historical lineup-model validation (accepted 2026-07-15)

`scripts/validate-lineups.ts` now provides the deterministic season-as-of projection
seam and writes the generated oracle
[`docs/S3_LINEUP_VALIDATION.md`](/Users/atticusboyle/Desktop/Claude%20Code/OffTheCourt/docs/S3_LINEUP_VALIDATION.md).
The seam re-keys the existing derivation recency/full-window policy to each target
season, uses empty absent contracts only for historical projections, and rescues
pre-2023-24 shot mix from that season's `shot_zones`. The production 2025-26 default
options and direct shot-events path remain unchanged; `calibrate-spacing` uses the
shared finisher-share helper and remained byte-identical.

Coverage gates were green for all 18 completed seasons: 35,381 usable lineups,
2,893,040 usable possessions, and 114,488 canonical four-of-five pairs. The lowest
usable-row coverage was 97.20% (2020-21); usable-possession coverage was 100.00% in
every season. The primary all-row results were spacing on the long-run cohort:
Pearson 0.0575, Spearman 0.0599, direction 51.82%, out-of-fold CV RMSE 19.6624,
frozen LOSO tolerance 0.0596; versatility on the defense/tracking cohort: Pearson
0.0312, Spearman 0.0365, direction 51.32%, out-of-fold CV RMSE 19.8467, tolerance
0.0438; combined on the defense/tracking cohort: Pearson 0.0372, Spearman 0.0409,
direction 51.46%, out-of-fold CV RMSE 28.7122, tolerance 0.0339. These low
correlations are the measured baseline oracle, not a retune trigger. The accepted
correlations and tolerances are persisted independently in
`docs/S3_LINEUP_VALIDATION_BASELINE.json` and enforced by the harness; a fixed
0.0001 numerical floor rejects non-positive signal. Clamp saturation reached 8.96%
for spacing finisher evaluations and 15.33% for versatility lineup evaluations in
the most saturated season; the generated table records every season.

| Command / artifact | Result |
|---|---|
| `npm run typecheck` | PASS |
| `npm run validate-nba-data` | PASS — 211 passed, 0 failed, 80 skipped |
| `node --import tsx scripts/build-league.ts --check` | PASS — active pair and manifest byte-identical |
| `node --import tsx scripts/test-build-league.ts` | PASS |
| `node --import tsx scripts/validate-lineups.ts --check` | PASS — generated report byte-identical |
| `node --import tsx scripts/test-s3a-lineups.ts` | PASS — canonicalization, leakage, weighting, usable rows, shot rescue, deterministic output |
| `node --import tsx scripts/calibrate-spacing.ts` | PASS — pre/post SHA-256 `c120962893da36f2bc665a7f46073e956434923384cfdcc3d5edf143ffb1f5bb` |
| profile stdout | PASS 32/32; unchanged SHA-256 `c37dfded336b446e344f592e97a8c913aea2d4894602d86b06b3d5392de5438e` |
| calibrate stdout | exit 0; unchanged SHA-256 `5d097b907f7869ff9fc97c4c82778fe1b66354008bb38cc479ad262491c4b8c7` |
| active `teams.json` / `players.json` | unchanged SHA-256 `9fded301cb4930eec5f155329619ca7278edffb0c1e9e6e7ffe472aa0b20bee9` / `47364273b7622aaed1a11d2b966f2adac7d3c1f23b254bdc0345aef61ae19b24` |
| determinism, spacing A/B, defense A/B | PASS; no production-path changes |

The subsequent S3.b1 unit is recorded below; S3.a itself did not begin that work
or change any engine constant.

### S3.b1 defender assignment fidelity (accepted 2026-07-18)

Implementation commit `d574f93` (finalized prompt archive `eaf120c`) replaces
`selectDefender`'s conditional mismatch/position/fallback branches with one
auditable weight vector and exactly one unconditional `SeededRNG.weightedChoice`
draw. `explainDefenderSelection` is the pure production/diagnostic seam. It uses
the shooter's primary coarse bucket, a max-blended discounted defender secondary
position, one shared three-rating defensive average, signed relative weakness on
isolation/post-up, and a 10%-of-lineup-max raw-weight reachability floor. No shot
resolution, contest, foul, steal, spacing/versatility arithmetic, rating, save,
or normalized pipeline path changed.

`scripts/derive-s3b1-matchups.ts` discovered the declared completed matchup
window exactly (2017-18 through 2024-25): seasonal rostered-defender coverage was
99.81-100%, the defender-position join was 4,423/4,424 rows (99.98%) and 100.00%
possession-weighted, and the fitted sample contained 9,398,798.40 known partial
possessions with 0.00% `UNK`. The committed 5x3 table is supply-adjusted lift,
not supply-skewed column share; the generated report and constant block are
byte-checked together. Balanced-40 sampled leaders were PG vs guards (33.10%),
PF vs forwards (24.22%), and C vs centers (44.95%). The pre-edit neutral selector
put the exact same position on the shooter about 75.8-76.1% of the time; the new
coarse evidence distributes guards across PG/SG, wings across SF/PF/C, and center
coverage primarily across C/PF as the lift table specifies.

The defense A/B's retired hunt-probability assertion was the only existing-harness
mechanism edit. Its replacement threshold was frozen before gameplay tuning at a
2.0 percentage-point studs-plus-sieve minus switchable soft-target gap; the final
gap is 2.8 points (23.0% vs 20.1%). The focused harness proves one draw on every
play type/configuration, direct weight validity, exact lift-normalized balanced
probabilities, secondary max-blend, unused shooter secondary position, signed
hunting on isolation/post-up, above-40 relative weak-link hunting (+4.02 points),
mathematical reachability, and repeat-identical stdout (SHA-256
`7a31a8827044ef5d84a269002b70f1fcb52937e963c0c9eb8e1f81dab89caa55`).

The activated-pool profile remains **PASS 32/32**. Displayed pre/post enforced
metrics are below; `pp` denotes percentage points. The small shifts are the
expected result of changed defender assignment plus the locked one-draw RNG
contract; no unrelated calibration knob was edited.

| Enforced metric | S3.a pre | S3.b1 post | Delta |
|---|---:|---:|---:|
| Pace | 101.4 | 101.3 | -0.1 |
| Points | 114.0 | 114.1 | +0.1 |
| PPP | 1.124 | 1.126 | +0.002 |
| FGA | 88.5 | 88.3 | -0.2 |
| FG% | 47.3% | 47.4% | +0.1 pp |
| 3PA | 35.9 | 35.7 | -0.2 |
| 3P% | 36.2% | 36.3% | +0.1 pp |
| FTA | 22.2 | 22.3 | +0.1 |
| FT% | 77.7% | 77.5% | -0.2 pp |
| OREB | 11.3 | 11.4 | +0.1 |
| DREB | 32.9 | 32.7 | -0.2 |
| REB | 44.3 | 44.2 | -0.1 |
| AST | 26.7 | 26.8 | +0.1 |
| STL | 8.1 | 8.1 | 0.0 |
| BLK | 4.8 | 4.9 | +0.1 |
| TOV | 14.4 | 14.5 | +0.1 |
| Average margin | 13.1 | 12.7 | -0.4 |
| Rim FG% | 66.4% | 66.5% | +0.1 pp |
| Short-mid FG% | 44.2% | 44.2% | 0.0 pp |
| Long-mid FG% | 42.0% | 42.1% | +0.1 pp |
| Corner-three FG% | 39.1% | 38.9% | -0.2 pp |
| Above-break-three FG% | 35.6% | 35.8% | +0.2 pp |
| Deep-three FG% | 33.6% | 33.9% | +0.3 pp |
| Rim share | 29.5% | 29.5% | 0.0 pp |
| Short-mid share | 22.4% | 22.5% | +0.1 pp |
| Long-mid share | 7.5% | 7.6% | +0.1 pp |
| Corner-three share | 10.6% | 10.7% | +0.1 pp |
| Above-break-three share | 22.8% | 22.7% | -0.1 pp |
| Deep-three share | 7.2% | 7.0% | -0.2 pp |
| Rim bucket share | 29.5% | 29.5% | 0.0 pp |
| Mid bucket share | 29.9% | 30.1% | +0.2 pp |
| Three bucket share | 40.6% | 40.4% | -0.2 pp |

| Command / artifact | Result |
|---|---|
| `npm run typecheck` | PASS |
| `npm run validate-nba-data` | PASS - 211 passed, 0 failed, 80 skipped |
| `node --import tsx scripts/build-league.ts --check` | PASS - active pair and manifest byte-identical |
| `node --import tsx scripts/derive-s3b1-matchups.ts --check` | PASS - report and generated constant block byte-identical |
| `node --import tsx scripts/test-s3b1-defender-assignment.ts` | PASS - focused output repeat-identical |
| `node --import tsx scripts/validate-lineups.ts --check` | PASS - S3.a report byte-identical; no lineup-score regression |
| profile stdout | PASS 32/32; pre SHA-256 `c37dfded336b446e344f592e97a8c913aea2d4894602d86b06b3d5392de5438e`; post `fcbadc1a0cf4fa0ea2842630bd864cb9e97f9263a78f806d046827df287c23eb` |
| calibrate stdout | Exit 0; pre SHA-256 `5d097b907f7869ff9fc97c4c82778fe1b66354008bb38cc479ad262491c4b8c7`; post `b2f73adc825bba5fb5b8eac0dba528b1285653d41a502871280ef6affb3aa35a` |
| calibrate deterministic 400-game row | PTS/tm 114.0→115.0; SD 12.3→13.2; margin 12.3→13.0; home 58.5%→60.3%; home advantage 2.8→3.5. This is the non-gating historical drift report; its smaller sample also reflects the intentional fixed-draw RNG-stream change. |
| `node --import tsx scripts/test-determinism.ts` | PASS - all four seeds byte-identical on repeat |
| `node --import tsx scripts/test-spacing-ab.ts` | PASS - +8.7 pp rim attempts, +3.2 pp TS |
| `node --import tsx scripts/test-defense-ab.ts` | PASS - z gap 3.69, suppression gap 2.8 pp, preserved rim/order checks |
| active `teams.json` / `players.json` | unchanged SHA-256 `9fded301cb4930eec5f155329619ca7278edffb0c1e9e6e7ffe472aa0b20bee9` / `47364273b7622aaed1a11d2b966f2adac7d3c1f23b254bdc0345aef61ae19b24` |

#### S3.b1 verified review follow-up (`f313250`)

The post-acceptance review fixes all five findings without changing any valid-game
output. Empty direct selector input now throws a `RangeError` before consuming RNG.
The reported injury route was already guarded before selector entry, but tracing it
found the underlying zero-lineup clock-stall: `forceExits` now retains the final
available player only when no replacement exists, because the engine has no forfeit
model. The real-engine depletion regression forces all five starters out with no
bench and completes repeat-identically (103-125, 243 events, hash prefix
`9018c7277521`).

`RuntimeMatchupBucket` is now the sole coarse runtime type, eliminating both the
normalized `MatchupPositionBucket` name collision and the generated duplicate alias.
The production selector allocates only one numeric weights array; full 11-field factor
objects are created only by `explainDefenderSelection`, while both paths share the same
private formula. `validate-lineups.ts` now consumes the shared production position map.

| Review verification | Result |
|---|---|
| profile stdout before/after review | byte-identical SHA-256 `fcbadc1a0cf4fa0ea2842630bd864cb9e97f9263a78f806d046827df287c23eb`; PASS 32/32; every displayed delta 0 |
| calibrate stdout before/after review | byte-identical SHA-256 `b2f73adc825bba5fb5b8eac0dba528b1285653d41a502871280ef6affb3aa35a`; every displayed delta 0 |
| typecheck, matchup derivation `--check`, lineup validation `--check`, build-league `--check` | PASS |
| focused S3.b1, forced-exit depletion, determinism, spacing A/B, defense A/B, injury smoke | PASS; injury smoke remains deterministic at 9.43 missed games/player |

No implementation divergence from the finalized S3.b1 prompt was required. Partial
**S3.b2 — zone-specific defender influence** was subsequently accepted as recorded below.

#### S3.b2 read-only derivation decision (2026-07-21; pre-implementation record)

A read-only diagnostic reconstructed only the defense-relevant season-as-of S2b predictors and the locked attempt-weighted, player-clustered joint fits over completed `2013-14` through `2024-25` data. Two runs produced byte-identical stdout SHA-256 `c147250bf80c745f700947f92f1585643d8d2cae6ea0fb00269cdd7b47cc448d`.

The decision authorizes a partial S3.b2 without weakening its statistics. The predeclared full window remains primary for derived rim, short-midrange, and shared-3PT weights. Short midrange is approximately `0.590` interior weight in the full fit; its early `0.738` and late `0.461` movement must remain disclosed sensitivity. Long two's player-clustered 95% slope-sum interval includes zero in the full (**−0.0028 to 0.0512 pp/rating**), early (**−0.0093 to 0.0561**), and late (**−0.0147 to 0.0641**) windows. It was not identified.

Accordingly, the authorized runtime change had to preserve `long_midrange`'s accepted perimeter-only behavior (`interiorWeight = 0`) through a separately named **legacy fallback**. The generator had to continue reporting the long-two measurement, but neither constants nor prose could call the fallback a derived weight. No confidence level, filter, target, tolerance, or runtime source changed in this docs-only decision; implementation acceptance is recorded next.

#### Partial S3.b2 implementation acceptance (2026-07-21)

The generated full-window constants are `0.933818` rim interior weight, `0.589576` short-midrange interior weight, and `0.000000` shared-3PT interior weight. Short midrange's predeclared early/late sensitivities remain disclosed as `0.738172` / `0.460504`. Long two remains the separately named `S3B2_LONG_MIDRANGE_LEGACY_INTERIOR_WEIGHT = 0`; it is a perimeter-only legacy fallback, not a derived weight. Its unchanged player-clustered 95% slope-sum intervals still cross zero in the full, early, and late windows, so long two was not identified.

The runtime changes only the existing defender term: it blends raw perimeter/interior ratings by zone, applies fatigue once to that blended rating, then applies the existing 40-centered `ratingToModifier` conversion once. A raw 40/40 defender therefore has zero defender modifier at zero fatigue. There is no second defense modifier, new RNG draw, changed draw order, selector change, target/tolerance change, or compensating adjustment elsewhere in the engine.

The activated-pool profile remains **PASS (32 of 32)**. Captured silent stdout changed from preflight SHA-256 `fcbadc1a0cf4fa0ea2842630bd864cb9e97f9263a78f806d046827df287c23eb` to accepted SHA-256 `4d57f971ce39a8c6ef944828c710f31608223bfcb1f6319c6d0daee974a6c368`. Displayed enforced movements were: pace `101.3→101.2`; points `114.1→113.9`; PPP `1.126→1.126`; FGA `88.3→88.4`; FG% `47.4→47.4`; 3PA `35.7→35.7`; 3P% `36.3→36.3`; FTA `22.3→22.2`; FT% `77.5→77.5`; OREB `11.4→11.4`; DREB `32.7→32.8`; REB `44.2→44.2`; AST `26.8→26.7`; STL `8.1→8.1`; BLK `4.9→4.9`; TOV `14.5→14.5`; average margin `12.7→12.6`. Zone FG% moved rim `66.5→66.3`, short midrange `44.2→44.4`, long midrange `42.1→41.8`, corner three `38.9→38.7`, above-break three `35.8→36.0`, and deep three `33.9→33.8`. Zone shares moved rim `29.5→29.5`, short midrange `22.5→22.5`, long midrange `7.6→7.7`, corner three `10.7→10.6`, above-break three `22.7→22.8`, and deep three `7.0→7.0`; the aggregate rim/mid/three buckets remained `29.5/30.1/40.4`.

Relevant informational movements were: play types isolation `8.0→8.0`, pick-and-roll `25.3→25.3`, post-up `4.6→4.5`, spot-up `25.8→25.8`, transition `20.3→20.3`, cut `8.4→8.3`, off-screen `3.7→3.6`, handoff `4.0→4.0`; strict assisted share rim `64.6→64.3`, short `63.4→63.5`, long `64.7→64.1`, corner `58.5→58.8`, above-break `63.3→63.4`, deep `69.4→69.8`, overall `63.9→63.8`; scorekeeper proxy rim `71.1→70.9`, short `70.5→70.5`, long `78.0→77.7`, corner `93.4→93.2`, above-break `84.2→84.6`, deep `88.9→89.4`; and-one `13.8→13.7`; ORB rate `25.9→25.8`; usage/FGA Spearman `0.199→0.196`; sim/real PPG Pearson `0.550→0.541`; top-scorer share `17.1→17.0`; qualified FT% remained `78.4` versus real `79.8` while `n` moved `177→178` and the sim minimum moved `0.0→50.0`. The corner-three proxy remains highest.

Calibrate remains an informational drift comparison and exited zero. Its silent stdout SHA-256 changed from `b2f73adc825bba5fb5b8eac0dba528b1285653d41a502871280ef6affb3aa35a` to `e19d83d8c1dc9c708f66b195fb76a453872ff99953a1aca56c139f047ced8087`; the 400-game engine row moved PTS/team `115.0→114.9`, SD `13.2→12.9`, average margin `13.0→13.0`, home win rate `60.3→60.3`, and home advantage `3.5→4.0`. This direction is consistent with redistributing which defender rating controls each zone rather than changing any scoring base.

| S3.b2 acceptance check | Result |
|---|---|
| `npm run typecheck`; normalized-data validation | PASS; data validation `211 passed, 0 failed, 80 skipped` |
| `build-league --check`; S3.b1 and S3.b2 derivations `--check`; lineup validation `--check` | PASS; generated artifacts are byte-identical and active league files/manifest are unchanged |
| focused S3.b2 harness | PASS — bounds/source references, exhaustive legacy-equivalence degeneracies, 40/40 centering, full-window constants, fatigue-once ordering, preflight RNG traces, additive monotonicity, and both clamp edges |
| focused S3.b1 harness; determinism | PASS; all four game seeds retain byte-identical box score and event stream within each repeat |
| spacing A/B; defense A/B | PASS — rim-attempt `+8.7` points, TS `+3.2` points; versatility z-gap `3.69`, hunt suppression gap `0.028` |
| profile; calibrate | PASS 32/32, exit 0; deterministic drift comparison exit 0; hashes and complete displayed deltas above |

No prompt gate remained. Partial S3.b2 is accepted; **S3.c1** is the next sequential simulation unit.

### S3.c1 shooting-foul feasibility gate — deferred disposition (2026-08-04)

The read-only gate ran and returned evidence, not an implementation. No engine file,
constant, target, tolerance, or tier changed; profile and calibrate stdout reproduced the
accepted S3.b2 hashes byte-exactly. Generated record:
`docs/S3C1_SHOOTING_FOUL_FEASIBILITY.md` (deterministic, `--check` byte-identical across
two independent runs including the engine measurement).

**Identification succeeded, at grouped granularity only.** Over the declared
`2023-24`–`2025-26` window the strict classifier cleared every predeclared gate:
trip-mapping coverage `99.95%` pooled and `99.938%` in the worst season against the
`98.5%` gate, all twelve aggregate checks PASS (FGM ≤`0.048%`, FTA ≤`0.043%`, made-shot
join `100.000%` in all three seasons), and only 36 unmapped trips pooled — an
identification envelope of `0.0556..0.0557`. Grouped 2PT/3PT conditional rates are
identified via trip size. Six-zone rates are not: **0 of 73,842** shooting-foul rows
carry usable location in any season, and the raw harvest cache carries none either, so
the loss is upstream of `normalize.py` and no re-harvest recovers it.

Strict pooled and-one is `0.0556` (17,218 / 309,532 made FG) against the loose proxy's
`0.0558`. The largest single-season loose−strict gap is `0.0003`, inside the predeclared
`0.001` threshold, so the loose proxy is **not** demoted and
`INFO_PBP.andOneRate = 0.0561` stands unchanged. Predeclared informational band:
`0.0556 ± 0.0050` (floor governs; largest single-season deviation `0.0020`).

**Feasibility failed on a structural conflict, not on identification.** The engine's
and-one rate is `0.1368` against the strict reference. Reaching the band means cutting
and-ones `5.73 → 2.33` per team-game; replacing the lost FTA requires more fouled misses,
and a fouled miss is not a field-goal attempt, so FTA and FGA move against each other by
construction. The frontier sweep found **no admissible point**: the FTA-in-band region
(`P(foul|miss)` scale `1.35`–`1.65`) and the FGA-in-band region (`1.00`–`1.05`) are
disjoint. Across every point holding FTA in band the best achievable FGA is `87.19`
against a floor of `88.08` — a shortfall of `0.89`. The equal-direct-FTA scenario also
puts FG% `0.4829`, DREB `31.66`, REB `42.65` and pace `99.63` outside their bands.

The binding constraint is headroom, not mechanism: FGA sits at `88.37` with only `0.29`
above its floor before the trade-off starts. **Disposition: defer.** Reopening requires a
separate written decision that supplies shot-volume headroom; the and-one gap alone is
not authorization.

| S3.c1 gate check | Result |
|---|---|
| `npm run typecheck` | PASS |
| `npm run validate-nba-data` | PASS — 211 passed, 0 failed, 80 skipped |
| `node --import tsx scripts/derive-league-targets.ts --check` | PASS — byte-identical |
| `node --import tsx scripts/derive-s3c1-shooting-fouls.ts` then `--check` | PASS — report byte-identical on re-run |
| FT-channel partition cross-check | exact — 0 residual on events, FTA, and box FTA; 0 ambiguous events |
| profile stdout | unchanged SHA-256 `4d57f971ce39a8c6ef944828c710f31608223bfcb1f6319c6d0daee974a6c368`; PASS 32/32 |
| calibrate stdout | unchanged SHA-256 `e19d83d8c1dc9c708f66b195fb76a453872ff99953a1aca56c139f047ced8087`; exit 0 |

## Earlier S2d verification evidence

The S2d correction landed as `071fd5a` and was merged to main at `349575c`. It adds
one runtime production-pool gate shared by new-game
creation and activation-context checks: the exact active JSON pair is read once,
structurally validated (including complete `rotation.minuteTargets`), required to use
NBA-derived IDs, hash-matched to the builder-owned manifest, and matched to the sole
selector/table identities. The builder no longer executes the retired heuristic
ratings/tendency derivation before overwriting its values. The historical
`test-s2c1-r.ts` filename now tests the active production terminal-event contract.

### Correction verification (before/after)

All commands below ran on the same ignored active data pair; no data artifact was
regenerated. Profile and calibrate output were byte-identical before and after the
correction (zero numerical deltas).

| Command | Result |
|---|---|
| `npm run typecheck` | PASS (clean) |
| `node --import tsx scripts/build-league.ts --check` | PASS — promotion invariants, manifest/production identities, and both active JSON files byte-identical |
| `npm run profile` | PASS (32/32 enforced); before = after stdout SHA-256 `c37dfded336b446e344f592e97a8c913aea2d4894602d86b06b3d5392de5438e` |
| `npm run calibrate` | PASS (exit 0); before = after stdout SHA-256 `5d097b907f7869ff9fc97c4c82778fe1b66354008bb38cc479ad262491c4b8c7`; engine row unchanged at 114.0 PTS/tm, SD 12.3, margin 12.3, home 58.5% |
| `node --import tsx scripts/test-determinism.ts` | PASS — seeds 42, 7, 123, and 2026 each produced identical box-score and play-by-play hashes on repeat |
| `node --import tsx scripts/test-spacing-ab.ts` | PASS — rim-attempt delta +6.5 points; true-shooting delta +2.9 points |
| `node --import tsx scripts/test-s2c1-r.ts` | PASS — production manifest/identity and synthetic/mismatched-pool rejection checks; active terminal total absolute errors: seed 2026 4.55pp, seed 7 4.43pp, seed 42 4.28pp (each within 6.00pp) |

Active-pair proof for every correction run: `teams.json`
`9fded301cb4930eec5f155329619ca7278edffb0c1e9e6e7ffe472aa0b20bee9`,
`players.json` `47364273b7622aaed1a11d2b966f2adac7d3c1f23b254bdc0345aef61ae19b24`;
selector `nba-derived-tendency-selector-v1`; table `PLAY_TYPE_SHOT_ZONES`;
manifest `verified`. These measurements/provenance remain the accepted S2d baseline.

### Activation acceptance evidence (pre-correction)

All commands run on the prior S2d activation working tree on the working machine
(node v24.17.0 via nvm — not on PATH by default;
`export PATH="$HOME/.nvm/versions/node/v24.17.0/bin:$PATH"` first; the sandboxed
`tsx` CLI cannot open its IPC pipe here, so npm-wired commands were run through the
documented equivalent `node --import tsx <script>`, whose stdout is the same script
stdout `npm run <cmd> --silent` captures).

| Command | Result | What it proves |
|---|---|---|
| `npm run typecheck` | clean | compiles |
| `npm run profile --silent` | **PASS (32 of 32 enforced), exit 0**; stdout SHA-256 `c37dfded336b446e344f592e97a8c913aea2d4894602d86b06b3d5392de5438e`; prints the `S2D ACTIVATION CONTEXT — VERIFIED` banner (pool SHAs + selector/table ids + manifest check) before the tables | the S2d acceptance: the engine profile passes on the **activated NBA-derived pool** under the sole production selector and shot-zone table, with the run's pool context proven, not assumed |
| `npm run calibrate --silent` | exit 0; stdout SHA-256 `5d097b907f7869ff9fc97c4c82778fe1b66354008bb38cc479ad262491c4b8c7`; engine row 114.0 PTS/tm, SD 12.3, margin 12.3, home 58.5% vs the 2010-2015 era's 99.3 / 11.9 / 11.0 / 59.2 | drift comparison re-based on the activated pool: the engine sits ~15 pts above the 2015-ending benchmark **by design** (tuned to 2023-26 scoring); spread/margin/home land in era range. Calibrate now runs the same activation-context gate as profile |
| `node --import tsx scripts/test-determinism.ts` | PASS — 4 seeds, box-score and play-by-play hashes identical | same seed → identical game on the activated pool |
| `node --import tsx scripts/test-spacing-ab.ts` | PASS | spacing effect present and correctly signed on the re-derived baselines |
| `node --import tsx scripts/test-defense-ab.ts` | PASS — z ordering 1.77 > 0.78 > −1.92, zGap 3.69, huntGap 0.300 (fixtures rescaled to the activated pool's rating scale) | versatility keys on the weak link, not the mean, on the re-derived baselines |
| `node --import tsx scripts/test-s2c1-r.ts` (S2d activation harness) | **PASS** — activation-context banner; seeds 2026/7/42 terminal total abs error **4.55 / 4.43 / 4.28 pp**, all inside the predeclared 6.00 pp band (seed 7 included — no band widening was needed); FT inverse round-trip + endpoint clamps asserted; profile rejects `--league-dir`/`--shot-zones`; `build-league --check` byte-identical; schema-v7 save load does not rewrite player snapshots | the activated selector's terminal play-type distribution holds the predeclared band on every predeclared seed, and the production interface is sole and unconfigurable |
| `node --import tsx scripts/test-build-league.ts` | PASS — hermetic `--out-dir` scratch build; 30 teams / 582 players / 450 rostered; byte-idempotent rebuild incl. the promotion manifest; live `data/` pair proven untouched by hash | builder determinism and the S2b statistical contract hold without side effects on the live pool |
| `npm run build-league -- --check` | active pair + promotion manifest byte-identical to a fresh in-memory build | the on-disk active pool is exactly the deterministic builder's output |
| Interrupted-promotion recovery simulation | crash-between-renames heals on `--check`; journal-only (completed promotion) cleans up quietly; journal with no staged copy and an incomplete pair stops with exit 2 and a manual-restore message | the two-file promotion is journaled and self-healing on every builder entry point |

Earlier per-phase harness evidence (seed-boundary, save-migration, phase-5b) stands as
recorded in the 2026-07-11 run at `21fe8e6`; S2d does not touch those surfaces
(`validate-nba-data` last green in the recorded 2026-07-12 preflight — S2d reads,
never writes, `data/nba/normalized/`).

### Current byte-identity baselines (activated pool)

Capture with `npm run <cmd> --silent > out` — **the npm run banner poisons hashes
without `--silent`** (or the sandbox-equivalent `node --import tsx <script> > out`).
Non-engine phases must reproduce these exactly; engine phases record their new
post-acceptance values here in the same change.

These are the **partial S3.b2 acceptance** values (2026-07-21) — the current head of the
engine track. The superseded S2d and S3.b1 hashes remain recorded in their own historical
sections above and are not restated here.

- `npm run profile --silent` stdout SHA-256:
  `4d57f971ce39a8c6ef944828c710f31608223bfcb1f6319c6d0daee974a6c368` (exit 0; PASS 32/32; begins with the activation-context banner)
- `npm run calibrate --silent` stdout SHA-256:
  `e19d83d8c1dc9c708f66b195fb76a453872ff99953a1aca56c139f047ced8087` (exit 0; begins with the activation-context banner)
- Active pool: `data/teams.json` SHA-256
  `9fded301cb4930eec5f155329619ca7278edffb0c1e9e6e7ffe472aa0b20bee9`,
  `data/players.json` SHA-256
  `47364273b7622aaed1a11d2b966f2adac7d3c1f23b254bdc0345aef61ae19b24` —
  recorded in the machine-local promotion manifest `data/.league-manifest.json`
  (written atomically by `npm run build-league`; verified by every profile/calibrate run).

**Limitations of this evidence:** `profile`, `calibrate`, and the harnesses consume the
**gitignored** `data/` artifacts on the working machine (activated pool promoted from
`data/nba/normalized/` via `npm run build-league`, history CSVs 2026-06-24,
`data/nba/normalized/` from the OP-1 harvest). All byte-identity claims are relative to
that data state; a bare clone cannot reproduce them without regenerating/harvesting the
same artifacts. The active pool is integrity-anchored by the promotion manifest
(pair hashes + production selector/table identities); deep builder byte-identity remains
`npm run build-league -- --check`. The retired S2 generators' reports
(`docs/S2A_LEAGUE_COVERAGE.md`, `S2B_RATINGS_CONTRACT.md`, `S2C1_TENDENCIES_CONTRACT.md`,
`S2C1_R_SELECTION_DIAGNOSIS.md`, `S2C2_ASSIST_AND_DIET_REPORT.md`) are frozen historical
evidence — their generators were deleted or stopped writing them at S2d activation.

## Where each track stands

Statuses per `docs/ROADMAP.md` §3.2 (the authoritative sequence), verified against
source and the runs above.

| Track | Verified state | Next unit |
|---|---|---|
| **S — Simulation & data** | S1 accepted. S2a–S2c2 done, and **S2d landed (2026-07-14)**: the NBA-derived pool/selector/diets are the sole production path (legacy BDL ingest, seed-test, candidate seams, and the shaded/`_REAL` dual table all retired); baselines re-derived (`calibrate-spacing` now also derives versatility); the coupled retune re-passed the profile **32/32** on the activated pool; the promotion manifest + activation-context gate anchor every gated run; the predeclared 6.00 pp selector band held on all three seeds (4.28–4.55 pp — the earlier seed-7 failure was resolved by the selector/pass-rate retune, no band change); the spacing baseline is derived with the shared production finisher-selection weight (`primaryPlayerWeight`), and the builder harness asserts spreads against the frozen `S2B_TARGET_SDS` contract, never the mutable live pool. **S3.a was accepted 2026-07-15**, **S3.b1 was accepted 2026-07-18**, and **partial S3.b2 was accepted 2026-07-21** with generated rim/short/shared-3PT weights, the perimeter-only long-midrange legacy fallback, and activated-pool profile PASS 32/32. **S3.c1 ran as a read-only feasibility gate and resolved to a deferred disposition 2026-08-04**: grouped 2PT/3PT conditioning is identified but no realized-rate region satisfies the FTA and FGA bands simultaneously. **Checkpoint A closed Stage 3 on 2026-12-24**, and the maintainer chose the S4 touch-by-touch rebuild. | **S4.6 — team effects**, on the `touch-engine` branch, after the maintainer reviews S4.5b's sample games (`docs/TOUCH_ENGINE_PLAN.md`). |
| **F — Franchise** | F1 done; **F2 accepted and merged** (`33e4926` via `c8e4b46`; schema v8, ledger-derived deterministic playoffs/champion, migration/save/playoff harnesses green). | **F3 — multi-season seam**, paused until the S4.8 cutover; F4 → F5 follow in order. |
| **T — Transactions** | Phases 1–5b implemented; Phase 5b harness green today. `evaluateTradeForCpu` remains the documented accept-all stub. | **T-5c** is the next transaction unit but is **hard-gated on S2d + F2 + F3 + F4c + F5** — not startable yet. |
| **U — Presentation** | App shell plus the F2 bracket/champion view: menu, league, roster, season standings/leaders/playoffs, player detail, single-game sim; API routes for players/teams/season/sim/saves. No transaction UI or offseason flow. | U1 is pinned to T-7. Read-only UI items (box-score viewer, leaders) may slot anytime per ROADMAP §7. |
| **Pipeline (Stage 0/OP-1)** | Built and harvested; `npm run validate-nba-data` green in the recorded 2026-07-06 run. Manual, residential-IP, working-machine-only by design. | Only re-harvests (runbook in ROADMAP §4.0). |

## Gates and blockers

- **S4 is the only active track.** S4.5b is done on its branch, and **S4.6 is the next unit** once the
  maintainer has reviewed S4.5b and its prompt is written. Each needs the maintainer's approval of its prompt before it runs. F3 and everything after it are paused until the S4.8
  cutover (maintainer decision, 2026-12-24).
- **Stage 3 is closed.** No S3.c2/c3/d/e/f item may be built on its own; S3.g stays dormant.
- **The four approved `AGENTS.md` exceptions apply only to S4 work**, as listed in
  `docs/TOUCH_ENGINE_PLAN.md`. Work on `main` follows `AGENTS.md` as written until cutover.
- **The S3.c1 conflict is resolved on `touch-engine` by S4.4.** `main` still has the old foul rule.
- **T-5c and everything after it** (trade AI, ecosystem, RFA, draft) is blocked on the
  remaining pre-baseline chain S4 → F3 → F4c → F5 (S2d and F2 are done).
- Do **not** reintroduce a runtime selector/table/pool mode — the production interface
  is sole and unconfigurable (`AGENTS.md` "Sole production selector and table"); gated
  runs prove their context against `data/.league-manifest.json` via
  `scripts/s2d-activation-context.ts`.

## Known documentation drift (as of 2026-07-11)

1. **RESOLVED 2026-07-11 — `docs/S2C1_R_SELECTION_DIAGNOSIS.md` "Verdict" was stale.**
   It read "S2c2 remains blocked" (a string hardcoded in the generator) while ROADMAP
   recorded S2c2 as unblocked. Fixed by replacing the generator's verdict with a neutral
   measurements-and-provenance-only pointer (`scripts/diagnose-s2c1-selection.ts`) and
   regenerating the artifact; the regeneration diff touched **only** the provenance
   commit stamp and the verdict line — every measurement was byte-identical, re-proving
   the generator's determinism. The no-interpretive-text-in-generated-docs rule is now
   codified in `AGENTS.md` ("What not to do").
2. **README refreshed 2026-07-11** (this pass): added the `npm run build-league` row and
   the S2-era docs to the project tree — it previously predated S2a (last touched at R0b,
   commit `d185824`, 2026-07-06).
3. **RESOLVED 2026-07-11 — `docs/prompts/` archive discipline lapsed after F1.** No
   prompts were committed for S2a, S2b/S2b-R, S2c1, or S2c1-R (last prompt commits: R0b
   `d185824`, F1 `1e71570`). Decision implemented: the discipline **resumes at S2c2**;
   the gap is recorded as history in `docs/prompts/README.md` and ROADMAP §0 — the lost
   prompts are not reconstructable and are not to be back-filled from memory.
4. **RESOLVED 2026-07-12 — S2c2's acceptance was partially self-certified (S2c2-R).**
   The S2c2 landing (`67cb8f0`) skipped its spec's failure-path decomposition despite
   five zone-share rows exceeding 2·tol, left the predicate evaluation to the reader,
   shipped no table-invariant test, ran the report's pass-provenance section under
   shaded diets while labeling it real, and left this file's evidence table and gates
   stale. S2c2-R repaired all of it: `scripts/diagnose-s2c2-zones.ts` (stage
   decomposition via the new pure `explainShotZoneSelection`, FP-identity proven by the
   unchanged profile hash), mechanical predicates + exact permitted-diff lines in the
   regenerated report, dual-table invariants in `test-s2c1-r.ts`, `--shot-zones=real`
   guards on the profiling tools, shared-module classification in
   `diagnose-assists.ts`, and the resolution markers in ROADMAP §1.3/§1.4/§4.1/§4.2.
5. **Documentation-structure pass (2026-07-11):** ROADMAP's per-revision change logs
   (revisions 2–8) moved verbatim to `docs/ROADMAP_HISTORY.md` (§ numbering untouched);
   `CLAUDE.md` gained the session quickstart (reading order, nvm PATH, `tsx` fallback,
   `data/` warning) and the docs map with authority levels; `AGENTS.md`'s verification
   checklist gained expected outputs/runtimes and the SHA-256 baseline discipline; the
   §10 template and the transactions acceptance checklist now require updating this file
   in the same diff.

## Repository hygiene notes (non-blocking)

- 17 local branches are fully merged into main and can be pruned (e.g.
  `feat/lineup-spacing`, `fix/s1ra-seed-boundary`, `agent/s2b-r-ratings-repair`).
- 4 local branches are unmerged but superseded or abandoned: `feat/team-selection`
  (superseded by F1), `feat/multi-save-system` (content landed; stale tip),
  `codex/fix-pipeline-harvest-safety` (schema-v2 bump; main is at contract schema 3),
  and `feat/s2a-league-builder` whose tip `264f526` removes calls to the intentional
  no-op `addXStats` stubs — behavior-neutral and consistent with `AGENTS.md`'s
  "leave the stubs alone" rule; confirm before deleting.
- Deleting branches is a maintainer action; none of this blocks any phase.

## What was deliberately *not* created

A separate decision log and workstreams doc were considered and rejected: settled
decisions live in ROADMAP §2 (north stars), §9 (invariants), the per-revision header
changelog, and the phase outcome records; tracks/dependencies live in §3.1–§3.3. A
second copy would create the dual-source-of-truth failure mode Appendix A #11 exists to
catch. If ROADMAP ever splits, revisit.
