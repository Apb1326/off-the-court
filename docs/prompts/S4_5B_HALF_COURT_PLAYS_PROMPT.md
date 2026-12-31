# S4.5b — screens, handoffs, post-ups and cuts

You are working in the Off the Court repository, a deterministic NBA simulation engine. The half court is played touch by touch, defenders help, steal, block and foul by name, and since S4.5a rebounds, putbacks and fast breaks are real too. But "pick-and-roll", "post-up" and "cut" are still only labels that nudge one player's first decision. Nobody sets a screen.

This is the second half of S4.5, and it makes those things happen. Calibration stays broken on this branch until S4.7. Your job is sound mechanics that land near the gate in Part E, and an honest report of the rest.

## Read first

1. `AGENTS.md` in full, then `CLAUDE.md` for the environment (`node` is not on PATH by default).
2. `docs/TOUCH_ENGINE_PLAN.md`: the design, the four approved exceptions, and the table of stand-ins. Every row owned by S4.5b is work for this unit.
3. `docs/TOUCH_TARGETS.md`: definitions, targets and tiers.
4. `docs/PROJECT_STATUS.md`: S4.5a must be merged into `touch-engine`, reviewed by the maintainer, and S4.5b the next unit. If not, stop.
5. All of `src/engine/touch/`, then `possession.ts`, `rebound.ts`, `shot.ts`, `shot-outcome.ts`, `foul-outcome.ts`, `defense.ts`, `turnover.ts`, `play-types.ts`, `spacing.ts`, `clock.ts`, `game-state.ts`, `index.ts`, `constants.ts` and `src/models/game.ts`.
6. `scripts/test-touch-loop.ts`, `test-event-stream.ts`, `measure-touch-baseline.ts` with `touch-tally.ts`, `print-game.ts`, `profile-engine.ts` (how it reads `type`), and every script that imports something you will delete.
7. `docs/prompts/S4_5A_REBOUNDS_TRANSITION_PROMPT.md`, Part E: the label table, which you must not change.

`data/` is gitignored and exists only on this machine. If something is missing, stop and report it. Never commit or regenerate anything under it. `npm run calibrate` rewrites `data/history/benchmarks.json`: back it up first and restore it after every run.

## Branches

Work on `feat/s4-5b-half-court-plays`, cut from `origin/touch-engine` after fetching: the local `touch-engine` may be far behind. This prompt must already be merged there. Open one pull request into **`touch-engine`**, never `main`, and do not merge it. Run everything from the main checkout, because `profile` and `calibrate` print the folder path and their hashes change elsewhere.

## Before changing the engine

Save the output of every script under Verification and the four sample quarters, plus `measure-touch-baseline.ts` on seeds 2026, 7, 42 and 123. Confirm that the `npm run profile --silent` and `npm run calibrate --silent` hashes match the S4.5a results in `docs/PROJECT_STATUS.md`. If they do not, stop.

## What the numbers say

Per team-game unless noted. NBA figures pool the 2023-24 to 2025-26 regular seasons. Engine figures are from S4.4, before S4.5a. Take fresh ones from your own "before" run; the bands in Part E do not move with them.

| | NBA | Engine after S4.4 |
|---|---:|---:|
| Pull-ups / catch-and-shoot attempts | 22.28 / 27.60 | 9.85 / 31.45 |
| Offensive fouls: charges / all others | 0.35 / 1.13 | 1.40, all charges |
| Screen assists | 8.05 | none |

How NBA plays end (Synergy, "miscellaneous" left out), as a share of plays and in points per play:

| | Share | Points |
|---|---:|---:|
| Spot-up | 25.6% | 1.06 |
| Transition | 19.7% | 1.14 |
| Pick-and-roll, ball handler | 19.1% | 0.90 |
| Isolation | 8.2% | 0.93 |
| Cut | 7.3% | 1.31 |
| Pick-and-roll, roll man | 6.2% | 1.13 |
| Handoff | 5.5% | 0.95 |
| Post-up | 4.2% | 1.01 |
| Off screen | 4.1% | 1.00 |

