# S4.5 — the full playbook

You are working in the Off the Court repository, a deterministic NBA simulation engine. The half court is played touch by touch, and since S4.4 defenders help, steal, block and foul by name. But "pick-and-roll", "post-up" and "cut" are still only labels that nudge one player's first decision. Nobody sets a screen. Fast breaks run on the old chain. Rebounds ignore where the shot came from, and nobody ever goes straight back up with one.

This unit makes those things happen. Calibration stays broken on this branch until S4.7. Your job is sound mechanics that land near the gate in Part I, and an honest report of the rest.

## Read first

1. `AGENTS.md` in full, then `CLAUDE.md` for the environment (`node` is not on PATH by default).
2. `docs/TOUCH_ENGINE_PLAN.md`: the design, the four approved exceptions, and the table of stand-ins. Every row owned by S4.5 is work for this unit.
3. `docs/TOUCH_TARGETS.md`: definitions, targets and tiers.
4. `docs/PROJECT_STATUS.md`: S4.4 must be merged into `touch-engine` and S4.5 the next unit. If not, stop.
5. All of `src/engine/touch/`, then `possession.ts`, `transition-chain.ts`, `rebound.ts`, `shot.ts`, `shot-outcome.ts`, `foul-outcome.ts`, `defense.ts`, `turnover.ts`, `play-types.ts`, `spacing.ts`, `clock.ts`, `game-state.ts`, `index.ts`, `constants.ts` and `src/models/game.ts`.
6. `scripts/test-touch-loop.ts`, `test-event-stream.ts`, `measure-touch-baseline.ts` with `touch-tally.ts`, `print-game.ts`, `profile-engine.ts` (how it reads `type`), and every script that imports something you will delete.

`data/` is gitignored and exists only on this machine. If something is missing, stop and report it. Never commit or regenerate anything under it. `npm run calibrate` rewrites `data/history/benchmarks.json`: back it up first and restore it after every run.

## Branches

Work on `feat/s4-5-playbook`, cut from the current `touch-engine`. Open one pull request into **`touch-engine`**, never `main`, and do not merge it. Run everything from the main checkout, because `profile` and `calibrate` print the folder path and their hashes change elsewhere.

## Before changing the engine

Save the output of every script under Verification, plus `measure-touch-baseline.ts` on seeds 2026, 7, 42 and 123. Confirm:

- `npm run profile --silent`: `a3a47b2ded2e4a29c8b8f86e260120729bcb50420edde9114057c63d60909871` (fails 19 of 32, as expected)
- `npm run calibrate --silent`: `6bb5bb13a1bd373f66b447a4af6779ea023e54380f5d385c707de9f26ca12a20`

## What the numbers say

Per team-game unless noted. NBA figures pool the 2023-24 to 2025-26 regular seasons. Engine figures come from the S4.4 baseline (seed 2026) or a 600-game sample.

| | NBA | Engine now |
|---|---:|---:|
| Offense's share of live rebounds after a missed field goal, team rebounds included | 29.1% | 25.5% |
| The same by shot: 0-3 ft / 4-9 ft / longer twos / threes / blocked | 37.6 / 32.3 / 24.0 / 25.3 / 41.1% | about 25-26% for all five |
| Offensive team rebounds, live ball | 2.77 | 0.58 |
| Rebounds after a missed last free throw: defense / offense | 2.10 / 0.31 | none; the ball just changes hands |
| Shots within 3 s of a player's offensive rebound / of those, by the rebounder | 6.51 / 4.70 | 3.06 / 2.19 |
| Accuracy on those shots | 53.8% | 68.6% |
| Shots within 4 s / 7 s of a steal | 2.14 / 4.28 | 0.53 / 2.63 |
| Shots within 4 s / 7 s of a defensive rebound | 3.96 / 10.32 | 2.48 / 11.26 |
| Transition: points per play / share lost to turnovers (engine counted by possession) | 1.14 / 11.8% | 1.04 / 18.3% |
| Pull-ups / catch-and-shoot attempts | 22.28 / 27.60 | 9.85 / 31.45 |
| Loose-ball fouls | 1.24 | none |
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

