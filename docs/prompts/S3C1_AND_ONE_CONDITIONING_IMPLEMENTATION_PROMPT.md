# S3.c1 — shooting-foul conditioning feasibility and identification gate

This is a **read-only feasibility and identification task**. It does not implement
shooting-foul conditioning, does not add or retune a constant, and does not change
simulation behavior.

Its question is narrow: **can the available evidence support a made/missed shooting-foul
conditioning parameterization at all, and at what granularity?** The unit succeeds by
answering that question with measurements — including by answering "no."

No engine implementation is authorized by this document. A later implementation prompt may
be written only if this task reports a viable, evidenced parameterization.

## Read first

- `AGENTS.md` in full — shot math, event-derived stats, determinism, tier discipline, and
  the rule that generated artifacts carry no interpretive status text
- `CLAUDE.md` (environment, docs map, authority levels)
- `docs/ROADMAP.md` §4.3 S3.c1, §9, Appendix A #3/#5/#7/#10/#11/#13
- `docs/PROJECT_STATUS.md` — the partial S3.b2 acceptance and the current byte-identity
  baselines
- `docs/LEAGUE_TARGETS.md` and the and-one derivation in `scripts/derive-league-targets.ts`
- `scripts/profile-engine.ts` — the enforced bands and the INFORMATIONAL and-one row
- `src/data/nba/types.ts` and `src/data/nba/load.ts` — the normalized PBP contract
- `pipeline/normalize.py` — specifically how `shotDistance` / `x` / `y` are populated
- `src/engine/constants.ts`, `shot.ts`, `possession.ts`, and `index.ts` — including the
  event shape: **free throws are fields on `foul` / `and_one` events, not separate FT
  events**

## Preconditions

1. Start from clean `main` with S3.a, S3.b1, and the accepted partial S3.b2 scope landed
   (`S3B2_LONG_MIDRANGE_LEGACY_INTERIOR_WEIGHT = 0`).
2. Reproduce the live activation-context banner and the accepted profile/calibrate stdout
   hashes recorded in Requirement 15 before doing anything else. If either differs, stop
   and report the discrepancy rather than adjusting documentation to an unexplained hash.
3. Confirm the live shot draw order is unchanged: contest draw → block draw (early return)
   → make draw → exactly one shooting-foul draw for an unblocked shot.

---

The requirements below are labeled with literal text. Every cross-reference in this
document names its target by that literal label.

---

### Requirement 1 — this task makes no engine change

It may create exactly these two **new** files:

- `scripts/derive-s3c1-shooting-fouls.ts`
- `docs/S3C1_SHOOTING_FOUL_FEASIBILITY.md`

It may additionally **update** the existing documentation files listed in Requirement 14 —
that is how the disposition required by Requirement 11 and the status text required by
Requirement 13 get recorded. "Exactly two files" governs creation, not the whole diff.

The report must be deterministically generated and byte-checked by `--check`.

No file under `src/` is edited. No constant is added, removed, or retuned.

**Build the script on the existing loaders, not a second data path.** All normalized reads
go through the exported helpers in `src/data/nba/load.ts` (`listSeasons`, `listPbpGameIds`,
`loadPbpGame`, `loadBoxAdvanced`, `loadShotEvents`, …). Do not re-implement path
construction, envelope parsing, or season discovery.

Note that `scripts/derive-league-targets.ts` **exports nothing** — its season aggregation,
box cross-checks, and loose and-one proxy cannot be imported, and Requirement 14 forbids
editing it to add exports. Therefore: re-derive the quantities you need through the shared
loaders, and **mechanically assert** that your re-derived pooled FGM, FTA, and loose and-one
rate match the committed values in `docs/LEAGUE_TARGETS.md` for the same window. A mismatch
is a stop-and-surface, not something to reconcile by adjusting your own derivation. If
closing the gap would require extracting shared logic out of `derive-league-targets.ts`,
stop and surface that as a scope question rather than editing it.

### Requirement 2 — the available normalized PBP does not locate missed-shot shooting fouls

A shooting-foul row has no usable `shotDistance` / `x` / `y`, and a fouled miss generates no
shot row at all.

**The information is absent upstream, not stripped by the normalizer.** `pipeline/normalize.py`
does null those fields for non-field-goal rows, but that is a faithful pass-through, not the
point of loss: the raw harvest cache already carries `xLegacy = 0`, `yLegacy = 0`,
`shotDistance = 0`, `isFieldGoal = 0` on every shooting-foul row. Measured over 150 games of
`data/nba/raw/2024-25/pbp`, **0 of 2,991** shooting-foul rows carried any nonzero location.
Re-verify this yourself before relying on it; if your own count disagrees, stop and surface
the discrepancy.

