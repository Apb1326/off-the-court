# S4 — touch-by-touch possession engine

> **Approved by the maintainer 2026-12-24.** This is the phase contract for S4. `AGENTS.md` still ranks above it, except for the approved exceptions below. `docs/ROADMAP.md` §4.4 owns where S4 sits in the global order. Phase status lives in `docs/PROJECT_STATUS.md`.

## Goal

Simulate every touch, the way OOTP simulates every pitch. Each pass, drive, strip and shot happens because of the players involved, and the box score is counted from those events.

The engine this replaces (`src/engine/possession.ts`) allows at most `MAX_EXTRA_PASSES = 2` passes, makes nearly all its turnovers in one check before the chain starts, and emits one event per possession. Real teams make about 285 passes a game.

**Success means:**

1. A possession reads touch by touch and looks like basketball.
2. All 32 ENFORCED profile targets pass, with no target or tolerance changed.
3. The touch-level targets fixed in S4.1 pass.
4. Steals, rebounds, blocks, usage and assists land on the right players.
5. The spacing and weak-link defense tests still pass.
6. The same seed reproduces the identical game.

**Out of scope for all of S4:** court coordinates, live play-calling by the user, new player ratings, new persisted player fields, and any contract or trade work.

## Approved exceptions to `AGENTS.md`

These four, and only these four, are approved. The text of `AGENTS.md` is amended in S4.3's first commit on the `touch-engine` branch and reaches `main` at the S4.8 cutover. Until then, work on `main` follows `AGENTS.md` as written.

| Current rule | Under S4 |
|---|---|
| The chain never exceeds `MAX_EXTRA_PASSES` | The shot clock ends the possession, with a safety cap on actions in `constants.ts` |
| One event ends each possession (engine behavior, not a written rule) | Each action emits its own event, tagged with a possession number and a step number |
| One RNG stream per game | One `SeededRNG` stream per possession, derived from the game seed and the possession number |
| Any pass into a make is an assist | The last passer is credited only when the shooter scores right after the catch or within a quick move |

Still in force: true ratings only, `SeededRNG` only, stats derived from the event stream, no post-hoc assist roll, additive and clamped shot math, constants in `constants.ts`, pure RNG-free `spacing.ts`, no summing of ratings to value a lineup, and no configurable engine mode at runtime.

## Design

### State carried through a possession

- **Ball:** who has it, how they got it, and who passed it.
- **Matchups:** each defender has a man for the whole possession. Screens, switches and help change that.
- **Advantage:** none, half a step, or beaten. It fades if the offense waits.
- **Help:** which defender left their man, and therefore which teammate is open.
- **Clock:** every action uses time.

### Actions

The unit of simulation is one decision by the player with the ball. A long touch can hold several.

| Action | Existing inputs | Possible results |
|---|---|---|
| Hold or dribble | `ballHandling` | time runs, strip, defense resets |
| Drive | `ballHandling`, `athleticism`, `isolationFreq` | beats the man, draws help, strip, charge, foul |
| Use a screen | `pickAndRollBallHandlerFreq`, `pickAndRollScreenerFreq` | advantage, switch, open roll or pop |
| Post up | `interiorScoring`, `strength`, `postUpFreq` | advantage, double-team, strip, foul |
| Pass or hand off | `passing`, `offensiveIQ`, `handoffFreq` | catch, deflection, steal, out of bounds |
| Shoot | existing `resolveShot` math | make, miss, block, foul |

### Decisions

The player compares the shot available now with what the possession is likely to produce if it continues. That value falls with the shot clock. Tendencies shape preference; `offensiveIQ` sharpens the read. Usage is enforced here: high-usage players start more actions, and they cost each other touches when they share the floor.

### Defense

The on-ball defender contests, contains and can strip. A pass can be stolen by the receiver's defender or by a helper near the lane. Help stops the drive and leaves someone open. Offenses seek the weakest defender through screens and switches. Steals, blocks, fouls and contests are credited to the defender who made the play.

### Spacing

Spacing acts through how far help travels and how open the catch is. Each old spacing or advantage bonus is removed in the same change that replaces it, so nothing is counted twice.

### Randomness

Each touch draws a fixed set of rolls in a fixed order. A change inside one possession must not alter the rolls of any other possession.