Four things follow.

- **The good shots are missing, not the good shooters.** The engine takes 20.9% of its shots at the rim against 28.7%, and too many from midrange and three. In the NBA the best looks come from cuts, rolls, breaks and putbacks. Building those should move the shot mix without touching the zone tables. That is a prediction. Test it.
- **Pull-ups come from screens.** A big who drops back gives the ball handler a jumper. With no screens the engine makes fewer than half the real number.
- **Defensive rebounds look right for the wrong reason.** The total is close (32.3 against 32.8) because defenders win too many missed shots, while free-throw rebounds do not exist. Fix both together or the total will break.
- **Offenses will get about two more second chances per game.** Scoring is already high (121.7 against 114.5) and will probably rise further, from these and from better shots. S4.7 owns the level. Report how much each part added.

**What the data cannot tell you.** On-ball screen counts, switches and help timing exist only for 2015-16, from a detector that was never checked against official screens. No free source shows drop, hedge or trap coverage by team, how many off-ball screens are set, or how players choose between crashing the glass and getting back. Mark such constants **[design]**. Never call them measured.

## Part A — put the reference counts on record (first commit)

Add the figures above to `scripts/derive-touch-targets.ts` as INFORMATIONAL rows, by season and pooled, and regenerate `docs/TOUCH_TARGETS.md`. Also add rebounds by position for each kind of miss, post-touch results (shot, pass, turnover, foul), and paint-touch results. State every definition, including:

- **Live rebound:** leave out team rebounds with 0.5 seconds or less left in a period. They are bookkeeping.
- **After a rebound or steal:** seconds on the game clock from that row to the shot. Play-by-play clocks are whole seconds until the last minute, so a one-second band is not reliable.
- **Blocked** shots are their own group and are left out of the distance groups.
- **Play:** ends at a shot, a turnover or a trip to the line. An offensive rebound starts a new play. The engine must be counted the same way, not by possession. The Synergy shares leave out putbacks, so leave them out of the engine's shares too.

No existing value, tier or tolerance may change. If your counts differ from the tables by more than 0.1, or one point on a percentage, stop and report before building on them.

## Part B — rebounds (build this first; everything else feeds it)

`resolveRebound` compares the two lineups' summed rebounding and then picks a name. Replace it with one contest among the ten players on the floor, so that who gets the ball and which team gets it are the same event.

- Each player's chance comes from `rebounding`, `athleticism` and size, and from where the play left them. Someone who just posted up, rolled, cut or helped at the rim is close. A shooter in the corner is not. The defense starts inside position. Never add up ratings to value a lineup; one weight per player, one draw.
- Offense and defense need **separate** weights. Now both use the same ones, so the best offensive rebounders are too weak (3.7 per 36 against 4.8 for the top 15), centers take too many defensive boards (9.2 against 8.0) and point guards too few (2.4 against 3.8).
- The kind of miss matters: short misses and blocks favor the offense, and long misses off threes fall to guards more often. Use the shot's zone, whether it was blocked, and the same positions as above.
- **Helping has a price.** When a big leaves to contest, their own man is free to rebound. This should follow from positions, not from a special bonus.
- Team rebounds (the ball goes out of bounds) need their own chance for each side. Blocked shots go out to the offense often.
- **Missed last free throws are live.** Add a rebound after them, from shooting fouls, and-ones and penalty fouls, but not from any foul where the offense keeps the ball. `shot-outcome.ts`, `foul-outcome.ts` and `possession.ts` each end the possession at the line today, so all three need it. An offensive rebound keeps the possession and gives a 14-second clock. Put the rebound on the event that holds the free throws. The event contract allows one only on a missed shot now, so extend it, `recordEventStats` and the tests together. A defensive rebound of a free throw may start a break, but rarely.
- **Loose-ball fouls** move here from Part G of S4.4. About 1.1 of the 1.24 happen while a miss is in the air: 0.66 by the defense and 0.44 by the offense. The rebound is then a team rebound for the fouled side, and it is already part of the 2.77 above, so do not add it on top. The foul counts on the player and the team. In the penalty the fouled player shoots two, for either side.
- **How to emit that foul.** The miss is already a terminal event, and `test-event-stream.ts` allows one per engine call. So leave the foul pending on `GameState` and let the next call emit it before anything else, with no time passing. If the defense fouled, that call continues the same possession. If the offense fouled, it is the first event of the other team's possession, so every event still belongs to the team with the ball. Drop it if the period has ended.
- Lower the off-ball foul rate from S4.4 by the volume you move.
- Rebounds may draw as many rolls as they need, since they end the action, but the number must not depend on who wins.