The consequence is binding: **no normalizer change, contract bump, or `--force` re-fetch of
the `playbyplay` v3 endpoint can recover fouled-miss location.** Do not propose one, and see
Requirement 11 for what this rules out.

FTA sequencing can identify one-, two-, and three-shot trips, but it cannot identify:

- rim vs short-midrange vs long-midrange for two-shot trips;
- corner vs above-break vs deep three for three-shot trips.

Therefore this task **must not claim to derive six-zone `P(foul | miss)` values.** The
identification question the audit must answer is whether trip-size sequencing cleanly
yields the grouped 2PT / 3PT family conditional rates.

### Requirement 3 — audit identification first, against a predeclared mapping contract

**Declared era window: `2023-24`, `2024-25`, `2025-26` — pooled, three seasons.** This is
not a free choice. It is exactly the window `scripts/derive-league-targets.ts` uses for the
committed `docs/LEAGUE_TARGETS.md`, and therefore exactly the window over which the enforced
FTA / FGA / FG% / pace / rebound bands in Requirement 9 were derived. A feasibility band
built on a different window would be incommensurable with the bands it is tested against,
and ROADMAP Appendix A #5 makes two derivations using different era windows for constants
feeding the same simulated league a stop-and-surface.

The generated report must print the window it used, per ROADMAP §9.3. Normalized PBP exists
only for these three seasons; if a season is missing or `validate-nba-data` skips a contract
this task consumes, stop and surface rather than silently narrowing the window.

**Trip-mapping contract.** A shooting-foul trip maps uniquely when the foul and first FT
share game, period, and clock; the FT team opposes the foul team; and the first FT is
exactly `Free Throw 1 of N`, N ∈ {1, 2, 3}. Every accepted strict and-one must map
one-to-one to exactly one made shot, one shooting foul, and one 1-of-1 trip; duplicate
event reuse is prohibited. Strict count must not exceed loose count.

**Predeclared coverage gate.** Unique trip-mapping coverage ≥ 98.5% in every season and
pooled.

The 98.5% coverage gate is **not permission to discard the unmapped remainder.** Report
mapped-only grouped rates as central estimates, and produce sensitivity bounds by assigning
every unmapped/ambiguous trip across all families and trip sizes consistent with its
available fields — including testing each ambiguous trip as a possible 1-, 2-, or 3-shot
trip when bounding `pMade`, `pMiss`, and the and-one reference itself. If any feasibility
conclusion changes across those bounds, classify it as **unresolved**.

The audit must report, per season and pooled:

- shooting-foul rows;
- rows with usable shot location;
- one-, two-, and three-shot trips;
- unmapped/ambiguous trips;
- mapping coverage against the 98.5% gate;
- which conditional quantities are identifiable (expected: grouped 2PT / 3PT family rates
  via trip size);
- which requested quantities remain unidentified (expected: within-family zone allocation).

Unidentified zone rates must never be filled with guessed or silently inherited values.

### Requirement 4 — probability denominators and universe conversions must be explicit

Use these data-side definitions:

```text
Ntrue = FGA + fouledMisses
pMade = andOnes / FGM
pMiss = fouledMisses / ((FGA - FGM) + fouledMisses)
totalFoulIncidence = (andOnes + fouledMisses) / Ntrue
```

The report must distinguish **per-true-attempt incidence** from **`P(foul | miss)`**. It
must not describe a conditional miss probability as a rate being "rebased down" to
per-attempt incidence.

**Blocked-miss universe conversion.** The data-side `pMiss` denominator includes blocked
FGA among misses, and fouled misses are excluded from FGA; the data cannot observe whether
a fouled miss was also blocked, since a fouled miss produces no shot row. The no-overlap
rule — blocked shots draw no fouls — is the **engine's early-return contract**, not an
observed data fact. Any translation of `pMiss` into an engine-side conditional parameter
therefore requires an explicit conversion using the grouped block share among true misses,
computed from the live engine's block incidence and documented in the report; note that
this may require a joint solve rather than a closed-form scalar. Omitting it understates
the engine parameter by roughly the block share of misses, which is material at the margins
involved.

### Requirement 5 — use a strict and-one reference