Two things follow.

- **The good shots are missing, not the good shooters.** The engine takes 20.9% of its shots at the rim against 28.7%, and too many from midrange and three. In the NBA the best looks come from cuts, rolls, breaks and putbacks. S4.5a built the breaks and putbacks. The rest should move the shot mix without touching the zone tables. That is a prediction. Test it.
- **Pull-ups come from screens.** A big who drops back gives the ball handler a jumper. With no screens the engine makes fewer than half the real number.

**What the data cannot tell you.** On-ball screen counts, switches and help timing exist only for 2015-16, from a detector that was never checked against official screens. No free source shows drop, hedge or trap coverage by team, or how many off-ball screens are set. Mark such constants **[design]**. Never call them measured.

## Part A — screens and handoffs

**On-ball screen.** A teammate comes to screen for the ball handler. The set decides who starts it, but any handler may call for one, and more than one can happen in a possession.

- Choose the screener by `pickAndRollScreenerFreq` and size.
- The defense answers in one of three ways: the big **drops**, the two **switch**, or both **trap** the ball. The odds depend on the scheme, how alike in size the two defenders are, and how dangerous the handler's jumper is. Traps are rare. All 30 teams have the same settings today, so do not invent team differences.
- What each one opens is the point of the action:

| Coverage | Opens | Costs the defense |
|---|---|---|
| Drop | a pull-up behind the screen, or a drive with half a step | little at the rim; the big is waiting |
| Switch | nothing at once | a small on the roller, or a big on the handler, for the rest of the possession |
| Trap | the roller or the open teammate, four against three | a harder pass, and a broken defense if it gets out |

- After the screen the screener **rolls** or **pops**, by finishing at the rim against `outsideShooting` and `threePointTendency`. A roll can draw help from the corner, and that help leaves a named shooter open. Reuse the S4.4 help code.
- A screener can be called for an illegal screen. It is a turnover and a personal foul on the screener, never a team foul. NBA data does not split illegal screens from other non-charge offensive fouls, so give screeners most of the 1.13, say so in the comment, and cut charges to about 0.35.
  - **In the event stream** it is a `turnover` of type `offensive_foul` with the screener as both `primaryPlayerId` and `foulPlayerId`, and `offBall` set. Rule 5 of `test-event-stream.ts` then holds as written. Rule 13 allows `offBall` only on fouls: extend it to this one kind of turnover and nothing else. The box score charges the turnover to the screener, as the NBA does.
- Going around a screen changes the shot, not just the odds: a pull-up behind a screen is `dribbleOffScreen` in `court.ts`. Use the real state for that now, not the set label.

**Handoff.** A pass at close range that also works as a screen. It is one action, one pass event and one catch. It counts as a pass and can earn an assist. Steal risk is lower than a normal pass.

**Off-ball screen.** A shooter runs off a teammate's screen and catches on the move, open or half a step free. `offScreenFreq` picks the shooter. Keep it to one event for the catch; the text names the screener.

**Screen assist.** Track it in the tally only: a screen that led directly to a teammate's basket. No new box-score stat and no saved field.

Emit a screen as its own step event (a new outcome beside hold, drive and pass) that records no stat, with the screener and the defenders' answer in optional fields. A step event may not carry anything in `FORBIDDEN_ON_PASS` in `test-event-stream.ts`.

## Part B — post-ups and cuts

**Post-up.** A big or strong wing catches with their back to the basket. This is not a paint catch behind a beaten defender.

- They back down, turn and shoot, or pass. NBA post touches end in a shot 45% of the time, a pass 36%, a turnover 6%, a foul 7%.
- Strength and size decide how much ground they win, on both sides. A small player switched onto a big is the reason to throw it in, so a post-up after a switch must be worth more.
- Help and double-teams come from the existing code, and open a named shooter.

