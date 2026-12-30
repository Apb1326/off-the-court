# S4.5a — rebounds, second chances and fast breaks

You are working in the Off the Court repository, a deterministic NBA simulation engine. The half court is played touch by touch, and since S4.4 defenders help, steal, block and foul by name. But fast breaks still run on the old chain, rebounds ignore where the shot came from, and nobody ever goes straight back up with one.

This is the first half of S4.5. It makes rebounds, second chances and fast breaks happen, and puts on record the reference counts both halves need. S4.5b adds screens, handoffs, post-ups and cuts after the maintainer has reviewed this one. Do not start them here. Calibration stays broken on this branch until S4.7. Your job is sound mechanics that land near the gate in Part F, and an honest report of the rest.

## Read first

1. `AGENTS.md` in full, then `CLAUDE.md` for the environment (`node` is not on PATH by default).
2. `docs/TOUCH_ENGINE_PLAN.md`: the design, the four approved exceptions, and the table of stand-ins. Every row owned by S4.5a is work for this unit.
3. `docs/TOUCH_TARGETS.md`: definitions, targets and tiers.
4. `docs/PROJECT_STATUS.md`: S4.4 must be merged into `touch-engine` and S4.5a the next unit. If not, stop.
5. All of `src/engine/touch/`, then `possession.ts`, `transition-chain.ts`, `rebound.ts`, `shot.ts`, `shot-outcome.ts`, `foul-outcome.ts`, `defense.ts`, `turnover.ts`, `play-types.ts`, `spacing.ts`, `clock.ts`, `game-state.ts`, `index.ts`, `constants.ts` and `src/models/game.ts`.
6. `scripts/test-touch-loop.ts`, `test-event-stream.ts`, `measure-touch-baseline.ts` with `touch-tally.ts`, `print-game.ts`, `profile-engine.ts` (how it reads `type`), and every script that imports something you will delete.

`data/` is gitignored and exists only on this machine. If something is missing, stop and report it. Never commit or regenerate anything under it. `npm run calibrate` rewrites `data/history/benchmarks.json`: back it up first and restore it after every run.

## Branches

Work on `feat/s4-5a-rebounds-transition`, cut from `origin/touch-engine` after fetching: the local `touch-engine` may be far behind. This prompt must already be merged there. Open one pull request into **`touch-engine`**, never `main`, and do not merge it. Run everything from the main checkout, because `profile` and `calibrate` print the folder path and their hashes change elsewhere.

## Before changing the engine

Save the output of every script under Verification and the four sample quarters, plus `measure-touch-baseline.ts` on seeds 2026, 7, 42 and 123. Confirm:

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
| Loose-ball fouls | 1.24 | none |

Synergy puts 19.7% of NBA plays in transition. The full table of play types is in the S4.5b prompt; Part A here records it.

Two things follow.

- **Defensive rebounds look right for the wrong reason.** The total is close (32.3 against 32.8) because defenders win too many missed shots, while free-throw rebounds do not exist. Fix both together or the total will break.
- **Offenses will get about two more second chances per game.** Scoring is already high (121.7 against 114.5) and will probably rise further, from these and from better shots. S4.7 owns the level. Report how much each part added.

**What the data cannot tell you.** No free source shows how players choose between crashing the glass and getting back. Mark such constants **[design]**. Never call them measured.

## Part A — put the reference counts on record (first commit)

Do this once, for both halves.

Add the figures above, and the S4.5b prompt's tables, to `scripts/derive-touch-targets.ts` as INFORMATIONAL rows, by season and pooled, and regenerate `docs/TOUCH_TARGETS.md`. Also add rebounds by position for each kind of miss, post-touch results (shot, pass, turnover, foul), and paint-touch results. State every definition, including:

- **Live rebound:** leave out team rebounds with 0.5 seconds or less left in a period. They are bookkeeping.
- **After a rebound or steal:** seconds on the game clock from that row to the shot. Play-by-play clocks are whole seconds until the last minute, so a one-second band is not reliable.
- **Blocked** shots are their own group and are left out of the distance groups.
- **Play:** ends at a shot, a turnover or a trip to the line. An offensive rebound starts a new play. The engine must be counted the same way, not by possession. The Synergy shares leave out putbacks, so leave them out of the engine's shares too.

No existing value, tier or tolerance may change. If your counts differ from the tables by more than 0.1, or one point on a percentage, stop and report before building on them.

## Part B — rebounds (build this first; everything else feeds it)

`resolveRebound` compares the two lineups' summed rebounding and then picks a name. Replace it with one contest among the ten players on the floor, so that who gets the ball and which team gets it are the same event.

- Each player's chance comes from `rebounding`, `athleticism` and size, and from where the play left them. Someone who drove, caught it in the paint or helped at the rim is close. Build this so that S4.5b can add players who posted up, rolled or cut. A shooter in the corner is not. The defense starts inside position. Never add up ratings to value a lineup; one weight per player, one draw.
- Offense and defense need **separate** weights. Now both use the same ones, so the best offensive rebounders are too weak (3.7 per 36 against 4.8 for the top 15), centers take too many defensive boards (9.2 against 8.0) and point guards too few (2.4 against 3.8).
- The kind of miss matters: short misses and blocks favor the offense, and long misses off threes fall to guards more often. Use the shot's zone, whether it was blocked, and the same positions as above.
- **Helping has a price.** When a big leaves to contest, their own man is free to rebound. This should follow from positions, not from a special bonus.
- Team rebounds (the ball goes out of bounds) need their own chance for each side. Blocked shots go out to the offense often.
- **Missed last free throws are live.** Add a rebound after them, from shooting fouls, and-ones and penalty fouls, but not from any foul where the offense keeps the ball. `shot-outcome.ts`, `foul-outcome.ts` and `possession.ts` each end the possession at the line today, so all three need it. An offensive rebound keeps the possession and gives a 14-second clock. Put the rebound on the event that holds the free throws. The event contract allows one only on a missed shot now, so extend it, `recordEventStats` and the tests together. A defensive rebound of a free throw may start a break, but rarely: give it its own chance, not the one a missed shot has. If no time is left there is no rebound.
- **A sixth foul must still take the player off.** Today every free-throw trip ends in a dead ball, and that is when a fouled-out player leaves. With a live rebound play goes on, and they could rebound or commit a seventh foul. So when the last free throw misses and that foul was the fouler's sixth, replace them before the rebound is contested, through the same code the game loop uses (bench, minutes, plus-minus). `possession.ts` cannot see the bench, so have the game loop hand it one callback for this. Count the foul once. Contest the rebound with the updated five. If nobody is available they stay on, as now. This covers shooting, penalty and intentional fouls. Rotation changes still wait for the next dead ball; report how much that moves starters' minutes.
- **Loose-ball fouls** move here. S4.4 counted them among its fouls away from the ball. About 1.1 of the 1.24 happen while a miss is in the air: 0.66 by the defense and 0.44 by the offense. The rebound is then a team rebound for the fouled side, and it is already part of the 2.77 above, so do not add it on top. The foul counts on the player and the team. In the penalty the fouled player shoots two, for either side.
- **How to emit that foul.** The miss is already a terminal event, and `test-event-stream.ts` allows one per engine call. So leave the foul pending on `GameState` and let the next call emit it before anything else, with no time passing. If the defense fouled, that call continues the same possession. If the offense fouled, it is the first event of the other team's possession, which then starts in the backcourt, so every event still belongs to the team with the ball. Drop it if the period has ended.
- **No substitutions in between.** The team rebound is a dead ball, so the game loop would substitute before that next call, and the fouler or the free-throw shooter could already be on the bench. While a foul is pending, skip the substitution check. It runs once the foul has been emitted.
- Lower the off-ball foul rate from S4.4 by the volume you move.
- **Decisions use the same odds.** `court.ts` prices the second chance after every miss with `BASE_OFFENSIVE_REBOUND_RATE`. Replace that with the offense's real share for these ten players and this kind of miss, from the function that resolves the rebound, with blocks priced apart from other misses. Use odds, never a roll, and keep them cached. Free-throw rebounds are rare enough to leave out of these values; say so in the comment. Then delete the old constant and `TEAM_REBOUND_RATE`.
- Rebounds may draw as many rolls as they need, since they end the action, but the number must not depend on who wins.