The canonical structural definition is:

- a Made Shot;
- an intervening Foul with `subType = Shooting` at the same game clock;
- a `Free Throw 1 of 1` by the made-shot player at that stoppage.

This definition **intentionally excludes flagrant-foul continuations** (whose FTs sequence
as "1 of 2"); state the exclusion in the definition so the strict-vs-loose gap is not partly
misattributed to it.

Also report the existing loose same-player adjacency proxy as an upper comparison, and print
the loose-minus-strict gap per season and pooled.

**Gate structure.** The strict classifier must pass its own gates — the trip-mapping
contract and coverage gate in Requirement 3, and the aggregate checks in Requirement 6. The
loose-minus-strict gap is a **bias diagnostic on the old proxy, not a gate on the strict
measurement**: a gap exceeding 0.001 absolute rate in any season demotes the loose proxy
from any future reference use and must be recorded as such, but does not stop the unit while
the strict classifier's own gates pass. Only a strict-classifier gate failure stops the
unit.

**Where a demotion is recorded, and what it does not authorize.** The loose proxy's only
consumer is `INFO_PBP.andOneRate = 0.0561` in `scripts/profile-engine.ts`, derived by the
same-player adjacency rule in `scripts/derive-league-targets.ts`. Both files are outside
Requirement 14's allowed set, and Requirement 9 forbids changing any target — so a demotion
is **recorded, not enacted, by this phase**. Write it into the generated report as a
measurement and carry it into the Requirement 11 disposition as an explicit item the
authorized follow-on phase must close. Do not edit either file, and do not treat an
unenacted demotion as unfinished work that blocks this unit.

### Requirement 6 — keep aggregate coverage checks separate from classification bias

Retain the existing derivation gates:

- `shot_events` FGM versus independent box FGM: relative difference ≤ 0.5% per season;
- PBP FTA versus independent box FTA: relative difference ≤ 0.5% per season;
- made-shot PBP ↔ `shot_events` join coverage ≥ 99.9% per season.

These validate **universe coverage**. They do not by themselves validate the and-one
classifier; the strict classifier additionally requires the Requirement 3 trip-mapping
contract and its 98.5% coverage gate.

### Requirement 7 — predeclare the informational and-one band, with its identification envelope

Derive the mapped-only central band as:

```text
pooled strict rate ± max(
  largest absolute single-season deviation from pooled,
  0.005 absolute
)
```

Additionally derive an **identification envelope** for the and-one reference by
incorporating ambiguous trips under the Requirement 3 sensitivity assignments (each
ambiguous trip tested as a possible 1-, 2-, or 3-shot trip). Report both the mapped-only
central band and the envelope. If the feasibility conclusion changes across the envelope,
classify it as **unresolved**.

The row remains **INFORMATIONAL**. Do not add it to the 32 enforced rows.

**Do not compare this band against the live profile's and-one row without saying so.** The
band above is built on the **strict** reference. The and-one line `npm run profile` prints
compares the engine against `INFO_PBP.andOneRate = 0.0561`, which is the **loose** proxy.
They are different quantities and are expected to be close, so a mix-up produces no visible
error and can survive silently into the verdict. Whenever the report states a current
and-one value — including the Requirement 8 slack-aware table — it must name which reference
that value is measured against, and it must print the strict and loose pooled rates side by
side at least once.

### Requirement 8 — test structural feasibility before proposing runtime constants

Using the accepted live engine distribution, calculate the first-order and bounded
downstream effects of reaching the strict and-one band while keeping FTA inside its existing
enforced band.

**Declared engine-measurement basis: seed `2026`, the full 1,290-game season** — the same
basis `scripts/profile-engine.ts` uses by default. Several quantities this requirement asks
for are **not** printed by `npm run profile`: the block share among true misses that
Requirement 4's universe conversion needs, the penalty-versus-direct FTA split, and foul-out
incidence. The script must therefore run the engine itself to obtain them.

That makes the seed load-bearing. Per `AGENTS.md`, engine entry points take an **explicit
validated seed** and there is no ambient default — pass `2026` explicitly, accept a
`--seed=` override for diagnosis only, and print the seed and game count in the report.
Requirement 1 requires the report be `--check` byte-identical, which an unpinned seed or
game count would break. Any engine run here is measurement only: it must not write to
`data/`, and it does not relax the Requirement 15 hash contract.

