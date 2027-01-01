# S4.6 — team effects: who gets the ball, who gets hunted, and the end of games

You are working in the Off the Court repository, a deterministic NBA simulation engine. Since S4.5 every play is real: screens, handoffs, post-ups, cuts, fast breaks, rebounds. What is still wrong is how five players share one ball, and how teams behave when the score and the clock matter.

This unit fixes that. Calibration stays broken on this branch until S4.7. Your job is sound mechanics that land near the gate in Part F, and an honest report of the rest.

## Read first

1. `AGENTS.md` in full, then `CLAUDE.md` for the environment (`node` is not on PATH by default).
2. `docs/TOUCH_ENGINE_PLAN.md`: the design, the four approved exceptions, and the table of stand-ins. Rows owned by S4.6 are work for this unit, except the one on screen coverage by team (see Out of scope).
3. `docs/TOUCH_TARGETS.md` and `docs/PROJECT_STATUS.md`. S4.5b must be merged into `touch-engine` and S4.6 the next unit. If not, stop.
4. All of `src/engine/touch/`, then `possession.ts`, `tactics.ts`, `fatigue.ts`, `substitution.ts`, `index.ts`, `play-types.ts`, `defense.ts`, `rebound.ts`, `live-ball.ts`, `foul-outcome.ts`, `spacing.ts` and `constants.ts`.
5. `scripts/measure-touch-baseline.ts` with its two tallies, `test-touch-loop.ts`, `live-ball-checks.ts`, `test-event-stream.ts`, `test-defense-ab.ts` and `test-spacing-ab.ts`.

`data/` is gitignored and exists only on this machine. If something is missing, stop and report it. Never commit or regenerate anything under it. `npm run calibrate` rewrites `data/history/benchmarks.json`: back it up first and restore it after every run.

## Branches

Work on `feat/s4-6-team-effects`, cut from `origin/touch-engine` after fetching. This prompt must already be merged there. Open one pull request into **`touch-engine`**, never `main`, and do not merge it. Run everything from the main checkout, because `profile` and `calibrate` print the folder path and their hashes change elsewhere.

## Before changing the engine

Save the output of every script under Verification, the four sample quarters, and `measure-touch-baseline.ts` on seeds 2026, 7, 42 and 123. Confirm that the `profile` and `calibrate` hashes match the S4.5b results in `docs/PROJECT_STATUS.md`. If they do not, stop.

## What the numbers say

NBA figures are 2025-26 for players, and the 2023-24 to 2025-26 range or average for teams and clocks. Engine figures are from 2,610 games after S4.5b (every pair of teams, three times on each home court) unless noted.

| | NBA | Engine now |
|---|---:|---:|
| **Who uses the ball** (256 players; plays are attempts + 0.44 × free throws + turnovers, per 36) | | |
| Spread of plays used, standard deviation | 4.84 | 7.27 |
| Plays used, top 15 / bottom 15 | 27.9 / 9.2 | 35.5 / 7.0 |
| Correlation of `usageRate` with plays used | 0.97 | 0.70 |
| Plays used: point guards / centers | 18.0 / 15.4 | 21.5 / 13.1 |
| Assists per 36, top 15 | 9.0 | 6.8 |
| Correlation of engine and real assists per 36 | | 0.58 |
| **Good teams and bad teams** | | |
| Top five against bottom five: wins / average margin | 86–96% / 15.6–16.1 | 91% / 16.3 |
| Spread of team strength, noise removed | 5.2–5.9 | 5.5 |
| Correlation of team strength with 2025-26 | | 0.70 (offense 0.58, defense 0.26) |
| **Clock and score** | | |
| Quarters 1–3 that end with a shot in the last 3 s | 79% | 67% |
| Points in the fourth, both teams, against the average of the first three | −2.3 | +1.5 |
| Effective shooting in the fourth against the first three | −1.1 points | +0.3 |
| Share of shots that are threes, last 3 minutes, trailing by 1–9, against the team's usual | 1.16 times | 1.05 times |
| The same, leading by 1–9 | 0.91 times | 0.96 times |
| Shots within 7 s of an opponent's basket | 1.14 | about 0.4 |

Four things follow.