## Part C — after an offensive rebound

- The rebounder has the ball in the paint and usually goes straight back up. Give that its own quick action, `putback`, with the shot time, zone and contest it deserves: a crowd is around the rim, so accuracy should be near 54% within three seconds, not today's 68%.
- Otherwise they pass out, often to an open three, because the defense has collapsed. About a quarter of quick second shots are threes.
- The defense is out of place for a moment, then recovers as it does after help. Assignments survive the rebound, as they do now.
- A putback is not assisted. A kick-out three is, under the usual rule.
- Remove the `putback` entry's 10 points in `PLAY_TYPE_EFFICIENCY_MOD` (set it to 0) in the commit that adds the action, before you tune its accuracy.

## Part D — transition, touch by touch

Delete `transition-chain.ts` and play fast breaks in the touch loop.

- A break starts where the ball was won. A steal near half court can be a layup in three seconds. A rebound has to travel. Use the existing start position in `state.touch`.
- `checkTransitionOpportunity` still decides whether a team runs. Its rate is re-measured once, below.
- The defense is not set: the ball handler starts with an advantage that fades quickly, and defenders sometimes pick up whoever is nearest instead of their own man. There are no court coordinates, so this is a chance based on where the ball was won, tagged [design]. Changes of man go through `switchMen` and last for the possession.
- The players can push it, throw it ahead, attack, pull up for three, or stop. If nothing comes within about seven seconds of the start, the possession **flows into the half court** with the same clock. It does not get a new set, a new shot clock or a second transition roll. From then on its plays are labelled by the table in Part E, but the possession still counts as one that began as a break.
- Turnovers, steals, blocks and fouls use the same functions as the half court, with the odds that running brings. The up-front transition foul roll and the chain's own turnover check go away.
- Remove the `transition` entry's 6 points in `PLAY_TYPE_EFFICIENCY_MOD` (set it to 0) in the same commit, before you tune anything. Leave the other entries to S4.5b. Until then `TOUCH_CONTEST_SHIFT` stays as it is; record the average effect of the two entries you removed, for twos and for threes, so S4.5b can count it.
- Usage still applies. The primary player is a preference here, not a script.
- Passes get real catch times, so assists follow the 2.5-second rule everywhere. Passes, touches and pass times in transition now count in every tally.

**Re-measure the fast-break rate once.** `TRANSITION_ELIGIBLE_RATE` turns a player's transition share into a chance to run, given a steal or a live rebound. Its comment says to re-measure it when those change, and Part B changes them. Breaks that flow into the half court also stop counting as transition plays, which none do today. Transition is about a fifth of plays now with no flow at all, so losing one break in five would put it near or under the bottom of the gate.

- Do it after this part works and before tuning, on 1,200 games of seed 2026. Set it so that transition plays, as Part E counts them, are the same share of all plays as the lineups' average `transitionFreq`. Record the old and new values, and rewrite the comment to say what it now measures.
- It is not a tuning knob: no second change. The transition-share row of the gate then checks this arithmetic, not the mechanics. Points per play, turnovers and shot timing are the real tests.
- `shared-lineup-model.ts` uses it too. If `validate-lineups.ts --check` fails because of it, stop and report. Do not regenerate that report.

