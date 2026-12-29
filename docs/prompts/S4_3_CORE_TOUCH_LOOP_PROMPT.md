# S4.3 — the core touch loop

You are working in the Off the Court repository, a deterministic NBA simulation engine. Today a half-court possession picks a play and a finisher, allows at most two passes, and takes a shot. This unit replaces that with a loop: the player with the ball holds, drives, passes or shoots, the clock runs, and the next decision depends on what just happened.

This is the phase where the engine starts to simulate basketball touch by touch. It is **expected to break calibration** for now. S4.4 to S4.6 add the missing mechanics and S4.7 tunes the whole engine. Your job is a sound, readable core that lands near the few numbers named in the gate, and an honest report of everything else.

## Read first

1. `AGENTS.md` in full, then `CLAUDE.md` for the environment (`node` is not on PATH by default).
2. `docs/TOUCH_ENGINE_PLAN.md`: the S4 contract, its four approved exceptions, and the notes for later phases.
3. `docs/TOUCH_TARGETS.md`: definitions, targets, and the 2015-16 possession shape at the end.
4. `docs/PROJECT_STATUS.md`: S4.2 must be done and S4.3 the next unit. If not, stop.
5. `src/engine/possession.ts`, `index.ts`, `play-types.ts`, `shot.ts`, `turnover.ts`, `defense.ts`, `spacing.ts`, `clock.ts`, `tactics.ts`, `constants.ts`, `src/lib/rng.ts`, `src/models/game.ts`.
6. `scripts/test-event-stream.ts`, `scripts/measure-touch-baseline.ts`, `scripts/profile-engine.ts`.

`data/` is gitignored and exists only on this machine. If something is missing, stop and report it. Never commit anything under it. Only two files there may be rewritten: the summary file named in Part B, and `data/history/benchmarks.json`, which `npm run calibrate` rewrites every time it runs. Back up both first, and restore `benchmarks.json` at the end so this branch leaves no trace in it.

## Branches

1. Create `touch-engine` from the current `main` and push it unchanged.
2. Work on `feat/s4-3-core-touch-loop`, cut from `touch-engine`.
3. Open one pull request into **`touch-engine`**, never `main`. Do not merge it.

Run everything from the main checkout, not a worktree: `profile` and `calibrate` print the folder path, so their hashes change elsewhere.

## Before changing the engine

Save the output of every script under Verification, plus `measure-touch-baseline.ts` on seeds 2026, 7, 42 and 123. Confirm:

- `npm run profile --silent`: `4d57f971ce39a8c6ef944828c710f31608223bfcb1f6319c6d0daee974a6c368`
- `npm run calibrate --silent`: `e19d83d8c1dc9c708f66b195fb76a453872ff99953a1aca56c139f047ced8087`

## Part A — amend the rules (first commit)

Edit `AGENTS.md` for the four approved exceptions in the plan, and nothing else: the shot clock and a safety cap instead of `MAX_EXTRA_PASSES`; one event per action; one RNG stream per possession; and an assist only when the shooter releases within 2.5 seconds of the catch. Update every line that states an old rule, including the "What not to do" list. Say that the old chain survives only for transition possessions until S4.5.

Two rules will look broken on this branch, and neither needs an exception. Golden rule 5 says the profile must pass; the plan already expects it to fail from S4.3 to S4.6, so leave the rule and report the misses. The double-team kick-out rule has nothing to act on in the half court until S4.4; leave it too.

## Part B — correct the front-court touch definition

S4.1 says a front-court touch includes a touch carried over half court. The NBA's own numbers contradict that. An independent check on the 2015-16 event data found:

| | Touches that begin in the front court | Carried-in touches counted too |
|---|---|---|
| Detected, per team-game | 262 | about 339 |
| Scaled to the official total touch count (the detector finds 14% too many) | about 230 | about 296 |
| Official NBA figure | 237 | 237 |
| Correlation with each player's official front-court share, 274 players with 1,000+ minutes | 0.98 | 0.04 |

The per-player row is the strongest evidence. High-usage guards have official front-court shares near 0.32 to 0.48, and only the first definition gives that. The NBA count leaves the bring-up touch out.