## Part C — after an offensive rebound

- The rebounder has the ball in the paint and usually goes straight back up. Give that its own quick action, `putback`, with the shot time, zone and contest it deserves: a crowd is around the rim, so accuracy should be near 54% within three seconds, not today's 68%.
- Otherwise they pass out, often to an open three, because the defense has collapsed. About a quarter of quick second shots are threes.
- The defense is out of place for a moment, then recovers as it does after help. Assignments survive the rebound, as they do now.
- A putback is not assisted. A kick-out three is, under the usual rule.

## Part D — transition, touch by touch

Delete `transition-chain.ts` and play fast breaks in the touch loop.

- A break starts where the ball was won. A steal near half court can be a layup in three seconds. A rebound has to travel. Use the existing start position in `state.touch`.
- `checkTransitionOpportunity` still decides whether a team runs, with its present rate.
- The defense is not set: the ball handler starts with an advantage that fades quickly, and defenders sometimes pick up whoever is nearest instead of their own man. There are no court coordinates, so this is a chance based on where the ball was won, tagged [design]. Changes of man go through `switchMen` and last for the possession.
- The players can push it, throw it ahead, attack, pull up for three, or stop. If nothing comes within about seven seconds of the start, the possession **flows into the half court** with the same clock. It does not get a new set, a new shot clock or a second transition roll. From then on its plays count as the half-court action that ends them, but the possession still counts as one that began as a break.
- Turnovers, steals, blocks and fouls use the same functions as the half court, with the odds that running brings. The up-front transition foul roll and the chain's own turnover check go away.
- Usage still applies. The primary player is a preference here, not a script.
- Passes get real catch times, so assists follow the 2.5-second rule everywhere. Passes, touches and pass times in transition now count in every tally.

Delete everything only the chain used: its constants, `checkTurnover` and `shouldDoubleTeam` with it, and the old block and contest path if nothing else calls it. Check scripts as well as `src/`. Keep `SPACING_ADVANTAGE_COEF`, `SHOT_CLOCK_RUSH_PENALTY`, `DOUBLE_TEAM_PASS_PROB`, `TRANSITION_ELIGIBLE_RATE`, `matchupWeights` and the generated S3.b1 defender table, which are used elsewhere. Keep `selectDefender` too: the engine will no longer call it, but `test-s3b1-defender-assignment.ts` and `test-defense-ab.ts` do, and S4.6 decides what replaces it.

**`AGENTS.md` wording, approved with this prompt.** Only these sentences change, because they describe the code being deleted:

- In "Possession engine": delete the sentence that begins "The old chain, with its ceiling of `MAX_EXTRA_PASSES`".
- "Quality is keyed to advantage state": replace "The bonus has diminishing returns (`ADVANTAGE_BONUS_DIMINISH`) and a hard ceiling (`ADVANTAGE_BONUS_CEIL`)." with "An advantage makes the shot more open, and openness has a hard ceiling: an open shot is the best a pass can create." This is already how the half court works since S4.4.
- "One assist source": delete the parenthesis about the transition chain.
- "What not to do": delete "Don't extend the transition chain past `MAX_EXTRA_PASSES`."