The feasibility search operates over **realized grouped conditional rates** — the effective
`P(foul | made)` and `P(foul | miss)` per 2PT / 3PT family *after* all modifiers — not over
runtime base constants before modifiers. Mapping realized rates back to runtime constants is
the later implementation task's job. Grouped-rate central estimates come from mapped trips
only, with the Requirement 3 sensitivity bounds carried through every downstream
calculation.

Report at minimum:

- and-one events;
- fouled-miss events;
- total shooting-foul events;
- direct-channel FTA;
- penalty-channel FTA;
- FGA and FGM;
- overall FG%;
- grouped 2PT / 3PT and per-zone FG% and FGA shares, under the identification rule below;
- pace;
- OREB, DREB, and REB;
- PF and foul-out incidence;
- points and PPP.

**Identification rule for zone-level outputs.** Grouped 2PT / 3PT effects receive point
estimates (with Requirement 3 sensitivity bounds). Six-zone effects receive best/worst
bounds across all within-family allocations consistent with the grouped counts. If any
band's pass/fail status depends on an unreviewed within-family allocation, or changes across
the unmapped-trip sensitivity bounds, classify that result as **unresolved** — do not select
the favorable allocation or assignment.

**Slack-aware presentation is mandatory.** For every metric above that has an enforced band,
the report prints three columns: **current measured value**, **predicted delta** (point
estimate or bounds per the identification rule), and **resulting position against the
band**. Deltas alone are insufficient — feasibility hinges on where the live profile
currently sits within each band, and the report must make that headroom explicit per row.

**Penalty-channel FTA and the event classification contract.** Use event-order / team-foul-
state information; a quarter-total distribution alone is insufficient to model when the
bonus threshold is crossed. The engine emits **no separate FT events** — free throws are
fields on foul-family events. The classification contract:

- missed-shot shooting fouls are structurally identifiable by `outcome === 'foul'` with a
  populated `shotZone`;
- and-ones by `outcome === 'and_one'`;
- penalty and intentional-foul FTs currently require description-prefix parsing.

The feasibility script must classify **100%** of FT-bearing engine foul events into
channels; any description parsing must be explicitly labeled as such in the report; and if
any FT-bearing event is ambiguous under the contract, **stop and surface it**. This is a
reportable identification failure, not license to add an observer hook, diagnostic seam, or
any other engine change.

**Required partition cross-check — description parsing is load-bearing here.** The
penalty-versus-direct split determines how much of the FTA band the direct channel may
consume, which is the central feasibility constraint, and it rests on prefix-matching engine
strings (`Penalty foul on …`, `Intentional foul on …`). ROADMAP Appendix A #3 halts when a
description-parsed quantity becomes load-bearing without an independent cross-check inside a
named tolerance. Because the channels are a partition of a known total, that cross-check is
available and the tolerance is **exact — zero**:

- classified events summed across all channels **must equal** the total count of foul-family
  events carrying `freeThrowsAttempted > 0`;
- `freeThrowsAttempted` summed across all channels **must equal** the engine's total FTA for
  the same run;
- no event may be counted in two channels.

Assert all three mechanically and print them. Any nonzero residual is a stop-and-surface,
not a rounding note — it means a description prefix changed or a foul path is unaccounted
for, and every downstream FTA conclusion is invalid until it is explained.

Separate directly modelable effects from metrics that require a full engine run. Do not
claim the report predicts all 32 enforced rows.

### Requirement 9 — use only existing acceptance bands

No existing enforced target, tolerance, tolerance floor, or tier may change; the new
informational and-one diagnostic uses the predeclared floor in Requirement 7. No "widened
rebound expectation" may be introduced.

In particular:

- FGA must remain inside **89.08 ± 1.00**;
- FG% must remain inside **0.4709 ± 0.0050**;
- FTA must remain inside **22.29 ± 1.19**;
- OREB must remain inside **11.04 ± 0.50**;
- DREB must remain inside **32.81 ± 0.80**;
- REB must remain inside **43.80 ± 1.00**;
- pace must remain inside **101.98 ± 1.00**.

The feasibility report may document predicted composition changes for Checkpoint A, but
annotations cannot alter pass/fail bands.

### Requirement 10 — the terminal feasibility decision

Stop without an engine implementation if any of these is true:

- the strict and-one classifier fails the trip-mapping contract, its 98.5% coverage gate, or
  the Requirement 6 aggregate gates;
- the grouped 2PT / 3PT conditional quantities remain unidentified after the trip-mapping
  audit (six-zone rates are already established as unidentifiable and are **not** a stop
  condition — they are the standing premise);