- Reproduce the totals and the per-player test in `pipeline/summarize_event_data.py`, add the results to `data/external/event_summary.json`, and show that every existing value in that file is unchanged.
- Correct the definition text in `scripts/derive-touch-targets.ts` and regenerate `docs/TOUCH_TARGETS.md`. **No target or tolerance value changes.** The target of 212.12 was always the NBA's own number; only our description of it was wrong.
- Add one INFORMATIONAL row: the share of front-court touches outside transition (about 94% in 2015-16, so about 199 per team-game now).
- If your numbers do not support this, stop and report it.

## Part C — clock, randomness and state

**Randomness.** Add a pure function to `src/lib/rng.ts` that turns the game seed and a possession number into a well-mixed 32-bit seed. Consecutive possessions must not get overlapping or correlated streams; adding the possession number to the seed is not enough. Each possession number gets its own `SeededRNG`, created once and kept through an offensive rebound or a non-penalty foul. Form draws and the opening tip use a separate setup stream.

Within a possession, each decision draws **the same number of rolls in the same order whatever happens**, including rolls the outcome does not need. Shots, free throws and rebounds end the action, so they may draw what they need.

**Clock.** Time runs forward in tenths of a second. Do the rounding inside `advanceClock` and `resetShotClock`, because the transition chain and the foul code subtract from the same clock. The game clock and shot clock advance with each action, and the event carries the clock at the moment it ends. Counting back from the shot (`appendPasses`) goes away in the half court. Every decision uses at least a few tenths, and a safety cap in `constants.ts` bounds decisions per possession. Reaching the cap is a bug, so count it and fail the test.

If the period ends with no shot, emit `end_of_period`, an outcome that exists but is never used today. It records no stat and gives neither team a momentum boost. With little time left, a player should shoot rather than let it run out. An action that would run past either clock ends at zero instead, as a shot-clock violation or `end_of_period`.

**How the new endings return.** Violations almost never happen today, so their gaps are hidden: that branch leaves `previousPossessionTurnover` and `previousPossessionLongRebound` as they were. A violation and `end_of_period` must both clear both flags, or the next team gets a fast break off a dead ball. A violation is a dead ball that switches possession. `end_of_period` also returns `switchPossession: true`, as a normal finished possession does, because `index.ts` uses the current team to choose who starts the next period. Every other ending sets the flags as today.

**State carried through the possession:**

- who has the ball, how they got it, who passed it, when they caught it, and their dribbles since
- where the ball is: `backcourt`, `perimeter` or `paint`. This is a coarse label, not a coordinate.
- each defender's man
- advantage: `none`, `half` or `beaten`
- the running clocks

`simulatePossession` is called again after an offensive rebound or a non-penalty foul. Keep the carried state on `GameState`, and clear it when `possessionNumber` changes. `selectPlayType` may run again on each call, as now.

**Starting points.** A new possession starts in the backcourt. After an offensive rebound it starts in the paint with the player who got the rebound, or a weighted teammate if it was a team rebound. After a non-penalty foul it starts on the perimeter, with a handler chosen by the bring-up weights, and the shot clock does not reset, as today. Only the first has a bring-up. If a transition possession continues after its own offensive rebound, the rest is played in the half-court loop.

## Part D — the half-court loop

Put it in new files under `src/engine/touch/`, split by job: matchups, decision, actions, loop. Keep `simulatePossession` as the entry point.

**What stays as it is.** Intentional fouls, non-shooting fouls, the transition check, rebounds, free throws, substitutions, fatigue, momentum, coasting, form and home edge. A possession that passes the transition check still uses the old chain, moved unchanged into its own file and marked for deletion in S4.5. It uses the possession's stream. This is chosen by the game situation, not by a setting, so it is not an engine mode.

**1. Matchups.** At the start of each possession, give each offensive player a defender. Go through the offense from highest usage to lowest and draw from the defenders still free, using the existing S3.b1 weights in `play-types.ts` without the isolation hunt. Do not change `selectDefender`; build this draw beside it. The matchups hold for the whole possession, including an offensive rebound or a foul. After a substitution, redraw only the men affected. If the possession began in transition and has no matchups yet, draw them at its first half-court call. If a team is short-handed, a defender may take two men.

**2. Bring-up.** Choose the ball handler with weights from `ballHandling` and `passing`. The bring-up takes about 3 to 6 seconds of shot clock, averaging 4.5, scaled by `clockUsageMultiplier`. This is measured: in 2015-16 the ball crossed half court with 19.5 seconds left on average.