**Cuts.** Off-ball players move while someone else has the ball. A cut works when the cutter's defender has turned to help, is late, or is beaten by `cutFreq` and athleticism. The result is a pass to the rim, contested by whoever is there. Rolls and cuts replace `TOUCH_PAINT_CATCH_MULT`; delete it.

- **Rebounds.** Tell the rebound contest from S4.5a who posted up, rolled or cut, and which defender went with them, so they count as close to the basket. Check that the rebound rows of the gate still pass.
- A poor shooter whose defender sags should still be useful as a cutter. AGENTS keeps the scoring-threat gate on movement in `spacing.ts`; do not touch that file.

## Part C — decisions

- The set still comes from `selectPlayType` and still says who the play is for. It now decides which **action** starts the possession. Remove the first-decision multipliers it used (`TOUCH_SET_DRIVE_MULT`, `TOUCH_SET_SHOOT_MULT`) once actions replace them.
- `weighOptions` prices calling a screen, handing off, posting up, and hitting the cutter or roller, with the same odds that resolve them. Compute with odds, never with a roll already drawn, so nobody knows the future.
- **Do not count an advantage twice.** Each action creates an advantage state, and openness, help and drives already pay for it. No action gets its own shot-percentage bonus. `PLAY_TYPE_EFFICIENCY_MOD` breaks this today: it adds 8 points of accuracy to a cut and moves every other action by up to 3, by label alone, on top of openness. S4.5a already removed the entries for putbacks and breaks. Set each remaining entry to 0 in the commit that makes its action real, before tuning that action, and `isolation` and `spot_up` with the decisions. Then delete the table. The zone percentages were tuned with it in place, so once all of it is gone, measure its average effect once for twos and for threes, including the two entries S4.5a recorded, and fold that into `TOUCH_CONTEST_SHIFT` (the one [measured] constant you may update, with its new source), then confirm with a run that league shooting did not move by accident. Leave `BASE_FG_PCT_BY_ZONE` and `PLAY_TYPE_SHOT_ZONES` alone.
- **What `type` means.** On step events it stays the set. On the event that ends a play it is now the label, by the table below, in every possession. A handler's play and a roller's are both `pick_and_roll`; an optional field says which. Do not add play types. Beyond skipping miscellaneous plays, change `profile-engine.ts` only if its counting breaks, never its targets.
- **Fixed rolls.** Raise `ROLLS_PER_DECISION` as needed, and draw them all for every decision, whether or not a screen, cut or handoff happens. Coverage is decided from those rolls.
- If the assumed value of continuing drifts from what possessions really score, correct `TOUCH_CONTINUE_VALUE` once and record before and after.
- **Speed.** The engine took about 40 ms per game after S4.5a. There is no limit until the speed pass after S4.6 (maintainer decision, 2026-12-30), so do not cut mechanics to save time. Report the new number, and explain any jump you did not expect.

**`AGENTS.md` wording, approved with this prompt.** Only one phrase changes, because the table it describes is gone: in "Shot math is additive and clamped", delete "play-type," from the list of terms. Anything else in `AGENTS.md` that seems to need changing is a stop.

## The label table

Fixed in S4.5a, before any tuning, and repeated here. Do not change it.

A play is labelled by how the player who ended it came to have the ball. Use the first row that fits:

| Label | The play ended with |
|---|---|
| `transition` | a possession that began as a break and has not flowed into the half court |
| `putback` | the rebounder using the `putback` action, with no pass |
| `post_up` | a player who posted up during this touch |
| `pick_and_roll`, handler | a handler who used an on-ball screen during this touch |
| `pick_and_roll`, roll man | the screener, on the touch that began with the pass to their roll or pop |
| `handoff` | the player who took a handoff, on that touch |
| `off_screen` | the shooter who caught it coming off an off-ball screen, on that touch |
| `cut` | a cutter, on the touch that began with the pass to the cut |
| `spot_up` | a player whose touch began with any other pass and who started the shot or drive within 2 seconds of the catch |
| `isolation` | anyone else who shot or drove |

