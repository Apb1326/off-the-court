# S4.4 — defense

You are working in the Off the Court repository, a deterministic NBA simulation engine. Since S4.3 the offense plays the half court touch by touch, but the defense is a placeholder: turnovers are a flat chance, nobody helps on a drive, blocks and fouls ignore how the shot came about, and many fouls happen before anyone has the ball.

This unit makes defenders do things. Every steal, block, foul and contest must come from a named defender in a position to make that play. Calibration stays broken on this branch until S4.7. Your job is sound mechanics that land near the gate in Part J, and an honest report of the rest.

## Read first

1. `AGENTS.md` in full, then `CLAUDE.md` for the environment (`node` is not on PATH by default).
2. `docs/TOUCH_ENGINE_PLAN.md`: the design, the four approved exceptions, and the table of S4.3 stand-ins.
3. `docs/TOUCH_TARGETS.md`: definitions, targets and tiers.
4. `docs/PROJECT_STATUS.md`: S4.3 must be merged into `touch-engine` and S4.4 the next unit. If not, stop.
5. All of `src/engine/touch/`, then `possession.ts`, `shot.ts`, `shot-outcome.ts`, `defense.ts`, `transition-chain.ts`, `turnover.ts`, `play-types.ts` (`matchupWeights`), `spacing.ts`, `game-state.ts`, `index.ts` (`recordEventStats` and the foul-out code), `constants.ts` and `src/models/game.ts`.
6. `scripts/test-touch-loop.ts`, `test-event-stream.ts`, `measure-touch-baseline.ts` with `touch-tally.ts`, `print-game.ts`, and every script that calls `resolveShot`.

`data/` is gitignored and exists only on this machine. If something is missing, stop and report it. Never commit or regenerate anything under it. `npm run calibrate` rewrites `data/history/benchmarks.json`: back it up first and restore it at the end.

## Branches

Work on `feat/s4-4-defense`, cut from the current `touch-engine`. Open one pull request into **`touch-engine`**, never `main`, and do not merge it. Run everything from the main checkout, because `profile` and `calibrate` print the folder path and their hashes change elsewhere.

## Before changing the engine

Save the output of every script under Verification, plus `measure-touch-baseline.ts` on seeds 2026, 7, 42 and 123. Confirm:

- `npm run profile --silent`: `0b365087544942a034600820665aba3b3df3fbab23c5c5fbfdfa186df2441dd5` (fails 24 of 32, as expected)
- `npm run calibrate --silent`: `a5f95b0c1944c37053aca1f57ad588eeff886c9fc5f1001f2189111f8ff85bce`

## What the numbers say

All per team-game. NBA figures are 2023-24 to 2025-26 play-by-play. Engine figures are from 300 games, except those already in the status file.

| | NBA | Engine now |
|---|---:|---:|
| Shooting fouls: on a make / on a missed two / on a missed three | 2.35 / 7.33 / 0.32 | 5.07 / 3.22 on all misses |
| Non-shooting fouls: personal, then loose-ball | 5.81 + 1.24 | 13.9 together |
| Of those, sent to the line in the penalty | 1.6 | 4.7 |
| Offensive fouls, charges included | 1.48 | 0.79, never charged to the player |
| Turnovers: passes stolen / dribbles stolen | 4.98 / 3.05 | 2.70 / 4.37 |
| Turnovers: bad pass out of bounds / other ball out of bounds / travel / shot clock | 1.66 / 1.15 / 0.64 / 0.69 | 3.40 (all unstolen bad passes) / 1.48 / 0.88 / 0.72 |
| Blocks at 0-3 ft / 4-9 ft / longer twos / threes | 2.10 / 2.11 / 0.42 / 0.32 | rim 2.78, short midrange 0.95, long midrange 0.03, threes 0.23 |

Three things follow.

- **The old foul conflict should disappear.** S3.c1 found that a realistic and-one rate could not coexist with enough free throws and enough shots. It never let the penalty fouls change independently. The engine sends teams to the line in the penalty about three times too often, and that hides the shortage of fouled misses. Move both together: about 3 fewer penalty trips and 4 to 5 more fouled misses. Both kinds of trip end a possession without a shot attempt, so attempts should fall by only about 1 to 2. That is a prediction. Test it.
- **Transition still holds part of the problem.** The old chain is about 20 possessions but 4.2 turnovers, 2.3 steals and 0.95 blocks per team-game. It stays until S4.5, so judge half-court and whole-game numbers separately. Do not distort the half court to cover for the chain.
- **All 30 teams have identical defensive settings** (`man`, intensity 0.5, help 0.5, double-team threshold 70). Scheme differences can only be checked in a test that sets them.