- **The team gap is already fixed.** S4.4 had the top five winning 77%. Screens, rolls and breaks made it 91%. This unit must keep it, not chase it. Some of it may rest on stars using far too many plays, so it can shrink when usage is corrected. If it leaves the band, find the cause in the players. Never use a score-based or team-strength term.
- **Usage is wrong for a reason other than the one in the plan.** The plan blames the raw usage ratio. Softening it is not the answer: with its square root, the spread fell to 6.2 but the correlation with real usage fell from 0.70 to 0.54, and the top five won only 78%. The players with too many plays are the **good shooters** (correlation of the error with `outsideShooting` is 0.57, with `offensiveIQ` 0.40). Everyone compares their own shot with the same league-average value of playing on, so a great shooter sees a good shot nearly every time and a poor one almost never does. Stephen Curry uses 46 plays per 36 against 28, Jamal Murray 38 against 23, and Julius Randle 13 against 23.
- **The best passers get too few assists.** `assistRate` is in every player's tendencies and nothing in the engine reads it.
- **Weak defenders are already attacked more.** In a test lineup of four studs and one sieve, the sieve faced 40% of attacks instead of 20%, and that lineup gave up 0.970 points a possession against 0.926 for five equal defenders with the same average. That comes from shot values alone. Nobody goes looking for the sieve.

**What the data cannot tell you.** There is no free source on how often teams hunt a switch, how many players crash the glass, or how a defense hides a weak defender. Mark such constants **[design]**. Never call them measured.

## Part A — put the reference on record (first commit)

- Add the clock-and-score rows and the plays-used rows to `scripts/derive-touch-targets.ts` as INFORMATIONAL, by season and pooled, with every definition, and regenerate `docs/TOUCH_TARGETS.md`. No existing value, tier or tolerance may change. If your counts differ from the table by more than one point or 3%, stop and report.
- Add `scripts/measure-team-gaps.ts`: every pair of teams, three times on each home court, fixed seeds, run in several processes. It prints the team rows above for the engine and for the three real seasons. Later phases will reuse it.

## Part B — one ball (do this first; everything else depends on it)

`usageRate` should set **how often** a player ends a play. The value of a shot should decide **which** of their chances they take.

- Compare a shot with what is normal **for that player**, not with one league number. For example, subtract the player's own expected value over their usual looks before it moves the weight. A good look for a poor shooter should then tempt them as much as a good look tempts a star. The possession still has to prefer good shots: a poor shooter's open three must not become as good an idea as Curry's.
- Then find every other place that hands someone extra plays and check it against `usageRate`: who brings the ball up, who screens are called for, drive and screen tendencies, the set's target, putbacks, breaks. Report how many plays each one adds for guards and for bigs. Point guards use 20% too many and centers 15% too few.
- Usage stays relative to the five on the floor. Five stars must still push each other down, and a role player beside four low-usage teammates must still take more. Keep the existing test.
- Keep both effects on efficiency honest. A star who takes more must take worse ones at the margin. Do not add an efficiency penalty for usage; the harder shots should cause it.
- **Passing.** Use `assistRate` and `passing` for who looks to create for others: how often a player passes out of an advantage, and how well they find the best-placed teammate. Assists are still only the last pass within 2.5 seconds. No assist roll, and no bonus to the shot for who passed it.
- Spacing and defensive versatility must not be counted twice after these changes. Say where each now acts.

**Stop here and measure** before Part C. Run the gate and `measure-team-gaps.ts`. If usage is fixed but the team gap has left its band, report both and explain the cause before going on.

## Part C — hunting a weak defender, and hiding one

- **Offense.** When a screen is called, choosing the screener now looks only at who usually screens. Let a smart handler also choose by **whose defender** it would bring: a weak one who might have to switch onto the ball, or a big who cannot guard in space. After a switch, a post-up or a drive at the mismatch should follow more often because it is worth more, which the values already say.
- **Defense.** A weak defender starts on the least dangerous attacker who fits their size. `assignMatchups` and the S3.b1 table stay the source of standing matchups; add to them, do not replace the table. A switch that puts a weak defender on a star is a reason to fight through the screen instead, at the cost of the pull-up.
- Weak-link, not average: the effect must come from the one defender being attacked. Never sum or average defensive ratings across the lineup for it.
- `selectDefender` is called only by two test scripts. Add the real-game hunting check (rule 5 below) beside the one in `test-defense-ab.ts`. Leave `selectDefender` in place: the S3.b1 harness draws from it to check the generated table. Say in its comment that the engine no longer calls it, and take it off the plan's stand-in list.

## Part D — getting back, and running after a basket

- **Crash or get back.** When a shot goes up, each attacker either goes for the rebound or starts back. Big men and good offensive rebounders crash more; guards get back. Crashing raises their rebound chance and, if the ball is lost, the chance that the break starts with the defense behind. This replaces the stand-in where a break's head start depends only on where the ball was won.
- The choice is per player and uses existing ratings and tendencies. No team setting, and no new rating.
- `court.ts` prices second chances with the odds from `rebound.ts`. Those odds must include who would crash, so what players expect still matches what happens. Crashing is settled when the shot goes up, so it may draw the rolls it needs.
- The S4.5a rebound and break rows must still pass. This moves rebounds and breaks between players and plays; it should not add many of either.
- **After a made basket** a team sometimes pushes before the defense is set. Today that never starts as a break. Give it its own small chance from `transitionFreq`. The ball is in the net, so it still has to be taken out, and the clock runs while it is. It is a half-court possession with a quick start, not a fast break: it keeps its set and its labels, and the reference counts it in the 1.14 shots above.