## Calibration

League averages per team per game, 2023-24 to 2025-26, from normalized tracking and play-by-play. These are planning figures. **S4.1 derives the authoritative values, engine-side definitions, tolerances and tiers, before any tuning.**

| Measure | Real |
|---|---:|
| Touches | 407 |
| Passes made | 285 |
| Seconds per touch | 3.05 |
| Dribbles per touch | 2.35 |
| Drives | 47.7 |
| Shots on drives | 21.8 |
| Passes out of drives | 18.1 |
| Turnovers on drives | 3.1 |
| Catch-and-shoot attempts | 27.6 |
| Pull-up attempts | 22.3 |
| Potential assists | 46.6 |
| Bad-pass steals | 5.0 |
| Lost-ball steals | 3.1 |

Tracking counts every touch, including rebounds and bringing the ball up, so engine counts need a matching definition first.

**What the data cannot show:** the order of passes, who rotated, and how open each shot was. How long an advantage lasts, when help comes, and how a player weighs shooting against passing are design choices. Mark each as such in `constants.ts`; never present one as measured.

## Phases

One prompt and one pull request each. A phase starts only after the previous gate passes and the maintainer approves its prompt. S4.0–S4.2 merge to `main`. S4.3–S4.7 merge to the `touch-engine` branch. S4.8 merges that branch to `main`.

| Phase | Delivers | Gate |
|---|---|---|
| **S4.0** Roadmap reset | Checkpoint A recorded, Stage 3 menu parked, this plan adopted | Docs only; profile and calibrate byte-identical |
| **S4.1** Targets | Derivation script and report for touch-level and player-level targets | `--check` byte-identical; profile and calibrate byte-identical |
| **S4.2** Event stream | Game loop consumes many events per possession; today's passes appear in play-by-play | Scores and box scores identical to today; no added fatigue; confirm saves hold no play-by-play |
| **S4.3** Core touch loop | Hold, drive, pass, shoot, standing matchups, running clock, per-possession streams, half court only | Deterministic; touches, passes and pace near target; maintainer review of sample games |
| **S4.4** Defense | Strips, stolen passes, help, rotations, double-teams, blocks, fouls | Turnovers, steals and blocks land on the right players; and-one rate falls toward its reference |
| **S4.5** Full playbook | Screens, post-ups, handoffs, cuts, transition, rebounds, putbacks | Play-type mix and offensive/defensive rebound split near target |
| **S4.6** Team effects | Usage, spacing, weak-link hunting, fatigue, late-game tactics | Spacing and defense A/B pass; `validate-lineups --check` does not regress |
| **S4.7** Calibration | Tuning across the whole engine | 32/32 on seed 2026 and three other predeclared seeds; new ENFORCED targets pass |
| **S4.8** Cutover | New engine on `main`, old one deleted, docs updated, play-by-play viewer | Every script green on `main`; maintainer reads five games and signs off |

**Every phase also** passes typecheck, determinism and its own focused harness; runs profile and calibrate and reports every change; and updates `docs/PROJECT_STATUS.md` with results and hashes. From S4.2 on, the pull request includes three sample possessions.

The profile is expected to fail on the branch from S4.3 to S4.6. Misses are reported, never hidden or tuned around, and it must pass by the end of S4.7.

## Risks

| Risk | Response |
|---|---|
| Right totals for the wrong reasons | Few knobs, player-level targets, a held-out season |
| Small edges compound into blowouts | Watch average margin from S4.3; no score-based fixes |
| Fouls and shot attempts pull against each other (the S3.c1 conflict) | Decide contact during the action, then tune fouls, attempts and pace together |
| Spacing counted twice | Remove each old bonus in the change that replaces it |
| Fatigue inflates, because the loop adds a flat amount per event today | Accumulate per possession, not per event, from S4.2 |
| Season sims slow down | Budget of 10 ms per game (about 1.5 ms on 2026-12-24), checked every phase |
| The branch drifts from `main` | No other engine work until cutover |

## Stop and surface

Stop and bring it to the maintainer if a target can only be hit by changing the target, margin stays out of band without a score-based fix, a mechanic needs a new persisted player field, a fifth `AGENTS.md` exception seems necessary, or possessions still do not read like basketball at the end of S4.3.