**3. The set.** Keep `selectPlayType` and `selectPrimaryPlayer`: they decide what the team is running and for whom. The play type stays the label on every event, as now. If the ball handler is not the primary player, the first pass goes to the primary player unless the read says otherwise. Screens, post-ups, handoffs and cuts get their own mechanics in S4.5; for now the label shapes only the primary player's first decision and shot mix.

**4. Decisions.** The ball handler weighs four options in one unit, expected points:

- **Shoot:** what this shot is worth now. This is an average over the possible zones and contest levels, times the chance it is not blocked, plus expected free throws, plus what an offensive rebound is worth.
- **Drive:** the chance of beating the defender times what that is worth, less the chance of losing the ball.
- **Pass:** for each teammate, what their catch is worth, less the chance the pass is lost.
- **Hold:** what the possession is worth with less time left.

All four must mean the same thing: points this possession is expected to score from here. If shots are valued as make chance times points while holding counts free throws and rebounds, players will hold too long. Compute the per-player parts of these values once per possession where you can, because this runs on every decision.

The value of continuing is a small table by seconds left on the shot clock, kept in `constants.ts` as a design choice. It falls as the clock runs down and reaches zero at a violation. Part F checks it against what really happens. Tendencies tilt the choice toward what the player likes to do. `offensiveIQ` controls how reliably they take the better option. Draw one action from these weights.

**5. Usage.** Usage must shape who starts the set, who receives the ball **and** who shoots. In the shooting decision, compare a player's `usageRate` with the average of the five on the floor, not with the league. Then five high-usage players push each other's shots down, which is the one-ball rule. Do not use the square root of usage or sum ratings.

**6. Actions.**

- **Hold:** time passes and an advantage fades one level.
- **Drive:** the handler's `ballHandling` and `athleticism` against the defender's `perimeterDefense` and `athleticism`, additive around a base rate. Results: stopped, half a step, beaten, or ball lost. A drive that is not stopped puts the ball in the paint. It must start on the perimeter.
- **Pass:** completed or lost. A pass out of an advantage hands the receiver that advantage, scaled by lineup spacing as `SPACING_ADVANTAGE_COEF` does today. A pass with no advantage creates none, apart from a small chance on a quick swing.
- **Shoot:** use `resolveShot` with the player's standing defender.

**7. Shots must be possible.** Keep two separate values, as today's code does with `playType` and `finisherPlayType`:

- The **set label** goes on events.
- The **shot action** goes to the zone table, `PLAY_TYPE_EFFICIENCY_MOD` and `onShot.terminalPlayType`. Never pass the set label to `resolveShot`, or every shot in a `cut` set gets the bonus for a cut.

| How the shot comes | Shot action | Zones allowed |
|---|---|---|
| Catch on the perimeter, no drive | `spot_up` | threes, long midrange, short-midrange jumper |
| Off the dribble on the perimeter, no drive | `isolation`, or `pick_and_roll` in that set | threes except the corner, long midrange, short-midrange jumper |
| After a drive that was not stopped | `isolation`, or `pick_and_roll` in that set | rim, short midrange in the paint |
| Catch or rebound in the paint | `cut` | rim, short midrange in the paint |

Keep only the allowed zones from that action's row in `PLAY_TYPE_SHOT_ZONES`, so player tendencies and spacing still apply. Two stand-ins last until S4.5: a teammate can catch in the paint off a beaten defender, and the primary player in a `post_up` or `cut` set can receive the first pass in the paint (a `post_up` shot there uses the `post_up` row, limited to the same zones). An empty zone list makes `weightedChoice` return `undefined`, so test that every action and location pair has at least one zone.

**8. Shot quality.** Advantage reaches the shot through the existing `advantageBonus`, once. When the new state replaces `ADVANTAGE_*` in the half court, make sure no old bonus is also applied. The spacing scale applies only to an advantage carried by a pass, not to a driver's own shot. `computeSpacing` takes the four players other than the current shooter. The late-clock penalty, `SPACING_OPENNESS_COEF`, rim deterrence, `threePointBias` and coasting keep working as they do now. To value a shot without rolling for it, split the probability formula out of `resolveShot` so both use the same code, and prove the split changes nothing before building on it.