## Part A — put the reference counts on record (first commit)

Add the NBA figures above to `scripts/derive-touch-targets.ts` as INFORMATIONAL rows, by season and pooled, and regenerate `docs/TOUCH_TARGETS.md`. State each definition, including how a penalty trip is recognised (a free throw at the same period and clock as the foul). No existing value, tier or tolerance may change. If your counts differ from the table by more than 0.1, stop and report before building on them.

## Part B — who guards whom

**Size.** `keepCentersOffGuards` only knows the listed position, so tall players listed at PF or SF can still start on a point guard: Chet Holmgren (85 inches), Isaiah Hartenstein (84), Jaxson Hayes (84), Victor Wembanyama (88). `Player.height` is in inches.

- Treat a player as a big if they are a center, or if they are at or above a height set in `constants.ts` (start at 84; at 83 it would also catch wings such as Kevin Durant). Keep bigs off guards the way centers are kept off now, without breaking the guarantee for centers.
- Add a mild size-gap term to the standing-matchup weights in `touch/matchups.ts`. Do not touch `matchupWeights` or the generated S3.b1 table; `test-s3b1-defender-assignment.ts` must pass unchanged.
- A lineup with no better option keeps the mismatch. Do not loop looking for one.

**During a possession.** Standing matchups stay on `GameState.matchups`. Add a separate possession-level assignment that starts as a copy, changes when defenders help or switch, survives an offensive rebound or a foul, and resets on the next possession. `Court` finds a player's defender there. Its cached shot values must never outlive a change of defender.

Switches in this unit come only from help (Part C). Screens and the switches they cause are S4.5; hunting a weak defender is S4.6. Build the switch as one function that S4.5 can call.

## Part C — help, rotation and double-teams

**Help on a drive.** When a drive gets half a step or beats the defender, a teammate may step in. The chance is higher when beaten, and scales with `helpDefenseAggression` relative to 0.5.

- Choose the helper from the other defenders by role: interior defense, defensive IQ and size raise the weight, and guarding a dangerous shooter lowers it (use `openManWeight` for the threat). Never sum ratings across the lineup.
- The help **chance** must not depend on lineup spacing. `SPACING_ADVANTAGE_COEF` already prices that, and AGENTS requires it to stay. Only the choice of helper looks at who is being left.
- The helper's man is now open, by name. A pass to that player carries the advantage. A pass to anyone else carries less.
- If help comes, the helper contests the shot. If not, the beaten defender contests from behind.
- `rimProtection` stays as it is. It shapes where players choose to shoot; help shapes what happens when they get there. Check that the two together do not push rim attempts far below today's.

**Recovery.** While the ball stays put or goes elsewhere, the defense recovers: either each defender returns to their man, or the two swap for the rest of the possession. Use one roll, and make a swap more likely under `switch_all`. An open player does not stay open for the whole possession.

**Double-teams.** `shouldDoubleTeam` rolls only when the scorer passes the threshold, which breaks the fixed-roll rule. Add a pure function for the chance and leave the old one for the transition chain.

- Decide it once per possession, on the primary player's first half-court catch or decision.
- Scale the chance by the player's usage against the five on the floor. By rating alone the threshold also catches low-usage specialists such as Luke Kennard and Isaiah Joe, whom nobody doubles.
- A doubled player passes at about `DOUBLE_TEAM_PASS_PROB`, routed by `openManWeight` toward the teammate left open, and is more likely to lose the ball. This satisfies the AGENTS rule on real kick-outs.

**Fixed rolls.** Extend `drawRolls` so every decision draws all its rolls up front, whether or not help, a foul or a double-team happens. Shots, free throws and rebounds may still draw what they need.

## Part D — turnovers and steals

Remove `TOUCH_LOSS_*` and `TOUCH_HANDLING_ERRORS` in the change that replaces them. Each way of losing the ball gets its own chance, moved by the players involved:

| Play | Who can take it | Otherwise |
|---|---|---|
| Pass | the receiver's defender, or a second defender in the lane, weighted by steal rating and defensive IQ | thrown out of bounds |
| Drive | the on-ball defender, or the helper who stepped in | out of bounds, travel, or offensive foul |
| Hold | the on-ball defender | out of bounds or travel |
| Doubled | either of the two defenders | as above |