- no realized-rate region can reach the informational and-one band while keeping FTA, FGA,
  FG%, pace, and rebound rows inside their existing bands, under the Requirement 8
  identification rule (an unresolved classification is **not** a pass);
- feasibility would require changing `NON_SHOOTING_FOUL_RATE`, base shot accuracy, stat
  accounting, targets, or tolerances;
- feasibility depends on silently inventing a within-family zone allocation.

**A failed feasibility gate is a valid completed outcome.**

### Requirement 11 — the task's possible dispositions are limited to three

- authorize a later **grouped 2PT / 3PT implementation prompt** with an explicit, reviewed
  within-family prior;
- authorize a separate **data-contract / pipeline phase** capable of locating fouled misses
  — **only under the constraint below**;
- **defer or retire S3.c1** because it cannot meet the existing calibration contract in
  scope.

**The pipeline disposition is not a re-harvest.** Per Requirement 2, the raw cache already
carries no location on any shooting-foul row, so no re-fetch, `schema_version` bump, or
normalizer change to the `playbyplay` v3 endpoint can recover fouled-miss location — that
path is closed, and recommending it would authorize a phase that cannot succeed. This
disposition is available **only** if the report first identifies a *different, actually
available* source that observes fouled-miss location (for example a tracking or
shot-detail contract that records the attempt independently of `isFieldGoal`), names it,
and shows evidence it carries the field. If no such source is identified, this disposition
is unavailable and the choice is between the other two.

The feasibility task itself chooses none of these silently and implements none of them. It
presents the evidence and the recommended disposition for review.

### Requirement 12 — runtime experimental seams are prohibited

Any future legacy-versus-conditioned A/B must use a **script-local oracle**. It must not add
an environment switch, runtime mode, alternate production table, or legacy branch to
`src/engine`.

### Requirement 13 — generated artifacts stay factual

The generated feasibility report carries measurements, definitions, coverage, and provenance
only. Interpretive status such as "blocked," "authorized," or "phase complete" belongs only
in `docs/ROADMAP.md` and `docs/PROJECT_STATUS.md`.

### Requirement 14 — the feasibility task's allowed files

```text
Allowed files:
- scripts/derive-s3c1-shooting-fouls.ts        (new)
- docs/S3C1_SHOOTING_FOUL_FEASIBILITY.md       (new, generated)
- docs/ROADMAP.md
- docs/PROJECT_STATUS.md
- CLAUDE.md                                    (docs-map row only, see below)

No src/, constants, pipeline, target, or LEAGUE_TARGETS edits.
No scripts/profile-engine.ts or scripts/derive-league-targets.ts edits.
```

`CLAUDE.md` is included for **one narrow purpose**: its docs map keeps the canonical
"*Generated — regenerate, never hand-edit*" list (currently `docs/LEAGUE_TARGETS.md`,
`docs/S3_LINEUP_VALIDATION.md`, `docs/S3B1_MATCHUP_DERIVATION.md`,
`docs/S3B2_DEFENDER_INFLUENCE.md`). `docs/S3C1_SHOOTING_FOUL_FEASIBILITY.md` is a fifth
generated artifact and must be registered there with its generator, or the next agent has
no signal it is generated and will hand-edit it. Add that one row and nothing else — no
other `CLAUDE.md` section may change.

### Requirement 15 — the feasibility task's verification contract

```sh
npm run typecheck
npm run validate-nba-data
node --import tsx scripts/derive-league-targets.ts --check
node --import tsx scripts/derive-s3c1-shooting-fouls.ts
node --import tsx scripts/derive-s3c1-shooting-fouls.ts --check
npm run profile --silent > /tmp/s3c1-feasibility-profile.out
shasum -a 256 /tmp/s3c1-feasibility-profile.out
npm run calibrate --silent > /tmp/s3c1-feasibility-calibrate.out
shasum -a 256 /tmp/s3c1-feasibility-calibrate.out
```

Because the feasibility phase makes no engine change, the profile and calibrate silent
outputs must retain the accepted S3.b2 hashes byte-exactly:

- profile:
  `4d57f971ce39a8c6ef944828c710f31608223bfcb1f6319c6d0daee974a6c368`
- calibrate:
  `e19d83d8c1dc9c708f66b195fb76a453872ff99953a1aca56c139f047ced8087`

Any hash change means the phase did something outside its scope; stop and report.