- **When a break is over.** When it flows into the half court, and also at an offensive rebound or a whistle that leaves the offense the ball. Whatever follows is a new play and takes a later row.
- **Which plays count.** A shot, a shooting foul, a turnover, and penalty free throws for the player with the ball. A turnover or a foul takes the label of the touch it ended.
- **Miscellaneous.** Leave these out of the shares, as Synergy's miscellaneous group is left out of the reference: a turnover on a touch with no shot, drive, post-up, screen or handoff in it, a shot-clock violation, a foul or an illegal screen away from the ball, an intentional foul and a loose-ball foul. A break keeps its label for all but intentional and loose-ball fouls. Miscellaneous plays keep the set as `type`, carry an optional `miscPlay` field, and are printed on their own line. `profile-engine.ts` must skip them when it counts play types; that count is informational.
- **The 2 seconds** are [design], taken from the NBA's catch-and-shoot limit. Synergy does not publish its rule. Fixed now: do not move it, or any row, to reach the gate.
- **The label is for reporting only.** It is worked out after the play and never reaches the shot math, which still picks its zone weights by `ShotLook.action`.

## Part D — events and tests

Add to `scripts/test-touch-loop.ts`, keeping its run under about a minute:

1. Assignments change only through `switchMen`: after help, a switched screen or a scramble in transition. They reset on the next possession.
2. In a switch the two defenders named are the ones who traded.
3. More switching gives fewer open pull-ups and more small defenders on bigs than more dropping does.
4. A post-up by the same player is worth more against a smaller, weaker defender.
5. An illegal screen counts once on the screener and never on the team.
6. A pass to a roller or cutter who scores is an assist under the usual rule.
7. The number of rolls per decision is constant across screens, cuts, handoffs, posts and breaks.
8. The same big gets better shots rolling to the rim with three shooters on the floor than with three non-shooters.
9. Labels follow the table, checked by an independent count from the event stream, and changing a label never changes a shot's odds.

Update `test-event-stream.ts` for the new events and fields. The rule that box scores can be rebuilt from the stream must not be weakened, and every S4.5a test must still pass. Break rules 1, 5 and 9 on purpose, one at a time, show that a test fails each time, and restore the code.

Extend `measure-touch-baseline.ts` with the Part E rows, the play-type, post-touch and paint-touch rows that S4.5a put in `docs/TOUCH_TARGETS.md`, plays by label with points per play, miscellaneous plays, and screens by coverage. Use the definitions there exactly, and print coverage where the engine cannot match one.

## Part E — the gate, then limited tuning

These bands were set before tuning. They are planning checks, wider than the final targets, which still apply at S4.7.

| Measure, per team-game unless noted | NBA | After S4.4 | Accept |
|---|---:|---:|---|
| Share of plays: spot-up / isolation | 25.6 / 8.2% | | 22-29 / 6-10.5% |
| Pick-and-roll: handler / roll man | 19.1 / 6.2% | | 16-22 / 4.7-7.7% |
| Cut / handoff / post-up / off screen | 7.3 / 5.5 / 4.2 / 4.1% | | 5.5-9 / 4-7 / 3-5.5 / 3-5.5% |
| Pull-up attempts | 22.28 | 9.85 | 18 to 26 |
| Catch-and-shoot attempts | 27.60 | 31.45 | 25 to 30.5 |
| Drives | 47.76 | 44.94 | 43 to 52.5 |
| Post touches | 4.36 | | 3.5 to 5.2 |
| Paint touches | 21.96 | | 18 to 26 |
| Offensive fouls, all / charges | 1.47 / 0.35 | 1.40 / 1.40 | 1.2 to 1.8 / 0.2 to 0.6 |

**Still required:** every S4.3, S4.4 and S4.5a gate row, with its bands unchanged. They are in `measure-touch-baseline.ts`. The fast-break rate was measured in S4.5a and stays as it is, even if the transition share moves.