Anything else in `AGENTS.md` that seems to need changing is a stop.

## Part E — screens and handoffs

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
- Going around a screen changes the shot, not just the odds: a pull-up behind a screen is `dribbleOffScreen` in `court.ts`. Use the real state for that now, not the set label.

**Handoff.** A pass at close range that also works as a screen. It is one action, one pass event and one catch. It counts as a pass and can earn an assist. Steal risk is lower than a normal pass.

**Off-ball screen.** A shooter runs off a teammate's screen and catches on the move, open or half a step free. `offScreenFreq` picks the shooter. Keep it to one event for the catch; the text names the screener.

**Screen assist.** Track it in the tally only: a screen that led directly to a teammate's basket. No new box-score stat and no saved field.

Emit a screen as its own step event (a new outcome beside hold, drive and pass) that records no stat, with the screener and the defenders' answer in optional fields. A step event may not carry anything in `FORBIDDEN_ON_PASS` in `test-event-stream.ts`.

## Part F — post-ups and cuts

**Post-up.** A big or strong wing catches with their back to the basket. This is not a paint catch behind a beaten defender.

- They back down, turn and shoot, or pass. NBA post touches end in a shot 45% of the time, a pass 36%, a turnover 6%, a foul 7%.
- Strength and size decide how much ground they win, on both sides. A small player switched onto a big is the reason to throw it in, so a post-up after a switch must be worth more.
- Help and double-teams come from the existing code, and open a named shooter.

**Cuts.** Off-ball players move while someone else has the ball. A cut works when the cutter's defender has turned to help, is late, or is beaten by `cutFreq` and athleticism. The result is a pass to the rim, contested by whoever is there. Rolls and cuts replace `TOUCH_PAINT_CATCH_MULT`; delete it.

- A poor shooter whose defender sags should still be useful as a cutter. AGENTS keeps the scoring-threat gate on movement in `spacing.ts`; do not touch that file.

## Part G — decisions

- The set still comes from `selectPlayType` and still says who the play is for. It now decides which **action** starts the possession. Remove the first-decision multipliers it used (`TOUCH_SET_DRIVE_MULT`, `TOUCH_SET_SHOOT_MULT`) once actions replace them.
- `weighOptions` prices calling a screen, handing off, posting up, hitting the cutter or roller, and putting it back up, with the same odds that resolve them. Compute with odds, never with a roll already drawn, so nobody knows the future.
- **Do not count an advantage twice.** Each action creates an advantage state, and openness, help and drives already pay for it. No action gets its own shot-percentage bonus. `PLAY_TYPE_EFFICIENCY_MOD` breaks this today: it adds 8 points of accuracy to a cut, 10 to a putback and 6 to a break by label alone, on top of openness. Remove it in the change that makes those actions real. The zone percentages were tuned with it in place, so measure its average effect once for twos and for threes and fold that into `TOUCH_CONTEST_SHIFT` (the one [measured] constant you may update, with its new source), then confirm with a run that league shooting did not move by accident. Leave `BASE_FG_PCT_BY_ZONE` and `PLAY_TYPE_SHOT_ZONES` alone.
- **What `type` means.** On step events it stays the set. On the event that ends a play it names the action that produced the shot, as `docs/LEAGUE_TARGETS.md` already assumes. A handler's shot and a roller's shot are both `pick_and_roll`; an optional field says which. Do not add play types. Update `profile-engine.ts` only if its counting breaks, never its targets.
- **Fixed rolls.** Raise `ROLLS_PER_DECISION` as needed, and draw them all for every decision, whether or not a screen, cut or handoff happens. Coverage is decided from those rolls.
- If the assumed value of continuing drifts from what possessions really score, correct `TOUCH_CONTINUE_VALUE` once and record before and after.
- **Speed.** The engine takes about 20 ms per game and the budget is 50. Report the new number.

## Part H — events and tests

Add to `scripts/test-touch-loop.ts`, keeping its run under about a minute:

1. A rebound goes to a player on the floor, and the team that gets the ball is that player's team.
2. With the shooters held equal, a better offensive rebounder gets more boards, and gets still more when their defender has left to help.
3. The offense wins a larger share of short misses and blocks than of threes.
4. Every missed last free throw has a rebound, and no other free throw does.
5. Every loose-ball fouler is on the floor and on the side that lost the rebound, and penalty free throws go to the fouled player.
6. A putback is shot by the rebounder with no pass in between.
7. A break starts from a steal or a rebound, keeps one clock as it becomes a half-court possession, and never takes a second transition roll.
8. Assignments change only through `switchMen`: after help, a switched screen or a scramble in transition. They reset on the next possession.
9. In a switch the two defenders named are the ones who traded.
10. More switching gives fewer open pull-ups and more small defenders on bigs than more dropping does.
11. A post-up by the same player is worth more against a smaller, weaker defender.
12. An illegal screen counts once on the screener and never on the team.
13. A pass to a roller or cutter who scores is an assist under the usual rule, in transition as well.
14. The number of rolls per decision is constant across screens, cuts, handoffs, posts and breaks.
15. The same big gets better shots rolling to the rim with three shooters on the floor than with three non-shooters.

Update `test-event-stream.ts` for the new events and fields. The rule that box scores can be rebuilt from the stream must not be weakened. Break rules 1, 4, 7, 8 and 12 on purpose, one at a time, show that a test fails each time, and restore the code.

Extend `measure-touch-baseline.ts` with the Part I rows, all the rows from Part A, plays by type with points per play, screens by coverage, post-touch results, rebounds by position and kind of miss, and transition against half court for each. Use the definitions in `docs/TOUCH_TARGETS.md` exactly, and print coverage where the engine cannot match one.

## Part I — the gate, then limited tuning

These bands are set now, before tuning. They are planning checks, wider than the final targets, which still apply at S4.7.

| Measure, per team-game unless noted | NBA | Now | Accept |
|---|---:|---:|---|
| **Rebounds** | | | |
| Offensive / defensive rebounds | 11.0 / 32.8 | 11.2 / 32.3 | 10.0 to 12.0 / 31.3 to 34.3 |
| Offense's share of live rebounds, missed field goals | 29.1% | 25.5% | 27% to 31% |
| The same: 0-3 ft / threes / blocked | 37.6 / 25.3 / 41.1% | about 26% each | 33-42 / 23-28 / 36-46% |
| Offensive rebounds per 36, top 15 | 4.84 | 3.66 | 4.2 to 5.5 |
| Defensive rebounds per 36, point guards / centers | 3.77 / 8.00 | 2.40 / 9.18 | 3.2 to 4.4 / 7.3 to 8.8 |
| Rebounder's own shot within 3 s | 4.70 | 2.19 | 3.9 to 5.5 |
| Loose-ball fouls | 1.24 | 0 | 0.9 to 1.6 |
| **Transition** | | | |
| Points per play | 1.14 | 1.04 | 1.05 to 1.23 |
| Plays lost to turnovers | 11.8% | 18.3% | 9.5% to 14.5% |
| Shots within 4 s of a steal | 2.14 | 0.53 | 1.5 to 2.8 |
| Shots within 7 s of a defensive rebound | 10.3 | 11.3 | 9.0 to 11.8 |
| **Plays** | | | |
| Share of plays: transition / spot-up / isolation | 19.7 / 25.6 / 8.2% | | 17-22 / 22-29 / 6-10.5% |
| Pick-and-roll: handler / roll man | 19.1 / 6.2% | | 16-22 / 4.7-7.7% |
| Cut / handoff / post-up / off screen | 7.3 / 5.5 / 4.2 / 4.1% | | 5.5-9 / 4-7 / 3-5.5 / 3-5.5% |
| Pull-up attempts | 22.28 | 9.85 | 18 to 26 |
| Catch-and-shoot attempts | 27.60 | 31.45 | 25 to 30.5 |
| Drives | 47.76 | 44.94 | 43 to 52.5 |
| Post touches | 4.36 | | 3.5 to 5.2 |
| Paint touches | 21.96 | | 18 to 26 |
| Offensive fouls, all / charges | 1.47 / 0.35 | 1.40 / 1.40 | 1.2 to 1.8 / 0.2 to 0.6 |
| Front-court touches, whole game | 212.12 | | 200 to 224 |

