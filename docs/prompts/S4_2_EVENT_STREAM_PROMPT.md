# S4.2 — record every pass in the play-by-play

You are working in the Off the Court repository, a deterministic NBA simulation engine. The project is replacing its possession engine with one that simulates every touch. Today each possession writes one event, so the passes inside it are simulated and then lost. This unit makes the event stream able to hold many events per possession and writes today's passes into it.

**This unit records more. It must not change what happens.** Every score, box score, terminal event and random draw stays exactly as it is now.

## Read first

1. `AGENTS.md` in full, then `CLAUDE.md` for the environment (`node` is not on PATH by default).
2. `docs/TOUCH_ENGINE_PLAN.md`: the S4 contract, including the notes for later phases. `docs/PROJECT_STATUS.md` must name S4.2 as the next unit. If either is not so, stop.
3. `src/models/game.ts`, `src/engine/possession.ts`, `src/engine/index.ts`, `src/engine/turnover.ts`, `src/engine/clock.ts`.
4. `scripts/measure-touch-baseline.ts`, `scripts/test-determinism.ts`, `scripts/test-foul-out.ts`.

Work on a new branch from `main` named `feat/s4-2-event-stream`. This unit merges to `main`, so `AGENTS.md` applies as written: keep `MAX_EXTRA_PASSES`, the single game RNG stream and the current assist rule. The approved S4 exceptions start at S4.3.

`data/` is gitignored and exists only on this machine. If something is missing, stop and report it. Never regenerate, edit or commit it. One exception: `npm run calibrate` rewrites `data/history/benchmarks.json` with a new timestamp every time. That is expected. Do not run two copies of it at once.

## How it works now

- `simulatePossession` runs the pass chain, then appends exactly one event through `updateState`. A pass thrown away is that one event; completed passes leave no trace except `passCount` in the `diagShot` observer.
- The loop in `index.ts` reads only the last event. It uses it to update momentum, record stats, call `diag.onEvent` and add to the live foul map.
- Minutes and fatigue are added once per call to `simulatePossession`, not per event.
- One basketball possession can take several calls: an offensive rebound or a non-penalty foul returns `switchPossession: false`, and the same team is simulated again.
- `addScore` writes the new score onto the last event in the stream, so the terminal event must always be appended last.

## Before changing anything

Capture these on untouched `main`:

1. `npm run profile --silent`: SHA-256 `4d57f971ce39a8c6ef944828c710f31608223bfcb1f6319c6d0daee974a6c368`
2. `npm run calibrate --silent`: SHA-256 `e19d83d8c1dc9c708f66b195fb76a453872ff99953a1aca56c139f047ced8087`
   Both outputs print the folder path of the player pool, so these hashes hold only when run from the main checkout. In a worktree or copy, only the `pool=` line should differ.
3. **A full before-record.** Write a temporary script, never committed, that plays the profile's full schedule on seeds 2026 and 7, plus at least 20 games with `inGameExits` set. For each game, hash the result, the box score, the event stream, the `onPossession` momentum trace, the `onDeadBall` trace, the `onShot` trace and the `onEvent` trace. Save the hashes outside the repository. Also record the median milliseconds per game.
4. The output of every script listed under Verification.

## Part A — the event contract

Extend `PlayByPlayEvent` in `src/models/game.ts`:

- `possessionNumber: number`. Starts at 1 and goes up when the ball changes teams or a new period starts, once if both happen together. It does **not** go up after an offensive rebound or a non-penalty foul, because the same team still has the ball.
- `stepNumber: number`. Starts at 1 in each possession and goes up by one per event. It carries on across an offensive rebound or a non-penalty foul.
- `outcome` gains `'pass'`: this step ended with a completed pass. The passer is `primaryPlayerId`.
- `receiverPlayerId?: string`, set only on pass events.
- `stealCause?: 'bad_pass' | 'lost_ball'`, set on exactly the events that have `stealPlayerId`. A stolen pass in the chain is `bad_pass`. A steal from `checkTurnover` is `lost_ball`, because that code models the best defender stripping the ball handler.

Leave `TurnoverType`, `turnoverType` values and every existing description unchanged. Do not reuse `secondaryPlayerId`; it has no defined meaning.

Keep the counters in `GameState`. `stepNumber` must be assigned in one place, so no event can be written without one.

## Part B — write the passes

In `simulatePossession`, remember each completed pass (passer, receiver, and the seconds already drawn for it). Append the pass events immediately before the terminal event, on every path that can follow a completed pass: a later lost pass, a blocked shot, a shooting foul, a make, an and-one and a miss. A lost pass is only the turnover event it already is, never a pass event too.

**No new random draws, and no reordered ones.** Pass events use only values the chain already computed.

**Clock.** Pass events must not advance the game clock. The terminal event keeps its current time. Count back from it: completed pass *k* is thrown at

`max(0, terminalElapsed − sum of the drawn seconds of completed passes k through the last)`