Delete everything only the chain used: its constants, `checkTurnover` and `shouldDoubleTeam` with it, the `doubleTeamed` and `advantageBonus` shot terms, and the old block and contest path if nothing else calls it. Check scripts as well as `src/`. Keep `SPACING_ADVANTAGE_COEF`, `SHOT_CLOCK_RUSH_PENALTY`, `DOUBLE_TEAM_PASS_PROB`, `TRANSITION_ELIGIBLE_RATE`, `matchupWeights` and the generated S3.b1 defender table, which are used elsewhere. Keep `selectDefender` too: the engine will no longer call it, but `test-s3b1-defender-assignment.ts` and `test-defense-ab.ts` do, and S4.6 decides what replaces it.

**`AGENTS.md` wording, approved with this prompt.** Only these sentences change, because they describe the code being deleted:

- In "Possession engine": delete the sentence that begins "The old chain, with its ceiling of `MAX_EXTRA_PASSES`".
- "Quality is keyed to advantage state": replace "The bonus has diminishing returns (`ADVANTAGE_BONUS_DIMINISH`) and a hard ceiling (`ADVANTAGE_BONUS_CEIL`)." with "An advantage makes the shot more open, and openness has a hard ceiling: an open shot is the best a pass can create." This is already how the half court works since S4.4.
- "One assist source": delete the parenthesis about the transition chain.
- "What not to do": delete "Don't extend the transition chain past `MAX_EXTRA_PASSES`."
- "Shot math is additive and clamped": delete "double-team," and "advantage," from the list of terms. Both now act through openness. "play-type" stays until S4.5b.

Anything else in `AGENTS.md` that seems to need changing is a stop.

## Part E — what counts as a play

This table is fixed now, for both halves of S4.5, so that the play mix cannot be reached by relabelling.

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

In this unit there are no screens, handoffs, post-ups or cuts yet, so only `transition`, `putback`, `spot_up` and `isolation` can be told apart. Put those labels on the events that end a play in a possession that began as a break, and on every putback. Mark miscellaneous plays in every possession. Everywhere else `type` stays the set until S4.5b. On step events it is always the set, so a possession that began as a break is known by its step events. If a break ends before any step, its last event is still `transition`.

**Decisions.** Remove no first-decision multiplier here, and leave `TOUCH_PAINT_CATCH_MULT` and `TOUCH_CONTINUE_VALUE` alone; S4.5b owns them. `weighOptions` prices going back up and every fast-break option with the same odds that resolve them, never with a roll already drawn. Draw the same number of rolls for every decision, in the half court or on a break; raise `ROLLS_PER_DECISION` if you need more.

**Speed.** The engine takes about 20 ms per game and the budget is 50. Report the new number.

## Events and tests

Add to `scripts/test-touch-loop.ts`, keeping its run under about a minute:

1. A rebound goes to a player on the floor, and the team that gets the ball is that player's team.
2. With the shooters held equal, a better offensive rebounder gets more boards, and gets still more when their defender has left to help.
3. The offense wins a larger share of short misses and blocks than of threes.
4. Every missed last free throw has a rebound unless no time is left, and no other free throw does.
5. Every loose-ball fouler is on the floor and on the side that lost the rebound, penalty free throws go to the fouled player, who is also on the floor, and nobody is substituted between the miss and the foul.
6. A player who commits a sixth foul never gets the rebound of the free throws it gave, and never appears in a later event, unless no replacement was available.
7. A putback is shot by the rebounder with no pass in between.
8. A break starts from a steal or a rebound, keeps one clock as it becomes a half-court possession, and never takes a second transition roll.
9. Assignments change only through `switchMen`: after help or a scramble in transition. They reset on the next possession.
10. A pass to a player who scores in transition is an assist under the usual rule.
11. The number of rolls per decision is constant across the half court and breaks.
12. Labels follow Part E, checked by an independent count from the event stream.

Update `test-event-stream.ts` for the new events and fields. The rule that box scores can be rebuilt from the stream must not be weakened. Break rules 1, 4, 5, 6, 8 and 9 on purpose, one at a time, show that a test fails each time, and restore the code.