**Reported, not gated,** because the source is one old season or a loose definition: screens per half-court possession (1.05 in 2015-16), share switched (10.4% then, likely higher now), help within 3 seconds of a screen (47.9%), and screen assists (8.05).

**Changing constants.** You may change constants added here and earlier touch-loop constants tagged **[design]**. Apart from what this prompt says to remove, replace or update, never change a **[measured]** constant, any other existing constant, a target or a tolerance. Tune on seed 2026. Record each round: what changed, why, and what moved. After at most about ten rounds, run seeds 7, 42 and 123 once without further changes. If the gate still fails, stop and report which numbers conflict. Tag every new constant [measured] with its source, or [design] with a sane range.

**Stop and explain, rather than tune around it,** if points per game leave 105 to 130, average margin passes 18, or shot attempts rise by more than 4 per team-game.

**Measure after Part A**, before post-ups and cuts. If the earlier gate rows have broken badly, stop and report there.

**Expected misses, to report and not fix here:** usage spread, mismatch hunting, crashing the glass against getting back, quick attacks after a made basket, last-shot tactics and the gap between good and bad teams (S4.6); final zone percentages, the share of late shots and scoring level (S4.7).

## Sample games

Print the full first quarter, with every touch, of LAL at BOS seed 101, OKC at DEN seed 102, CHA at DET seed 103 and SAS at POR seed 104, the same four as S4.4. Do not swap them. `print-game.ts` must name the screener, the defense's answer, the roll or pop, handoffs, cuts, post-ups and illegal screens in plain words.

Read them yourself first and list what does not look like basketball. Look for guards screening for centers, big men running handoffs to nobody, post-ups by players who never post up, and possessions with three screens and no result. Save them outside the repository and hand them over with the report.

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

`npm run lint` must add no new findings. If a harness fails only because it calls something whose signature changed, update the call and say so; never loosen what it checks.

**Run and report, may fail on this branch:** `npm run profile --silent`, `npm run calibrate --silent`, `test-s2c1-r.ts`, `test-playoffs.ts`. The last two already fail on `main` for unrelated reasons recorded in the status file. Give before and after, and say which phase owns each miss.

## Documentation

- `docs/PROJECT_STATUS.md`: results, new hashes marked branch-only, profile misses with owners, S4.6 as the next unit after the maintainer's review.
- `docs/TOUCH_ENGINE_PLAN.md`: remove the stand-ins this unit replaced and add any new ones with their owner.
- `AGENTS.md`: the one edit in Part C, nothing else.
- `README.md` is updated at S4.8, not here. `docs/prompts/README.md` already lists this prompt.

## Pull request

Commit in this order: screens and handoffs, post-ups and cuts, decisions (with the `AGENTS.md` wording), tests, tuning, docs. The body leads with the gate table, then three sample possessions with step numbers and clocks (a pick-and-roll, a post-up, a cut), the profile before and after, and every miss.

## Out of scope

Usage and spacing tuning, hunting a weak defender with screens, late-game tactics, crashing against getting back (S4.6); full calibration (S4.7); the play-by-play viewer (S4.8). No new ratings, no new saved player fields, no court coordinates, no different defensive settings per team, no defensive three seconds, and no user-called plays.

## Stop and surface

Stop and report, without working around it, if:

- a fifth exception in `docs/TOUCH_ENGINE_PLAN.md` seems necessary, or `AGENTS.md` wording beyond the one edit
- a mechanic needs a new rating or a new saved player field
- an illegal screen cannot fit the event contract without weakening a test beyond the change to rule 13
- the play mix can only be reached by adding a bonus to a shot percentage or changing the label table
- the sample games do not read like basketball

## Report back

Lead with whether the gate passed on all four seeds. Then the four sample quarters with your own list of what looks wrong, whether the rim-share prediction held, the design choices you made and why, the misses and who owns them, the tuning log, speed, and every check with its result.