- **On-ball credit is a direct request from the maintainer.** A dribble is stripped by the player guarding it, not by the team's best ball hawk. A better thief gets more steals because each chance goes in more often, not because steals are handed over afterwards.
- The passer's skill, the length of the pass and pressure set the risk: into the paint is riskier than around the perimeter.
- An offensive foul is a turnover and a personal foul on the player. Set `foulPlayerId`, and make sure `recordEventStats` counts it once in both the box score and the foul-out count. It never adds to team fouls and gives no free throws. A drawn charge needs a named defender in the text; no new stat.
- Only a steal leaves a live ball, as now.

**Transition chain.** Keep its rates, passes and structure. Change only who gets the steal: use the defender already chosen for the handler, or for the receiver on a pass, instead of the best thief on the floor. The chance to steal must use that same defender. The chain picks the receiver after the pass-risk roll, so move that pick earlier. This is a credit fix, not an extension of the chain.

## Part E — how open the shot is

Today a contest level is rolled from the defender's ratings in three steps, whatever led to the shot. In the half court, make it follow from the play.

**Fix the mapping to NBA distance bands first, in `constants.ts`, before any tuning:** heavily contested is 0-2 ft, contested 2-4 ft, lightly contested 4-6 ft, open 6+ ft. NBA shares of all shots are 11.6%, 35.6%, 28.3% and 24.6%.

- Write a pure function that returns the odds of the four levels from: a two or a three, catch or dribble, advantage, whether the defender is the helper, the beaten man or in front, the shot clock, the defender's IQ and athleticism (smoothly, not in steps), and team pressure. `SPACING_OPENNESS_COEF` keeps acting through pressure.
- Threes and twos need separate starting points: 49.3% of threes are open, but only 7.2% of twos.
- **Do not count advantage twice.** Openness replaces `TOUCH_ADVANTAGE_SHOT_BONUS`, so remove that in the same change. `SPACING_ADVANTAGE_COEF` now scales how much a passed advantage opens the shot.
- **Do not move league shooting by accident.** `BASE_FG_PCT_BY_ZONE` was tuned with the old contest mix. A new mix makes threes easier and twos harder even if nothing else changes. Subtract the average contest effect for each family, measured once and recorded in `constants.ts`. The curve is not a straight line, so confirm it with a run.
- **Late clock.** Under 4 seconds the engine shoots 47.9% effective against 43.1% in the NBA, and from 4 to 7 seconds 55.6% against 51.0%. A set defense should leave fewer open shots as the clock runs down. Keep the existing rush penalty.
- `resolveShot` and `expectedShotPoints` must use the same odds, so a player's belief matches what happens.
- Put the level on the shot event as a new optional field, along with the helper's id when there was one.

Do not tune the shooting percentage inside a band directly. The NBA gap between bands also reflects who takes those shots.

## Part F — blocks

- The contesting defender from Part C gets the block chance, so most blocks at the rim come from the helper.
- The present formula is close to a straight line in the `block` rating. Average ratings are 53 for centers and 34 for point guards, a ratio of 1.5, but centers really block 3.2 times as many shots. The response has to be steeper. Keep the ratings as they are.
- Size and the zone matter: rim and short midrange get nearly equal totals in the NBA, and jump shots few.
- The chance stays bounded and additive. A block still forces a miss, so watch field-goal percentage.
- Apply the new block formula to the half court only. The chain keeps the old one until S4.5.

## Part G — fouls

**Shooting fouls.** Keep the present order of rolls (block, make, foul), which two harnesses rely on, but give the foul separate chances: far lower on a make than on a miss. These replace `SHOOTING_FOUL_RATE_BY_ZONE`; delete it once unused. `expectedShotPoints` needs the same split. Do this in the shared shot code so the transition chain gets it too; otherwise its and-ones keep the total wrong. The NBA data separates only twos from threes for fouled misses, so do not claim measured values by zone. The foul goes to the contesting defender. Contact is likelier on a drive, under heavy contest and at the rim, and less likely on open jumpers. `drawFoulRate` still counts.

**Non-shooting fouls.** Stop rolling them before the possession in the half court. A foul now happens during a hold, drive or pass, on the player involved, by the defender involved. That fixes the first player in the lineup shooting every penalty free throw.