seconds into the call, and its clock is `advanceClock(state.clock, thatValue)`. `terminalElapsed` is `shotElapsed` for a shot, and the elapsed value the lost-pass turnover already uses for a turnover. The lost pass's own drawn seconds are left out, because today's turnover time ignores them. This puts the last pass 2 or 3 seconds before the shot, which is where a pass that led to it belongs. Counting forward from the start of the possession would leave long unexplained gaps before the shot. When little time is left, two passes may share a time.

Each pass event carries the originating play type in `type`, like every other event, the score before the terminal event, and a plain description: `"<First Last> passes to <First Last>"`.

## Part C — the game loop reads every new event

- Remember the stream length before each `simulatePossession` call, then process every event added after it, in order: record stats, call `diag.onEvent`, and add to the live foul map.
- `recordEventStats` gets an explicit `'pass'` case that records nothing. Leave the `addXStats` stubs alone.
- Momentum updates **once per call**, from the terminal event. It decays every time it runs, so running it per event would change every game. Keep it before stat recording, as now.
- Minutes, bench recovery, fatigue, `onPossession` and substitutions stay once per call.
- Update the comment that says each possession emits a single event.

If a call adds no events, process none. Today the loop would count the previous event a second time. That needs an empty lineup, which `forceExits` prevents, so it should not affect any game. If the before-record shows otherwise, stop and report it.

## Part D — check everything that reads the stream

Search `src/` and `scripts/` again for `playByPlay`, `PlayByPlayEvent` and `onEvent`. For each reader, say in the pull request whether pass events affect it. A reader needs a change only if its result would change. Expected so far:

- `profile-engine.ts`, `test-s2c1-r.ts`, `test-spacing-ab.ts`, `derive-s3c1-shooting-fouls.ts`: filter on outcome, zone or free throws. Confirm.
- `diagnose-margin.ts`, `test-coasting.ts`: read running scores. Pass events carry the score before the play, so confirm the end-of-quarter and first-20-point-lead logic still gives the same answer.
- `test-sim.ts`, `test-determinism.ts`, `test-forced-exit-depletion.ts`: print event counts or stream hashes, which will rightly change. Scores and box hashes must not.
- `assist-measurement.ts`: its comment says pass provenance is absent from the stream. Correct it.
- `src/app/api/sim/route.ts`: `playByPlayCount` will go up. Nothing in the app reads it today. Confirm.

**Saved files.** Franchise saves must hold no play-by-play. Prove it by simulating at least 30 days, saving through `SaveStore` on a temporary folder as `test-saves.ts` does, and searching every saved file for `playByPlay` and `stepNumber`. Never use the app's default store for this: it would overwrite the real autosave. Single-game sims are different: `/api/sim` writes the whole game, events included, to `data/seasons/quick-sim/games/`. Keep that behavior, and report the size of one game before and after. Do not run the API route against the real `data/` folder to measure this; serialize a game in memory with `JSON.stringify(game, null, 2)`, the format the app writes. Older files there lack the new fields. Confirm nothing in the app reads them back, and do not migrate or delete them.

**Baseline report.** `scripts/measure-touch-baseline.ts` can now measure bad-pass steals per team-game, one of the 13 ENFORCED targets (4.98). Count events with `stealCause: 'bad_pass'` and show the number. Lost-ball steals (3.05, VALIDATION) can be shown the same way. Expect clear misses: a 300-game check found about 0.4 stolen passes and 7.7 strips per team. That is a true fact about today's engine and is fixed in S4.4. Do not tune anything here. Leave the remaining touch measures as not emitted, because they need holds, drives and catch times.

## Part E — the lasting test

Create `scripts/test-event-stream.ts`. It must finish in under a minute and exit non-zero on failure. Over at least 200 games on the active pool, including some with `inGameExits`, check that:

1. Possession numbers start at 1 and never skip or go backward. Steps run 1, 2, 3 with no gaps in each possession.
2. Each possession has one `possessionTeamId` and stays in one quarter.
3. Quarter and clock never run backward across the whole stream, and no pass is later than the event it leads to. Clocks may stay equal. The shot clock may rise only after an offensive rebound or at a new possession.
4. A pass event has a passer and a different receiver, both on the offense, and no shot, points, foul, rebound, steal, block, assist or turnover fields.
5. Passes connect. After a pass, the receiver is the primary player of the next event in that possession.
6. An assist is always the passer of the event directly before the make. A make directly after a pass always has an assist.
7. The number of pass events before each shot, since the last non-pass event, equals `passCount` from `onShot`.
8. `stealCause` is present exactly when `stealPlayerId` is, and is `bad_pass` exactly when the description says the pass was stolen.
9. Every box-score line equals a fresh, independent count from the event stream: points, field goals, threes, free throws, assists, rebounds, steals, blocks, turnovers and fouls. One known exception exists on `main`: `buildTeamBoxScore` drops any player whose minutes round to 0.0, even if they scored. It happened twice in 2,580 games. A dropped line carries no minutes, so a missing line alone does not prove it is this bug. Use fixed matchups and seeds, list the exact dropped lines expected (game, seed and player, found on untouched `main`), and fail on any other missing line. The list may be empty, because the case is rare. Report each case by name and count, and do not fix it here, because fixing it changes box scores.
10. `onEvent` fires once per event, in stream order. `onPossession` fires once per event that is not a pass.
11. The same seed gives an identical stream twice.