**9. Temporary turnovers.** S4.4 owns defense. Until then, give each pass and each drive or hold a small chance to lose the ball, sized so total turnovers stay near today's. Credit a stolen pass to the receiver's defender and a strip to the on-ball defender. Non-steal turnovers keep today's types. The up-front `checkTurnover` no longer runs in the half court. The violation comes from the clock running out.

**10. Assists.** Credit the last passer when the shooter releases within 2.5 seconds of the catch, however many dribbles they took. The transition chain has no catch times, so it keeps crediting the last passer.

Double-teams, named help defenders, rotations and switches belong to S4.4. Leave the old double-team code in the transition chain and do not call it in the half court.

## Part E — events and the lasting tests

- Add `'hold'` and `'drive'` to `PossessionOutcome`. Neither ends a possession or records a stat.
- Add optional fields for what the targets need: ball location, seconds held, dribbles, advantage at release, and whether a short-midrange shot was a jumper or a paint shot. Dribbles come from the action and the time held, without a new roll.
- Momentum still moves once per call, from the terminal event.
- `onShot.passCount` stays the number of completed passes in that call; the assist report reads it.
- Update `test-event-stream.ts` for the new rules:
  - Rule 5: a pass is followed by any action by the receiver.
  - Rule 6: an assist needs a catch within 2.5 seconds of release. Transition keeps its own case, because its passes can be 3 seconds old.
  - Rule 7: holds and drives must not reset the pass count.
  - Rule 10: only events that end a call count as a call, not holds or drives.
  - Rule 9, that box scores can be rebuilt from the stream, must not be weakened.
- Create `scripts/test-touch-loop.ts`, which finishes in under a minute and checks: same seed, same game; possession seeds distinct within each game; the stream for a possession does not depend on how many rolls earlier ones used; the clock never runs backward or skips; the safety cap is never reached; every shot zone is possible from the ball's location; matchups hold through a possession; short-handed lineups finish; and a player shoots more often next to four low-usage teammates than next to four high-usage ones.
- Break two of those rules on purpose, show the test catches both, and restore the code.

Check every reader of the event stream and of `onShot`, as S4.2 did. Fix any that would count a hold or drive as something else.

## Part F — measure

Extend `measure-touch-baseline.ts` to report every measure the engine can now emit against its target, plus passes per half-court possession, half-court touches and passes per team-game, how a touch ends by touch number, seconds per touch, and shot share by shot clock. Transition is counted separately. Use the definitions in `docs/TOUCH_TARGETS.md` exactly, and keep a measure as "not emitted" if the engine cannot count it honestly.

Also report whether the decision model is honest: the value it assumes for continuing, by seconds left on the shot clock, beside the points those possessions went on to score. A large gap means players are deciding on a wrong belief.

## Part G — the gate, then limited tuning

A **half-court possession** is a non-transition possession that makes at least one decision after the ball crosses half court. Penalty and intentional fouls are rolled before anyone touches the ball, about 5 per team-game, so leave them out and report them separately. Row 1 stops at the first offensive rebound; rows 3 and 4 include everything after it.

These bands are set now, before any tuning. They are planning checks for the half court, not league targets.

| Measure, per team-game unless noted | Reference | Accept |
|---|---|---|
| Passes per half-court possession, before any offensive rebound | 2.30 | 2.10 to 2.50 |
| Half-court possessions with no pass | 12% to 15% | 9% to 18% |
| Half-court passes | 171, upper bound 189 | 160 to 189 |
| Front-court touches outside transition | 199 | 187 to 211 |
| Possessions (profile "Pace") | 101.98 | 99 to 105 |

Touches follow from passes: about one per completed pass, plus one for each restart after an offensive rebound or a foul (roughly 20). Do not tune them separately; if passes fit and touches do not, look for a counting error.

Tune only constants added in this unit, on seed 2026, and record each round: what changed, why, and what moved. Then run seeds 7, 42 and 123 once, without further changes. If the gate still fails after about ten rounds, stop and report which numbers conflict.

Never edit an existing constant, target or tolerance to pass. Tag each new constant in `constants.ts` as **measured** (with its source) or **design choice** (with a sane range). Good starting points from 2015-16: the first touch lasts about 3.7 seconds after crossing half court, later ones about 2.1, and the half-court window about 10.6 seconds on average.