- In the penalty, the fouled player shoots two and the possession ends as now. Otherwise the offense keeps the ball on the perimeter and the shot clock goes to at least 14.
- A foul never runs past either clock, and a foul is not also a turnover.
- Loose-ball fouls belong to rebounds (S4.5). Until then include their volume here and say so in the comment, so the total is about 7 per team-game with transition.
- Transition keeps an up-front roll, made only once the transition check has passed. Give it its own rate from the NBA total (about 0.06 per call), with the handler as the fouled player and a fouler chosen by matchup. Delete `NON_SHOOTING_FOUL_RATE` when nothing uses it.
- Intentional fouls do not change.
- Keep the prefixes `Penalty foul on` and `Intentional foul on` if anything still parses them.

**Close S3.c1.** This unit resolves what `scripts/derive-s3c1-shooting-fouls.ts` was investigating, and its report describes a mechanism that no longer exists. Move the engine-independent reference numbers you need into Part A, delete the script, keep `docs/S3C1_SHOOTING_FOUL_FEASIBILITY.md` unchanged as a frozen record, and move it to the historical list in `CLAUDE.md`. Record the outcome in `docs/ROADMAP.md`.

## Part H — decisions must know about it

`weighOptions` must price what can now happen: a helper at the rim, an open teammate, a double-team, the new chances of losing the ball, and free throws. Compute with odds, never with a roll already drawn, so nobody knows the future. If the assumed value of continuing drifts from what possessions really score, correct `TOUCH_CONTINUE_VALUE` once and record before and after.

**Speed.** The engine takes about 8.6 ms per game. The budget is 50, raised from 10 by the maintainer on 2026-12-29 because full seasons are only simulated for testing. Do not cut defense to save time, but keep shot values cached and report the speed, so a slowdown caused by a mistake is noticed.

## Part I — events and tests

Add to `scripts/test-touch-loop.ts`, keeping its run under about a minute:

1. Every steal, block and shooting foul in the half court belongs to a defender who was on the ball, guarding the receiver, in the lane, helping or doubling at that moment.
2. With one elite thief and four poor ones, the thief's share of strips follows how often they guard the ball. Moving the thief off the ball lowers it.
3. A rim protector on the weak side blocks more drives than the same player guarding the ball at the perimeter.
4. When help comes, the open player is the helper's man, and a pass there gives a better shot than a pass elsewhere.
5. Assignments change only through the switch function, and reset on the next possession. This replaces the S4.3 rule that they never change during a possession; standing matchups must still hold from one possession to the next.
6. No big guards a guard at the start of a possession when a smaller player could have traded.
7. Every penalty free throw is shot by the player who was fouled, and across a season's games no lineup slot takes nearly all of them.
8. An offensive foul counts once on the player and never on the team.
9. A shooting foul is less likely on a make than on a miss, for twos and for threes.
10. The number of rolls per decision is constant across help, fouls and double-teams.
11. More aggressive help lowers rim accuracy and raises open threes. More intensity raises steals and fouls.
12. The four openness odds are never negative and sum to one, at rating extremes and for every kind of shot.

Update `test-event-stream.ts` for the new fields and for fouls on turnovers. The rule that box scores can be rebuilt from the stream must not be weakened. Break rules 1, 5, 7 and 8 on purpose, one at a time, show that a test fails each time, and restore the code.

Extend `measure-touch-baseline.ts` to report openness bands, steals and blocks by position, turnovers by type, fouls by type, free throws by source, who blocks at the rim, how often help comes, and half court against transition for each. Openness covers half-court shots only, so print the coverage. Use the definitions in `docs/TOUCH_TARGETS.md` exactly.

## Part J — the gate, then limited tuning

These bands are set now, before tuning. They are planning checks, wider than the final targets, which still apply at S4.7.

| Measure, per team-game unless noted | NBA | Now | Accept |
|---|---:|---:|---|
| Turnovers | 14.1 | 14.5 | 13.1 to 15.1 |
| Steals | 8.0 | 7.2 | 7.4 to 8.6 |
| Half-court steals that come off a pass | 62% | 55% | 55% to 69% |
| Steals per 36, top 15 | 2.28 | 3.24 | 1.95 to 2.75 |
| Team steal leader's share | 17.0% | 24.7% | 20% or less |
| Blocks | 5.0 | 4.2 | 4.5 to 5.5 |
| Blocks per 36, top 15 | 2.55 | 0.98 | 2.1 to 3.0 |
| Same-player block correlation | 0.90 | 0.41 | 0.70 or more |
| And-one rate per made shot | 5.6% | 12.1% | 4.6% to 6.6% |
| Free-throw attempts | 22.3 | 21.6 | 20.3 to 24.3 |
| Open share of threes / of twos, half court | 49.3% / 7.2% | none | 44% to 55% / 4% to 11% |
| Effective shooting under 4 seconds | 43.1% | 47.9% | 41% to 46% |
| The five S4.3 half-court rows | | pass | unchanged bands, listed below |