Prove the test can fail: temporarily break the pass order and the step counter, show it catches both, and restore the code. Rule 5 must hold after a lost pass and a shot, but not across an offensive rebound, which starts from a non-pass event.

## The gate

Run the temporary before-record script on the finished code. For every game:

- the result, box score, momentum, dead-ball and shot hashes are identical
- removing pass events, and removing the new fields from the rest, leaves an event stream and `onEvent` trace byte-identical to the before-record

Profile and calibrate must match the two hashes above exactly. Not close: exact. Delete the temporary script before committing.

**Speed.** Report median milliseconds per game before and after on the same machine. It was 1.4 to 1.8 ms on 2026-12-28, and the budget is 10 ms.

**What to expect.** These rules were tried on a throwaway copy before this prompt was approved. All 2,580 games stayed identical, the stream grew from about 239 to 410 events per game, and a saved single game grew from about 127 KB to 213 KB as the app writes it (indented JSON; 91 KB to 153 KB compact). Large differences from those figures mean something is wrong. They do not replace your own checks.

## Verification

Run independent checks at the same time when they do not share output files. Do not overload the machine.

```sh
npm run typecheck
npm run lint
npm run profile --silent
npm run calibrate --silent
node --import tsx scripts/test-event-stream.ts
node --import tsx scripts/test-determinism.ts
node --import tsx scripts/test-spacing-ab.ts
node --import tsx scripts/test-defense-ab.ts
node --import tsx scripts/test-foul-out.ts
node --import tsx scripts/test-coasting.ts
node --import tsx scripts/diagnose-margin.ts
node --import tsx scripts/test-forced-exit-depletion.ts
node --import tsx scripts/test-sim.ts
node --import tsx scripts/test-season.ts
node --import tsx scripts/test-season-monotonic.ts
node --import tsx scripts/test-injuries.ts
node --import tsx scripts/test-saves.ts
node --import tsx scripts/test-save-migration.ts
node --import tsx scripts/test-playoffs.ts
node --import tsx scripts/test-s2c1-r.ts
node --import tsx scripts/test-s3b1-defender-assignment.ts
node --import tsx scripts/test-s3b2-defender-influence.ts
node --import tsx scripts/derive-s3c1-shooting-fouls.ts --check
node --import tsx scripts/derive-touch-targets.ts --check
node --import tsx scripts/validate-lineups.ts --check
node --import tsx scripts/measure-touch-baseline.ts
git diff --check
```

`lint` already reports 4 errors and 85 warnings on `main` (checked 2026-12-28), so it exits non-zero. Compare against `main` and add no new findings. `diagnose-margin.ts` must print the same output before and after.

Two of these already fail on `main` (checked 2026-12-28), for reasons this unit does not touch:

- `test-playoffs.ts`: one check, a stored season hash from an older player pool. It must still print `REGULAR_PROJECTION_SHA256 e072d224311bc939155e91e04be22b2d16092dd2ae7fc34fecb320d811db6556`.
- `test-s2c1-r.ts`: "current save must load". Its test save says version 7 and saves are now version 8.

They must fail in exactly the same way afterward, with the same output. Do not fix them here. Record them in the status file as known failures.

## Documentation

After every check passes:

- `docs/PROJECT_STATUS.md`: results, hashes, the known failures above, and S4.3 as the next unit.
- `README.md`: the event stream holds passes as well as outcomes; add the new test to the script table.
- `docs/PROJECT_STATUS.md` also records the dropped box-score line from Part E as an open bug.
- `CLAUDE.md`: list the new test if it lists the others. `docs/prompts/README.md`: index this prompt.
- `docs/TOUCH_TARGETS.md`: its steal-cause row says "The current event type has no such field", which this unit makes false. The file is generated, so change that sentence in `scripts/derive-touch-targets.ts`, regenerate the report, and confirm it is the only changed line. Record the new SHA-256 in `docs/PROJECT_STATUS.md`, then run `derive-touch-targets.ts --check` again.
- `docs/TOUCH_ENGINE_PLAN.md`: replace the S4.2 note about steal causes with what now exists, and record the stolen-pass and strip counts for S4.4.

Do not edit `AGENTS.md`.

## Pull request

Open one pull request to `main` and do not merge it. Include three sample possessions as readable play-by-play with step numbers and clocks: one with two passes and an assist, one with an offensive rebound that continues the same possession, and one ending in a stolen pass. Take them from real simulated games and give the seed.

## Out of scope

Any change to who passes, shoots, steals or fouls; new event kinds such as drives, holds or screens; separate rebound events; tuning; new targets; a play-by-play viewer; save schema changes; and fixing the failing scripts above.

## Stop and surface

Stop and report, without working around it, if:

- any before-and-after hash differs
- a pass event cannot be written without a new random draw
- a reader of the stream needs a change that alters its result
- a franchise save turns out to contain play-by-play
- a check in Part E fails because of how today's engine behaves, not because of a bug in this change

## Report back

Lead with whether every game stayed identical, and over how many games. Then the three sample possessions, passes per game, the split of steals, speed before and after, the size of a saved single game before and after, and every check with its result.