Extend `measure-touch-baseline.ts` with the Part F rows, the rebound, second-chance, free-throw, foul and transition rows from Part A, rebounds by position and kind of miss, plays by label with points per play, and transition against half court. Count a break by how the possession began, as Part E says. Use the definitions in `docs/TOUCH_TARGETS.md` exactly, and print coverage where the engine cannot match one.

## Part F — the gate, then limited tuning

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
| Share of plays, transition | 19.7% | about 20% | 17% to 22% |
| Front-court touches, whole game | 212.12 | | 200 to 224 |

**Still required:** every S4.3 and S4.4 gate row, with its bands unchanged. They are in `measure-touch-baseline.ts`.

**Changing constants.** You may change constants added here and earlier touch-loop constants tagged **[design]**. Apart from what this prompt says to remove, replace or re-measure, never change a **[measured]** constant, any other existing constant, a target or a tolerance. Tune on seed 2026. Record each round: what changed, why, and what moved. After at most about ten rounds, run seeds 7, 42 and 123 once without further changes. If the gate still fails, stop and report which numbers conflict. Tag every new constant [measured] with its source, or [design] with a sane range.

**Stop and explain, rather than tune around it,** if points per game leave 105 to 130, average margin passes 18, or shot attempts rise by more than 4 per team-game.

**Expected misses, to report and not fix here:** the play mix, pull-ups, charges against other offensive fouls, and the shot mix (S4.5b); usage spread, crashing the glass against getting back, quick attacks after a made basket (1.1 shots within 7 seconds against 0.4), last-shot tactics and the gap between good and bad teams (S4.6); final zone percentages, the share of late shots and scoring level (S4.7).

## Sample games

Print the full first quarter, with every touch, of LAL at BOS seed 101, OKC at DEN seed 102, CHA at DET seed 103 and SAS at POR seed 104, the same four as S4.4. Do not swap them. `print-game.ts` must describe putbacks, free-throw rebounds and loose-ball fouls in plain words, and show each step of a fast break.

Read them yourself first and list what does not look like basketball. Look for breaks where all five defenders are already back, breaks that never seem to end, guards winning rebounds in a crowd of big men, and putbacks by players who were nowhere near the rim. Save them outside the repository and hand them over with the report.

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

- `docs/PROJECT_STATUS.md`: results, new hashes marked branch-only, profile misses with owners, S4.5b as the next unit after the maintainer's review.
- `docs/TOUCH_ENGINE_PLAN.md`: remove the stand-ins this unit replaced and add any new ones with their owner.
- `AGENTS.md`: the five edits in Part D, nothing else.
- `README.md` is updated at S4.8, not here. `docs/prompts/README.md` already lists this prompt.

## Pull request

Commit in this order: reference counts, rebounds and free throws, second chances, transition (with the `AGENTS.md` wording), the fast-break rate, tests, tuning, docs. The body leads with the gate table, then three sample possessions with step numbers and clocks (a break, a break that becomes a half-court possession, a putback), the profile before and after, and every miss.

## Out of scope

Screens, handoffs, post-ups, cuts and the half-court play mix (S4.5b); usage and spacing tuning, late-game tactics, crashing against getting back (S4.6); full calibration (S4.7); the play-by-play viewer (S4.8). No new ratings, no new saved player fields, no court coordinates, no different defensive settings per team, and no user-called plays.

## Stop and surface

Stop and report, without working around it, if:

- a fifth exception in `docs/TOUCH_ENGINE_PLAN.md` seems necessary, or `AGENTS.md` wording beyond the five edits
- a mechanic needs a new rating or a new saved player field
- free-throw rebounds, loose-ball fouls or the sixth-foul replacement cannot fit the event contract without weakening a test
- a gate row can only be reached by adding a bonus to a shot percentage, changing the label table or moving the fast-break rate again
- speed cannot be brought under 50 ms per game
- the sample games do not read like basketball

## Report back

Lead with whether the gate passed on all four seeds. Then the four sample quarters with your own list of what looks wrong, how much scoring each part added, the design choices you made and why, the misses and who owns them, the tuning log, speed, and every check with its result.