## Part E — the clock, the score and tired legs

- **End of a period.** In the first three quarters a team that has the ball with the shot clock off holds it for the last shot, and a team with 30 to 40 seconds left may go early to get two possessions for one. A hurried heave at the end still counts as a shot.
- **Late and close.** Trailing teams look for threes and quick twos; leading teams use the clock and avoid risk. `tactics.ts` already has the time and score rules. Make the touch loop use them for **which action** is chosen, not only for the length of a hold and the zone weights.
- **Late and decided.** With a big lead in the fourth, both teams slow down and the fourth quarter scores less. The coasting terms and the garbage-time substitutions stay as they are; do not add another score-based change to shooting.
- **Fouls.** Overtime carries the fourth quarter's team fouls. Check the current NBA rulebook for the penalty in overtime and in the last two minutes of a period, cite it, and correct the count. Intentional fouls are already close (0.69 a game against 0.69).
- **Tired legs.** Shooting does not fall in the fourth quarter. Look at how tired the players on the floor actually are by quarter before changing anything. If fatigue never builds because substitutions come too early, say so. You may change `BASE_FATIGUE_PER_POSSESSION`, `BENCH_RECOVERY_PER_MINUTE` and `FATIGUE_PERFORMANCE_PENALTY`, which carry no tag today; give them one. Leave the two substitution thresholds alone, because they set minutes.

**Late-game rules must not read the margin to steer the result.** They may change what a team tries, never how well a shot goes in.

## Events and tests

Add to `scripts/test-touch-loop.ts` and `live-ball-checks.ts`, keeping the run under about two minutes:

1. Plays used follow `usageRate`: with equal skills, a player with twice the usage uses clearly more plays, and with equal usage a much better shooter uses only a few more.
2. Five high-usage players on one floor use fewer plays each than the same player beside four low-usage ones (the existing test, unchanged).
3. A better passer gets more assists in the same lineup, and the teammates' looks get better.
4. A handler facing one weak defender brings that defender into the screen more often than chance, and a smart handler more than a poor one.
5. Four studs and one sieve give up more than five equal defenders with the same average, in real games.
6. A weak defender starts on the least dangerous attacker who fits, and never changes matchups except through `switchMen`.
7. More crashing brings more offensive rebounds **and** more points to the other team's breaks.
8. A team with the ball and the shot clock off in the first three quarters usually takes the last shot, and the period never ends with it holding the ball more often than it does now.
9. Trailing late raises the share of threes; leading late lowers it and lengthens possessions. Neither changes the make probability of the same shot.
10. Team fouls and the penalty follow the cited rule in overtime and in the last two minutes.
11. The number of rolls per decision is still constant, and every S4.3 to S4.5b rule still passes.

Break rules 1, 4, 7 and 10 on purpose, one at a time, show that a test fails each time, and restore the code.

Extend `measure-touch-baseline.ts` with the Part F rows, plays used by position, where each player's plays come from, screens by whose defender was brought in, and shooting and fatigue by quarter.

## Part F — the gate, then limited tuning

These bands are set now, before tuning. They are planning checks, wider than the final targets, which still apply at S4.7.

| Measure | NBA | Now | Accept |
|---|---:|---:|---|
| Spread of plays used per 36 | 4.84 | 7.27 | 4.2 to 5.8 |
| Plays used per 36, top 15 | 27.9 | 35.5 | 25.5 to 30.5 |
| Correlation of `usageRate` with plays used | 0.97 | 0.70 | 0.87 or more |
| Plays used per 36, point guards / centers | 18.0 / 15.4 | 21.5 / 13.1 | 16.5 to 19.5 / 14.0 to 17.0 |
| Attempts per 36, top usage fifth less bottom fifth | 9.33 | 11.80 | 8.0 to 10.7 |
| Assists per 36, top 15 | 9.0 | 6.8 | 7.8 to 10.2 |
| Correlation of engine and real assists per 36 | | 0.58 | 0.75 or more |
| Top five against bottom five, wins | 86–96% | 91% | 84% to 97% |
| The same, average margin | 15.6–16.1 | 16.3 | 13.5 to 18.5 |
| Spread of team strength | 5.2–5.9 | 5.5 | 4.8 to 6.4 |
| Correlation of team strength with 2025-26 | | 0.70 | 0.65 or more |
| Quarters 1–3 ending with a shot in the last 3 s | 79% | 67% | 72% to 86% |
| Points in the fourth against the first three, both teams | −2.3 | +1.5 | −4.0 to −0.5 |
| Effective shooting in the fourth against the first three, points | −1.1 | +0.3 | −2.2 to −0.2 |
| Threes when trailing late by 1–9, against usual | 1.16 | 1.05 | 1.08 to 1.28 |
| Shots within 7 s of an opponent's basket, per team-game | 1.14 | 0.4 | 0.8 to 1.5 |