The S4.3 rows: passes per half-court possession 2.10 to 2.50; possessions with no pass 9% to 18%; half-court passes 160 to 189; front-court touches outside transition 187 to 211; possessions 99 to 105.

Tune on seed 2026. You may change constants added here and S4.3 constants tagged **[design]**. Apart from the constants this prompt says to remove or replace, never change a **[measured]** constant, any other existing constant, a target or a tolerance. Record each round: what changed, why, and what moved. After at most about ten rounds, run seeds 7, 42 and 123 once without further changes. If the gate still fails, stop and report which numbers conflict. Tag every new constant [measured] with its source, or [design] with a sane range.

**Stop and explain, rather than tune around it,** if points per game leave 105 to 125, average margin passes 18, or shot attempts fall by more than 2.5 per team-game.

**Expected misses, to report and not fix here:** pull-ups, drives, putbacks, rebounds and transition detail (S4.5); usage spread, spacing and mismatch hunting (S4.6); the share of shots taken late, still 31% against 18%, which should fall here but is finished in S4.7.

## Part K — sample games

Print the full first quarter, with every touch, of LAL at BOS seed 101, OKC at DEN seed 102, CHA at DET seed 103 and SAS at POR seed 104. The first three repeat S4.3 so they can be compared; the fourth has some of the league's best shot blockers (Victor Wembanyama against Robert Williams III and Donovan Clingan). Do not swap them. `print-game.ts` must name the helper, the open player, the double-team and the fouled player in plain words.

Read them yourself first and list what does not look like basketball. Save them outside the repository and hand them over with the report.

## Verification

Run independent checks at the same time when they do not share output files, without overloading the machine. Do not edit engine files while a check is running.

**Must pass:**

```sh
npm run typecheck
node --import tsx scripts/test-determinism.ts
node --import tsx scripts/test-event-stream.ts
node --import tsx scripts/test-touch-loop.ts
node --import tsx scripts/test-defense-ab.ts
node --import tsx scripts/test-spacing-ab.ts
node --import tsx scripts/test-coasting.ts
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

`npm run lint` must add no new findings. If a harness fails only because it calls a function whose signature changed, update the call and say so; never loosen what it checks.

**Run and report, may fail on this branch:** `npm run profile --silent`, `npm run calibrate --silent`, `test-s2c1-r.ts`, `test-playoffs.ts`. The last two already fail on `main` for unrelated reasons recorded in the status file. Give before and after, and say which phase owns each miss.

## Documentation

- `docs/PROJECT_STATUS.md`: results, new hashes marked branch-only, profile misses with owners, S4.5 as the next unit after the maintainer's review.
- `docs/TOUCH_ENGINE_PLAN.md`: remove the stand-ins this unit replaced and add any new ones with their owner.
- `docs/ROADMAP.md`: the S3.c1 outcome.
- `CLAUDE.md`: the documentation list only. `AGENTS.md` changes only if a line names something you deleted.
- `docs/prompts/README.md` already lists this prompt.

## Pull request

Commit in this order: reference counts, matchups, help and double-teams, turnovers, openness, blocks, fouls, decisions, tests, tuning, docs. The body leads with the gate table, then three sample possessions with step numbers and clocks, the profile before and after, and every miss.

## Out of scope

Screens and the switches they cause, post-ups, handoffs, cuts, rebounding, loose-ball fouls at the rebound, transition touches (S4.5); usage and spacing tuning, mismatch hunting, late-game tactics (S4.6); full calibration (S4.7). No new ratings, no new saved player fields, no court coordinates, no different defensive settings per team.

## Stop and surface

Stop and report, without working around it, if:

- a fifth `AGENTS.md` exception seems necessary
- a mechanic needs a new rating or a new saved player field
- the free-throw, and-one and attempt numbers still conflict after Part G
- speed cannot be brought under 50 ms per game
- the sample games do not read like basketball

## Report back

Lead with whether the gate passed on all four seeds. Then the four sample quarters with your own list of what looks wrong, whether the foul prediction held, the design choices you made and why, the misses and who owns them, the tuning log, speed, and every check with its result.
