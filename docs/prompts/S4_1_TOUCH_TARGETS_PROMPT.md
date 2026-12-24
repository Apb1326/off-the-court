# S4.1 — touch-level and player-level targets

You are working in the Off the Court repository, a deterministic NBA simulation engine. The project is replacing its possession engine with one that simulates every touch. Before anything is built, this unit fixes what "realistic" means at the touch level: which numbers the new engine must hit, how each is counted, and how much error is allowed.

**This unit changes no engine behavior.** Do not edit anything under `src/engine/`, `src/ratings/` or `src/franchise/`, any existing target or tolerance, or `AGENTS.md`. The profile and calibrate outputs must stay byte-identical.

## Read first

1. `AGENTS.md` in full, then `CLAUDE.md` for the environment (`node` is not on PATH by default).
2. `docs/TOUCH_ENGINE_PLAN.md`: the S4 contract. If it is missing, S4.0 has not merged; stop.
3. `docs/PROJECT_STATUS.md` and `docs/ROADMAP.md` §4.4 and §9.
4. `scripts/derive-league-targets.ts` and `docs/LEAGUE_TARGETS.md`: the pattern to follow for pooling, tolerance bands, tiers, provenance and `--check`.
5. `pipeline/README.md`, `pipeline/lib/endpoints.py`, `pipeline/normalize.py`, `src/data/nba/types.ts`, `src/data/nba/load.ts`, `scripts/validate-nba-data.ts`.
6. `src/engine/index.ts`, `src/engine/possession.ts`, `src/models/game.ts` and `scripts/profile-engine.ts`, to see what the current engine can report.

## Preconditions

- `data/nba/raw/{2023-24,2024-25,2025-26}/pt_shots` holds 90 files per season, and `pt_passes` holds one file per player in that season's `box_advanced` Base/Totals file. `data/nba/raw/_failures.json` does not exist.
- `data/external/` holds the two 2015-16 packages that `pipeline/fetch_event_data.py` installs.
- `data/` is gitignored and exists only on this machine. If anything is missing, **stop and report it**. Never regenerate, hand-edit or delete data to get past a check.

Capture these before changing anything, with `--silent`:

- `npm run profile`: `4d57f971ce39a8c6ef944828c710f31608223bfcb1f6319c6d0daee974a6c368`
- `npm run calibrate`: `e19d83d8c1dc9c708f66b195fb76a453872ff99953a1aca56c139f047ced8087`

## Part A — normalize the two new sources

Add two contracts, following the existing builders:

- `shot_context/<season>.json` from `pt_shots`: one row per player, with FGM, FGA, 2PT and 3PT makes and attempts for the unfiltered total, every single bucket, and every defender-distance cross.
- `pass_pairs/<season>.json` from `pt_passes`: one row per (team, passer, receiver), with passes, assists and resulting shots. Use the passes-made side as the source, and check it against the passes-received side.

Add the TypeScript types, loaders and `validate-nba-data` checks. Remove both groups from `UNNORMALIZED_GROUPS`, extend the completeness checks to cover them, and move them into `default.json` so one manifest describes the full harvest.

**Protect the existing contracts.** `normalize.py` rewrites every contract and prunes files it did not write. Copy `data/nba/normalized/` to a temporary folder outside the repository first. Afterwards, every pre-existing contract file must be byte-identical. Only `manifest.json` may differ, and only in `generated_at` and the two new entries. If anything else differs, restore the copy and stop. The change is additive, so keep `schema_version` 3; if a reader rejects that, stop and explain.

## Part B — define what is being counted

NBA tracking and the engine must count the same thing before a number can be a target. Write one definition per measure, covering:

- **Touch.** NBA totals include backcourt touches, rebounds and inbounds catches. State which engine events will count.
- **Pass.** NBA counts include backcourt and non-advancing passes. State whether handoffs count.
- **Half court versus whole game.** S4.3 simulates the half court only, so it needs half-court figures. Derive the half-court share from the 2015-16 event tables and apply it to current totals, labelled as an assumption.
- **Drive, catch-and-shoot, pull-up, potential assist.** Use the NBA definitions, and state the engine rule that matches each.
- **Assist.** The approved rule credits the last passer when the shooter scores right after the catch or within a quick move. Use the 2015-16 passes joined to credited assists to choose the cutoff: tabulate, by seconds and dribbles between catch and release, how often a made shot was credited. Recommend one rule and report how many credited assists it misses and how many uncredited makes it wrongly includes.

Where no honest mapping exists, the measure is INFORMATIONAL. Do not force one.

## Part C — derive the targets

Create `scripts/derive-touch-targets.ts`, which writes `docs/TOUCH_TARGETS.md` and supports `--check`. Same discipline as `derive-league-targets.ts`: pure function of the data, no RNG, no timestamps, sorted iteration, rates from summed counts, and provenance on every value. The generated report holds measurements and provenance only, no status or interpretation.

Pool 2023-24 to 2025-26 and show each season separately. Cover:

1. **Volume per team-game:** touches, front-court touches, passes, seconds and dribbles per touch, drives and their shots, passes, turnovers and fouls, catch-and-shoot and pull-up attempts, paint, post and elbow touches, potential and secondary assists, bad-pass and lost-ball steals.
2. **Shot context:** share of attempts and eFG% by defender distance, touch time, dribbles and shot clock, and by defender distance crossed with dribbles.
3. **Player-level spread:** per-36 steals, blocks, offensive and defensive rebounds and assists for the top 15 players and by position; the team leader's share of team steals; the top scorer's share of team points; the correlation of usage with attempts per minute; the share of a passer's passes that go to their most frequent receiver. State the minimum-minutes filter once and use it everywhere.
4. **Made baskets with a foul,** from play-by-play.
5. **Possession shape, 2015-16 only:** the share of half-court possessions by number of passes, how a touch ends (pass, shot, turnover) by touch number, time from ball-screen contact to help, and the switch rate.

### Limits that must be stated in the report

- 2023-24 `pt_shots` covers about 98.8% of box-score attempts. Use shares from it, never raw counts.
- In 2024-25 and 2025-26, crossed buckets sum to slightly less than the single bucket, by up to about 5% for shot clock. Do not build a target on defender distance crossed with shot clock.
- "ShotClock Off" returns no rows, so shot-clock shares use covered attempts as the denominator.
- The 2015-16 detector finds about 8% fewer passes and about 12% more touches than official counts. Missed passes inflate the zero-pass share and leave many touches ending in "none". Report the raw shape and its sensitivity to this.
- Help events are weak: the dataset's authors confirmed 12 of 48 on video. Order and relative timing only. Never a rate target.
- League switch rates have risen sharply since 2015-16. The old rate is context, not a target.

## Part D — tiers and tolerances, fixed now

Assign every measure one tier **before** measuring the engine, and record that order in the commit history: commit tiers and tolerances first, engine measurements second.

- **ENFORCED:** the S4.7 profile must pass it. Requires a matching definition and data from current seasons.
- **VALIDATION:** never tuned toward, reported at S4.7 as a check that the engine is right for the right reasons. Put at least six measures here, including at least one from shot context, one from passing and one from player-level spread.
- **INFORMATIONAL:** logged only. All 2015-16 measures belong here.

The tolerance is max(largest single-season deviation from the pooled value, a documented floor). Size each floor above simulation noise. Keep ENFORCED additions few, about 12 or fewer. Do not add any of them to `scripts/profile-engine.ts` in this unit: the current engine cannot emit touches, and its profile must not change.

## Part E — measure the current engine

Create `scripts/measure-touch-baseline.ts`. It runs the same game sample as the profile on the active pool and reports every player-level measure in Part C next to its target, plus today's passes per shot possession. Mark measures the current engine cannot emit as "not emitted". Run it on seeds 2026, 7, 42 and 123.

This replaces figures from an unarchived scratch script that `docs/PROJECT_STATUS.md` quotes, such as top-15 steals of 7.45 per 36 against 2.32. Report whether they reproduce. If they do not, correct the status file and explain the difference.

## Verification

Run independent checks at the same time where they do not share output files.

```sh
npm run typecheck
npm run validate-nba-data
npm run build-league -- --check
node --import tsx scripts/derive-league-targets.ts --check
node --import tsx scripts/derive-s3b1-matchups.ts --check
node --import tsx scripts/derive-s3b2-defender-influence.ts --check
node --import tsx scripts/derive-s3c1-shooting-fouls.ts --check
node --import tsx scripts/validate-lineups.ts --check
node --import tsx scripts/derive-touch-targets.ts --check
npm run profile --silent
npm run calibrate --silent
node --import tsx scripts/test-determinism.ts
node --import tsx scripts/test-spacing-ab.ts
node --import tsx scripts/test-defense-ab.ts
git diff --check
```

Confirm each script's `--check` flag in its source before relying on it. Profile and calibrate must match the hashes above. Run `normalize.py` twice and show that the second run changes nothing. Run the baseline script twice on one seed and show identical output.

## Documentation

- `docs/PROJECT_STATUS.md`: results, hashes, the new report's SHA-256, and S4.2 as the next unit.
- `docs/TOUCH_ENGINE_PLAN.md`: replace the planning figures with a pointer to `docs/TOUCH_TARGETS.md`, and correct the claim that openness and pass order are unavailable.
- `CLAUDE.md`: list the generated report. `docs/prompts/README.md`: index this prompt. `pipeline/README.md`: the new contracts.

Never commit anything under `data/`. The repository is public, and the 2015-16 tables were shared for research only.

## Out of scope

Any engine change, new events in the play-by-play (S4.2), edits to the profile's targets, new player ratings, and new downloads.

## Stop and surface

Stop and report, without working around it, if:

- a pre-existing contract or generated report changes
- either hash changes
- a definition cannot be matched honestly but the measure seems essential
- the assist cutoff cannot separate credited from uncredited makes well enough to recommend a rule
- a target would need a new persisted player field to be reachable

## Report back

Lead with the ENFORCED list: each measure, its target, its tolerance and where the current engine stands. Then the assist rule and its error rates, the VALIDATION list, anything that did not reproduce, and every check with its result.