**Still required:** every S4.3 and S4.4 gate row, with its bands unchanged. They are in `measure-touch-baseline.ts`.

**Reported, not gated,** because the source is one old season or a loose definition: screens per half-court possession (1.05 in 2015-16), share switched (10.4% then, likely higher now), help within 3 seconds of a screen (47.9%), and screen assists (8.05).

Tune on seed 2026. You may change constants added here and earlier touch-loop constants tagged **[design]**. Apart from what this prompt says to remove or replace, never change another **[measured]** constant, any other existing constant, a target or a tolerance. Record each round: what changed, why, and what moved. After at most about ten rounds, run seeds 7, 42 and 123 once without further changes. If the gate still fails, stop and report which numbers conflict. Tag every new constant [measured] with its source, or [design] with a sane range.

**Halfway check.** Finish Parts B, C and D and measure before starting E. If the S4.3 and S4.4 rows have broken badly, or the transition and rebound rows are nowhere near, stop and report there. Adding screens on top would hide the cause.

**Stop and explain, rather than tune around it,** if points per game leave 105 to 130, average margin passes 18, or shot attempts rise by more than 4 per team-game.

**Expected misses, to report and not fix here:** usage spread, mismatch hunting, crashing the glass against getting back, quick attacks after a made basket (1.1 shots within 7 seconds against 0.4), last-shot tactics and the gap between good and bad teams (S4.6); final zone percentages, the share of late shots and scoring level (S4.7).

## Sample games

Print the full first quarter, with every touch, of LAL at BOS seed 101, OKC at DEN seed 102, CHA at DET seed 103 and SAS at POR seed 104, the same four as S4.4. Do not swap them. `print-game.ts` must name the screener, the defense's answer, the roll or pop, handoffs, cuts, post-ups, putbacks and loose-ball fouls in plain words, and show each step of a fast break.

Read them yourself first and list what does not look like basketball. Look for guards screening for centers, big men running handoffs to nobody, post-ups by players who never post up, breaks where all five defenders are already back, and possessions with three screens and no result. Save them outside the repository and hand them over with the report.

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
- `AGENTS.md`: the four edits in Part D, nothing else.
- `README.md` is updated at S4.8, not here. `docs/prompts/README.md` already lists this prompt.

## Pull request

Commit in this order: reference counts, rebounds and free throws, second chances, transition (with the `AGENTS.md` wording), screens and handoffs, post-ups and cuts, decisions, tests, tuning, docs. The body leads with the gate table, then four sample possessions with step numbers and clocks (a break, a pick-and-roll, a post-up, a putback), the profile before and after, and every miss.

## Out of scope

Usage and spacing tuning, hunting a weak defender with screens, late-game tactics, crashing against getting back (S4.6); full calibration (S4.7); the play-by-play viewer (S4.8). No new ratings, no new saved player fields, no court coordinates, no different defensive settings per team, no defensive three seconds, and no user-called plays.

## Stop and surface

Stop and report, without working around it, if:

- a fifth `AGENTS.md` exception seems necessary, or wording beyond the four edits
- a mechanic needs a new rating or a new saved player field
- free-throw rebounds or loose-ball fouls cannot fit the event contract without weakening a test
- the play mix can only be reached by adding a bonus to a shot percentage
- speed cannot be brought under 50 ms per game
- the sample games do not read like basketball

## Report back

Lead with whether the gate passed on all four seeds. Then the four sample quarters with your own list of what looks wrong, whether the rim-share prediction held, the design choices you made and why, the misses and who owns them, the tuning log, speed, and every check with its result.