**Still required:** every S4.3, S4.4, S4.5a and S4.5b gate row, with its bands unchanged. They are in `measure-touch-baseline.ts`. `test-spacing-ab.ts` and `test-defense-ab.ts` must pass and `validate-lineups.ts --check` must not regress.

**Changing constants.** You may change constants added here and earlier touch-loop constants tagged **[design]**. Apart from what this prompt names, removes or corrects, never change a **[measured]** constant, any other existing constant, a target or a tolerance. Tune on seed 2026 and the fixed team-gap seeds. Record each round: what changed, why, and what moved. After at most about ten rounds, run seeds 7, 42 and 123 once without further changes. If the gate still fails, stop and report which numbers conflict. Tag every new constant [measured] with its source, or [design] with a sane range.

**Stop and explain, rather than tune around it,** if points per game leave 105 to 130, average margin passes 18, or shot attempts rise by more than 4 per team-game.

**Expected misses, to report and not fix here:** too few threes and too much short midrange, zone percentages, the share of late-clock shots, and the scoring level (S4.7).

**Report, do not change: minutes.** The engine's rotations ignore each player's `minuteTargets`. Players who really play 34 or more minutes get about 29 (18 players), and those who play 10 to 18 get 9. Changing rotations moves every per-game number and is the maintainer's decision. Report what the correct usage does to it.

**Report: team defense.** The engine's defenses match the real 2025-26 ranking poorly (0.26). Say how much comes from the ratings of the players and how much from the mechanics, by comparing a simple sum of ratings *in the report only* with the simulated results.

## Sample games

Print the full first quarter, with every touch, of LAL at BOS seed 101, OKC at DEN seed 102, CHA at DET seed 103 and SAS at POR seed 104. Also print the last three minutes of the fourth quarter of the first game in each of these, by schedule order on seed 2026: one decided by three or fewer, one by 15 or more, and one that goes to overtime. `print-game.ts` must say in plain words when a team holds for the last shot, goes two for one, or goes at a weak defender.

Read them yourself first and list what does not look like basketball. Look for stars who never pass, centers who never touch the ball, teams that hold too long and get no shot, leading teams that fire early threes, and a weak defender attacked on every play. Save them outside the repository and hand them over with the report.

## Verification

Run independent checks at the same time when they do not share output files, without overloading the machine. A full set takes about 20 minutes. Do not edit engine files while a check is running.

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

`npm run lint` must add no new findings. If a harness fails only because it calls something whose signature changed, update the call and say so; never loosen what it checks.

**Run and report, may fail on this branch:** `npm run profile --silent`, `npm run calibrate --silent`, `test-s2c1-r.ts`, `test-playoffs.ts`. The last two already fail on `main` for unrelated reasons recorded in the status file. Give before and after, and say which phase owns each miss.

**Speed.** A game takes about 90 ms. There is no limit until the speed pass that follows this unit, so do not cut mechanics to save time. Report the new number, and explain any jump you did not expect.

## Documentation

- `docs/PROJECT_STATUS.md`: results, new hashes marked branch-only, profile misses with owners, and the next step: the speed pass, then S4.7.
- `docs/TOUCH_ENGINE_PLAN.md`: remove the stand-ins this unit replaced, correct the usage row's explanation, and add any new ones with their owner.
- `AGENTS.md`: no edits. If a rule seems to need one, stop.
- `docs/prompts/README.md` already lists this prompt.

## Pull request

Commit in this order: reference and team-gap script, usage and passing, hunting and hiding, getting back, clock and score, tests, tuning, docs. The body leads with the gate table, then three sample possessions (a hunted defender, a last shot, a trailing team late), the top ten scorers against real life, the profile before and after, and every miss.

## Out of scope

Different defensive or screen settings per team, rotation and minutes, new ratings, new saved player fields, court coordinates, user-called plays, timeouts, and coach's challenges. The speed pass is its own unit. Full calibration is S4.7.

## Stop and surface

Stop and report, without working around it, if:

- a fifth exception in `docs/TOUCH_ENGINE_PLAN.md` or any `AGENTS.md` edit seems necessary
- a mechanic needs a new rating or a new saved player field
- usage can only be fixed by changing who scores after the fact, or by a bonus or penalty to a shot percentage
- the team gap can only be kept with a score-based or team-strength term
- the sample games do not read like basketball

## Report back

Lead with whether the gate passed on all four seeds. Then the sample quarters and endings with your own list of what looks wrong, the top ten scorers against real life, what happened to the team gap when usage was fixed, the design choices you made and why, the misses and who owns them, the tuning log, speed, and every check with its result.