**Expected misses, to report and not fix here:** steals, blocks, fouls and the and-one rate (S4.4); rim share, play-type details, putbacks and offensive rebounds (S4.5); usage, spacing and weak-link effects (S4.6). Report points, shooting and margin too. If points per game leave 105 to 125, or average margin passes 18, the core is probably wrong, so stop and explain rather than tune around it.

## Part H — sample games for review

This phase ends with the maintainer reading games. Create `scripts/print-game.ts`, which prints one game as readable play-by-play, grouped by possession, with a default view of key plays and an option for every touch.

Print the full first quarter of three games chosen now: LAL at BOS seed 101, OKC at DEN seed 102, CHA at DET seed 103. Do not swap them for better-looking ones. Read them yourself first and list anything that does not look like basketball. Save them outside the repository and hand them over with the report.

## Verification

Run independent checks at the same time when they do not share output files. Do not overload the machine.

**Must pass:**

```sh
npm run typecheck
node --import tsx scripts/test-determinism.ts
node --import tsx scripts/test-event-stream.ts
node --import tsx scripts/test-touch-loop.ts
node --import tsx scripts/test-defense-ab.ts
node --import tsx scripts/test-foul-out.ts
node --import tsx scripts/test-forced-exit-depletion.ts
node --import tsx scripts/test-season.ts
node --import tsx scripts/test-season-monotonic.ts
node --import tsx scripts/test-injuries.ts
node --import tsx scripts/test-saves.ts
node --import tsx scripts/test-save-migration.ts
node --import tsx scripts/test-s3b1-defender-assignment.ts
node --import tsx scripts/test-s3b2-defender-influence.ts
node --import tsx scripts/derive-touch-targets.ts --check
node --import tsx scripts/derive-league-targets.ts --check
node --import tsx scripts/validate-lineups.ts --check
npm run build-league -- --check
git diff --check
```

`npm run lint` must add no new findings.

**Run and report, may fail on this branch:** `npm run profile --silent`, `npm run calibrate --silent`, `test-spacing-ab.ts`, `test-coasting.ts` (only its 400-game behavior checks may fail; its formula checks must pass), `test-s2c1-r.ts`, `test-playoffs.ts`, `derive-s3c1-shooting-fouls.ts --check`. Give before and after for each, and say which phase owns each miss. `test-playoffs` and `test-s2c1-r` already fail on `main` for unrelated reasons, recorded in the status file; separate those failures from new ones. Do not regenerate a report that no longer matches the engine, except `docs/TOUCH_TARGETS.md`.

**Speed.** Report median milliseconds per game. It is about 1.3 ms today and the budget is 10 ms.

## Documentation

- `docs/PROJECT_STATUS.md`: results, new hashes marked as branch-only, the profile misses with their owners, and S4.4 as the next unit after the maintainer's review.
- `docs/TOUCH_ENGINE_PLAN.md`: the corrected touch definition, what S4.3 simplified, and what each later phase must replace.
- `README.md`: only the new scripts. The engine description changes at S4.8.
- `docs/prompts/README.md`: index this prompt.

## Pull request

Commit in this order so it can be reviewed: rules, definition fix, probability split, randomness and clock, loop, tests, measurement and tuning, docs. The body leads with the gate table, then three sample possessions with step numbers and clocks, the profile before and after, and every expected and unexpected miss.

## Out of scope

Help rotations, switches, double-teams, new block or foul logic (S4.4); screens, post-ups, handoffs, real cuts, transition, putbacks (S4.5); spacing and usage tuning (S4.6); full calibration (S4.7); a play-by-play viewer; new ratings; new saved fields.

## Stop and surface

Stop and report, without working around it, if:

- a fifth `AGENTS.md` exception seems necessary
- a mechanic needs a new rating or a new saved player field
- the gate conflicts with itself, or scoring or margin leaves the limits above
- the touch definition in Part B does not hold up
- the sample games do not read like basketball

## Report back

Lead with whether the gate passed on all four seeds. Then the three sample quarters with your own honest list of what looks wrong, the design choices you made and why, the profile misses and who owns them, the tuning log, speed, and every check with its result.
