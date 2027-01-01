import { Advantage, PlayType, ShotZone, TurnoverType } from '@/models/game';
import type { Position } from '@/models/player';
import type { RuntimeMatchupBucket } from '@/data/nba/position-mapping';
import type { MissKind } from './rebound';

export const QUARTER_LENGTH_SECONDS = 720; // 12 minutes
export const SHOT_CLOCK_SECONDS = 24;
// NBA rule: what the offense gets after its own rebound off the rim, or at least
// this much after a non-shooting foul on the defense.
export const OFFENSE_KEEPS_BALL_SHOT_CLOCK = 14;
export const OVERTIME_LENGTH_SECONDS = 300; // 5 minutes
export const MAX_FOULS = 6;
export const TEAM_FOUL_BONUS_THRESHOLD = 5; // per quarter

// Postseason format. These are intentionally named even when they mirror the
// current NBA: F2 treats the format as a tunable game rule, not engine folklore.
export const PLAY_IN_ENABLED = true;
export const PLAY_IN_WINS_REQUIRED = 1;
export const PLAYOFF_SERIES_WINS_REQUIRED = 4;
export const PLAYOFF_HOME_COURT_PATTERN = [
  'higher', 'higher', 'lower', 'lower', 'higher', 'lower', 'higher',
] as const; // best-of-7, 2-2-1-1-1
export const PLAYOFF_START_REST_DAYS = 2;
export const PLAYOFF_GAME_INTERVAL_DAYS = 2;
export const PLAYOFF_ROUND_REST_DAYS = 3;
export const PLAYOFF_MAX_CALENDAR_DAYS = 90;

// Team possessions per minute of game time (~100 possessions / 48 minutes),
// used to estimate a player's usage rate from per-game counting stats. The
// denominator (mpg * this) approximates team possessions during the player's
// floor time; usage = true attempts / that share.
export const USAGE_TEAM_POSS_PER_MINUTE = 100 / 48;

// Free-throw rating <-> percentage scale contract. These constants define an
// INVERSE PAIR shared by ratings/derivation.ts (real pct -> rating) and
// engine/shot.ts (rating -> sim pct). Rating 40 is the league-average shooter.
// FT_DERIVE_SCALE is defined from FT_PCT_SLOPE so the round trip is exact by
// construction apart from integer rating rounding and endpoint clamps.
export const FT_LEAGUE_AVG_PCT = 0.7823;          // empirical 2023-26 FTA-weighted anchor
export const FT_PCT_SLOPE = 0.25;                 // pct swing across centered rating range +/-1
export const FT_DERIVE_SCALE = 40 / FT_PCT_SLOPE; // rating points per unit of real percentage
export const FT_SIM_PCT_MIN = 0.45;
export const FT_SIM_PCT_MAX = 0.95;

// ---------------------------------------------------------------------------
// Shot zones — settled six-zone mapping vs NBA shot-chart zones (Stage 1).
// The engine zone semantics correspond to real NBA shot-chart data as:
//
//   rim               = Restricted Area (at-basket finishes)
//   short_midrange    = In The Paint (Non-RA) + Mid-Range < 14 ft
//                       (floaters / short pull-ups / hooks)
//   long_midrange     = Mid-Range >= 14 ft
//   corner_three      = Left + Right Corner 3
//   above_break_three = Above the Break 3 < 27 ft
//   deep_three        = Above the Break 3 >= 27 ft (below the 32 ft heave cut)
//
// Full mapping rationale + heave-exclusion rule: docs/LEAGUE_TARGETS.md and
// scripts/derive-league-targets.ts (the single source for the empirical
// targets the profile enforces).
//
// BASE_FG_PCT_BY_ZONE values are TUNED KNOBS, not transcriptions of observed
// league FG%. Realized FG% = base + the average of the full modifier stack
// (contest rolls skew contested-or-worse, fatigue averages negative,
// play-type mods average slightly positive, etc.), which does not average to
// zero — the base-vs-target offset absorbs that stack and is tuned via
// `npm run profile`. Empirical targets (2023-24..2025-26 pooled shot_events,
// 655,666 post-heave FGA — docs/LEAGUE_TARGETS.md):
//   rim .6659 (n=188,112) | short_midrange .4412 (n=151,521)
//   long_midrange .4135 (n=47,966) | corner_three .3881 (n=69,306)
//   above_break_three .3603 (n=152,549) | deep_three .3379 (n=46,212)
export const BASE_FG_PCT_BY_ZONE: Record<ShotZone, number> = {
  rim: 0.689,
  short_midrange: 0.428,
  long_midrange: 0.421,
  corner_three: 0.356,
  above_break_three: 0.342,
  deep_three: 0.325,
};

// Per-zone frequency MULTIPLIERS inside shot-zone selection (play-types.ts) —
// they rescale relative zone weights only and never touch shot percentages.
// Sane range ~0.5-1.2 per zone; 1.0 disables a zone's factor. This table is
// the S2d successor to the former global THREE_POINT_FREQUENCY_DAMPENER
// (0.62 legacy / 0.72 candidate), folded here per zone: the engine's
// finisher-level zone selection (kick-outs finish spot-up-like more
// often than possession-level Synergy rows imply) systematically overweights
// rim and corner threes and underweights midrange, so the compensation is
// per-zone rather than one global three-zone scalar. Tuned against the
// profile's shot-mix rows; because it rescales zones uniformly across play
// types, keep it as close to 1.0 as the mix rows allow (pool-artifact rule).
export const SHOT_ZONE_FREQUENCY_FACTORS: Record<ShotZone, number> = {
  rim: 0.89,
  short_midrange: 1.06,
  long_midrange: 1.06,
  corner_three: 0.63,
  above_break_three: 0.76,
  deep_three: 0.76,
};

export const POINTS_BY_ZONE: Record<ShotZone, number> = {
  rim: 2,
  short_midrange: 2,
  long_midrange: 2,
  corner_three: 3,
  above_break_three: 3,
  deep_three: 3,
};

// Shot zone probabilities by play type. Pre-multiplier weights: explainShotZoneSelection
// scales these by player tendencies/ability and the global three-dampener
// before drawing, so realized league shares differ from the raw weights —
// they are tuned via `npm run profile` against the six-zone shot-mix targets
// (docs/LEAGUE_TARGETS.md: rim .2869, short_mid .2311, long_mid .0732,
// corner .1057, above-break .2327, deep .0705). Under the settled mapping
// `rim` is restricted-area finishes only — floaters, short rolls, hooks and
// runners belong to short_midrange — and each play type's profile must stay
// recognizable as that play type's real shot diet (pool-artifact rule).
//
// S2d production diets. Cut and spot-up were restored to their documented real
// ranges in S2c2 and are now the sole active table; there is no shaded fallback.
export const PLAY_TYPE_SHOT_ZONES: Record<PlayType, { zone: ShotZone; weight: number }[]> = {
  isolation: [
    // Self-created: drives that finish at the rim, plus heavy pull-up traffic
    // (short + long middies) and stepback/deep pull-up threes.
    { zone: 'rim', weight: 0.22 },
    { zone: 'short_midrange', weight: 0.33 },
    { zone: 'long_midrange', weight: 0.13 },
    { zone: 'above_break_three', weight: 0.22 },
    { zone: 'deep_three', weight: 0.10 },
  ],
  pick_and_roll: [
    // Ball-handler rim attacks + floater/short-roll finishes; pull-up threes
    // above the break with a small deep-pull-up tail; kick to the corner.
    { zone: 'rim', weight: 0.28 },
    { zone: 'short_midrange', weight: 0.34 },
    { zone: 'long_midrange', weight: 0.06 },
    { zone: 'above_break_three', weight: 0.23 },
    { zone: 'corner_three', weight: 0.05 },
    { zone: 'deep_three', weight: 0.04 },
  ],
  post_up: [
    // Deep seals finish at the rim; hooks/fadeaways live in the short mid.
    { zone: 'rim', weight: 0.45 },
    { zone: 'short_midrange', weight: 0.45 },
    { zone: 'long_midrange', weight: 0.10 },
  ],
  spot_up: [
    // Mostly catch-and-shoot threes (corner-heavy), with closeout attacks
    // producing rim/short-mid finishes and one-dribble middies. Real spot-up
    // rim share is the documented .12-.15 midpoint. The added rim mass is
    // taken proportionally from the former shaded short-mid/three weights.
    { zone: 'corner_three', weight: 0.317 },
    { zone: 'above_break_three', weight: 0.326 },
    { zone: 'long_midrange', weight: 0.05 },
    { zone: 'deep_three', weight: 0.093 },
    { zone: 'short_midrange', weight: 0.084 },
    { zone: 'rim', weight: 0.130 },
  ],
  transition: [
    // Rim-heavy, trailing threes above the break / corners, some early
    // pull-up middies before the defense sets.
    { zone: 'rim', weight: 0.45 },
    { zone: 'above_break_three', weight: 0.25 },
    { zone: 'short_midrange', weight: 0.14 },
    { zone: 'corner_three', weight: 0.10 },
    { zone: 'long_midrange', weight: 0.04 },
    { zone: 'deep_three', weight: 0.02 },
  ],
  cut: [
    // Finishes at the basket, plus dunker-spot floaters/short push shots.
    // Real cut rim share midpoint (.75-.85), locked before observation.
    { zone: 'rim', weight: 0.800 },
    { zone: 'short_midrange', weight: 0.200 },
  ],
  off_screen: [
    // Movement shooters: above-break threes (some from deep), corner relocations,
    // curl-and-pull middies, the occasional rim cut off the screen.
    { zone: 'above_break_three', weight: 0.42 },
    { zone: 'long_midrange', weight: 0.15 },
    { zone: 'corner_three', weight: 0.15 },
    { zone: 'short_midrange', weight: 0.14 },
    { zone: 'deep_three', weight: 0.09 },
    { zone: 'rim', weight: 0.05 },
  ],
  handoff: [
    // DHO curls into threes and downhill drives; floater-range stop-offs.
    { zone: 'above_break_three', weight: 0.38 },
    { zone: 'long_midrange', weight: 0.12 },
    { zone: 'rim', weight: 0.16 },
    { zone: 'short_midrange', weight: 0.22 },
    { zone: 'deep_three', weight: 0.06 },
    { zone: 'corner_three', weight: 0.06 },
  ],
  putback: [
    { zone: 'rim', weight: 0.95 },
    { zone: 'short_midrange', weight: 0.05 },
  ],
};

/** Machine-readable identity for S2d context checks; this is the only runtime shot-zone table. */
export const PRODUCTION_SHOT_ZONE_TABLE_ID = 'PLAY_TYPE_SHOT_ZONES';

// Chance of a shooting foul, by zone, once the shot is known to go in or not.
// Blocked shots draw none. The two-point and three-point averages are [measured]
// (docs/TOUCH_TARGETS.md, "Defense per team-game"): 7.9% of made twos and 27.7%
// of unmade ones, 0.7% and 1.4% for threes. How twos split between zones is not
// in the data, because a fouled miss has no location; that split is [design],
// with contact likeliest at the rim. The unmade twos came down in S4.5a and
// S4.5b, as more shots at the rim pushed their average up. Sane ranges 0-0.2 on a make, 0-0.6 on a miss.
export const SHOOTING_FOUL_RATE_ON_MAKE: Record<ShotZone, number> = {
  rim: 0.105, short_midrange: 0.055, long_midrange: 0.02, corner_three: 0.007, above_break_three: 0.007, deep_three: 0.007,
};
export const SHOOTING_FOUL_RATE_ON_MISS: Record<ShotZone, number> = {
  rim: 0.405, short_midrange: 0.195, long_midrange: 0.07, corner_three: 0.024, above_break_three: 0.024, deep_three: 0.024,
};
// Players who draw more fouls than average raise that chance in proportion. The
// mean is the pool's drawFoulRate (582 players); the coefficient is [design], 0-0.8.
export const DRAW_FOUL_MEAN = 0.064;
export const DRAW_FOUL_COEF = 0.35;
export const DRAW_FOUL_MAX = 2;

// Only for shots resolved without contest odds, which no simulated shot is since
// S4.5a; test-coasting.ts and test-s3b2-defender-influence.ts still do.
// Base per-shot block probability at rating 80, before the per-zone factor
// (rim 2.0x, short-mid 0.5x, other 0.1x in resolveShot). A block forces the
// miss before the make roll, so this also drags league FG% down slightly.
// Tuned against the profile BLK row (~5.0/team-game); sane range ~0.08-0.18.
export const BLOCK_BASE_RATE = 0.14;

// Fatigue
export const BASE_FATIGUE_PER_POSSESSION = 0.012;
export const BENCH_RECOVERY_PER_MINUTE = 0.06;
export const FATIGUE_PERFORMANCE_PENALTY = 0.15;
export const FATIGUE_SUB_THRESHOLD = 0.40;
export const FATIGUE_FORCE_SUB_THRESHOLD = 0.70;

// Injury system. Base per-game injury probability for a player with durability=40
// (league average). Tuned so an average player misses ~8-10 games per 82-game season:
// ~1.25 injury events × ~7 games average recovery = ~8.75 games missed.
export const INJURY_BASE_RATE = 0.0152;

// Durability modifies the base rate: rate = INJURY_BASE_RATE * (40 / durability).
// A durability-70 player gets ~57% of the base rate; durability-20 gets 200%.
// Clamped to [0.004, 0.055] so pathological ratings don't produce impossible outcomes.
export const INJURY_RATE_MIN = 0.004;
export const INJURY_RATE_MAX = 0.055;

// Age modifier: players 30+ are more fragile. Applied as a multiplier on top of
// the durability-adjusted rate. Under 30: 1.0. Ages 30-33: 1.15. Ages 34+: 1.35.
export const INJURY_AGE_30_MULT = 1.15;
export const INJURY_AGE_34_MULT = 1.35;

// Back-to-back multiplier: playing on consecutive calendar days raises injury risk.
export const INJURY_BACK_TO_BACK_MULT = 1.18;

// Dense-stretch multiplier: schedule congestion (e.g. 4 games in 5 nights) is a
// bigger real injury driver than a lone back-to-back. If a team has played
// INJURY_DENSE_STRETCH_GAMES or more games in the trailing
// INJURY_DENSE_STRETCH_WINDOW_DAYS calendar days, risk is bumped on top of any
// back-to-back multiplier. 3 games in the prior 4 days = this is the 4th in 5
// nights.
export const INJURY_DENSE_STRETCH_MULT = 1.15;
export const INJURY_DENSE_STRETCH_WINDOW_DAYS = 4;
export const INJURY_DENSE_STRETCH_GAMES = 3;

// Workload: players who log heavy minutes carry modestly more injury risk. Risk
// scales with planned minutes (the rotation's minuteTargets) on a diminishing
// (square-root) curve relative to a league-average load, clamped tight so it stays
// a secondary factor — a max-minutes star is only ~20% riskier than an
// average-minutes player, NOT injured constantly, and durability still dominates.
// Centered on the league-average minute load so the league-wide rate is unchanged.
export const INJURY_WORKLOAD_REF_MINUTES = 20; // ~league-average rotation minutes; multiplier = 1.0 here
export const INJURY_WORKLOAD_EXP = 0.5;        // diminishing returns on minutes
export const INJURY_WORKLOAD_MULT_MIN = 0.8;
export const INJURY_WORKLOAD_MULT_MAX = 1.2;

// Injury clustering: beyond static durability, some players have a fragile season
// where injuries pile up ("snakebit"). Each player gets a hidden, season-stable
// fragility multiplier on their injury rate, drawn deterministically from the
// season seed. This spread controls how strong that clustering is; the multiplier
// is normalized so the league-wide rate is unchanged (it redistributes, not
// inflates). exp(±spread) ≈ ±35% at the tails for spread 0.35.
export const INJURY_FRAGILITY_SPREAD = 0.35;

// Re-injury / recurrence: for a few games after returning from an injury, a
// player carries elevated risk (deconditioned, compensating, not fully healed),
// concentrated on the same body region — soft-tissue injuries especially recur.
// The rate bump peaks on the first game back and decays linearly to none over the
// window. The region bias multiplies the selection weight of same-region injury
// types so a recurrence tends to be the same injury (a hamstring re-pulls).
export const INJURY_RECURRENCE_WINDOW = 5;        // games of heightened risk after returning
export const INJURY_RECURRENCE_MULT = 1.6;        // peak rate multiplier (first game back)
export const INJURY_RECURRENCE_REGION_BIAS = 3.0; // weight bias toward re-injuring the same region

// In-game injuries: acute injuries (sprains, strains, etc.) happen during play —
// the player exits partway through the game rather than sitting it out entirely.
// The exit moment is drawn uniformly in this elapsed-game-time window (seconds;
// regulation is 2880s). ~6 to ~44 minutes in, so they always log some minutes.
export const INJURY_INGAME_EXIT_MIN_SEC = 360;
export const INJURY_INGAME_EXIT_MAX_SEC = 2640;

// Minimum available players required per team before a game. If injuries reduce a
// team below this, the least-severe injured players are returned to play (emergency
// hardship — mirrors the real NBA's minimum of 8 dressed players). 8 (not 5) also
// keeps the substitution/fatigue rotation working: with only 5 available the bench is
// empty, checkSubstitutions no-ops, and those 5 would play all 48 minutes.
export const INJURY_MIN_HEALTHY_ROSTER = 8;

// ---------------------------------------------------------------------------
// Rebounds (S4.5a, src/engine/rebound.ts). One draw over the ten players on the
// floor. [measured] figures come from the 2023-24 to 2025-26 play-by-play behind
// docs/TOUCH_TARGETS.md, "Rebounds". The league's kinds of miss are by distance
// and the engine's by zone, so short and long midrange match only roughly.

// How strongly a player's chance follows their rebounding rating, per 40 points,
// in the exponent. [measured] A Poisson fit of 427 players' rebounds of each kind
// per minute on rebounding, athleticism, height and three-point rate, before
// tuning, gave 2.4/2.3/2.4/1.8/1.2/1.8 for the offense and 1.6/1.6/1.4/1.1/0.5/1.9
// for the defense, in this order. The values here are up to 0.4 higher, because a
// good rebounder also takes boards from teammates. Sane range 0-3.
export const REBOUND_SKILL: Record<'offense' | 'defense', Record<MissKind, number>> = {
  offense: { rim: 2.7, short: 2.6, long: 2.7, three: 2.2, blocked: 1.4, freeThrow: 1.9 },
  defense: { rim: 1.5, short: 1.5, long: 1.35, three: 1.15, blocked: 0.55, freeThrow: 1.9 },
};
// Athleticism, per 40 points. [measured] The same fits: 0.5 over all offensive
// rebounds and -0.2 to 0 over defensive ones, held at zero here. Sane range 0-1.
export const REBOUND_ATHLETICISM = { offense: 0.5, defense: 0 } as const;
// Height past the league mean, per inch. [measured] Little is left once the rating
// is known: 0.01 to 0.02. Sane range 0-0.1.
export const REBOUND_HEIGHT = 0.015;
// What someone away from the rim keeps of their chance: long misses come out to
// them. [design] Sane range 0.1-1.
export const REBOUND_AWAY: Record<MissKind, number> = {
  rim: 0.35, short: 0.4, long: 0.5, three: 0.7, blocked: 0.6, freeThrow: 0.5,
};
// An attacker who takes this share of their shots from three is never near the
// rim unless the play took them there. [design] 0.5-1; the pool averages 0.42.
export const REBOUND_THREE_RATE_AWAY = 0.8;
// An attacker this near the rim on average, 0 to 1, has a long rebound under the basket
// rather than out on the floor. [design] 0.2-0.8; 0.5 is two shots in five from three.
export const REBOUND_INSIDE_FROM = 0.5;
// How far inside their man a defender stands, 0 beside them and 1 at the rim. [design] 0-0.8.
export const REBOUND_DEFENDER_INSIDE = 0.30;
// What boxing out leaves an attacker. One whose defender went to help is not boxed out. [design] 0.3-1.
export const REBOUND_BOXED_OUT = 0.6;
// How hard the offense goes after each kind, against a defense already in place.
// [design] Set so its share of live rebounds matches the [measured] 37.6, 32.3,
// 24.0, 25.3 and 41.1% (free throws 13%). Sane range 0.1-3.
export const REBOUND_OFFENSE_EDGE: Record<MissKind, number> = {
  rim: 0.90, short: 0.62, long: 0.38, three: 0.48, blocked: 0.66, freeThrow: 0.20,
};
// Team rebounds: the ball goes out of bounds, or a foul is called in the scramble.
// Shares of all live rebounds of that kind. [measured]
export const REBOUND_TEAM_SHARE: Record<MissKind, { offense: number; defense: number }> = {
  rim: { offense: 0.039, defense: 0.035 }, short: { offense: 0.040, defense: 0.035 }, long: { offense: 0.042, defense: 0.035 },
  three: { offense: 0.046, defense: 0.055 }, blocked: { offense: 0.194, defense: 0.062 }, freeThrow: { offense: 0.028, defense: 0.029 },
};
// How many of those are loose-ball fouls by the other side, blocks apart (they
// have almost none). [measured] 0.66 and 0.44 per team-game, over 1.82 offensive
// and 1.91 defensive team rebounds of shots that were not blocked.
export const LOOSE_BALL_FOUL_SHARE = { byDefense: 0.36, byOffense: 0.23 } as const;
// A break off a missed free throw, against one off a missed shot: everyone is
// lined up and nobody is running. [measured] 8.6% of those defensive rebounds led
// to a shot within 7 seconds, against 33%.
export const TRANSITION_FREE_THROW_SHARE = 0.26;
// How long someone who was in the paint, or a defender who left their man, is
// still there when a shot goes up elsewhere. [design] 1-4 seconds.
export const TOUCH_SCRAMBLE_SECONDS = 2.5;

// ---------------------------------------------------------------------------
// Lineup spacing (engine/spacing.ts). Roster construction has to matter: a
// lineup's output should not be the bare sum of five individual ratings. The
// spacing model derives a single CENTERED value from the four OFF-BALL players
// on a possession (everyone except the finisher) and feeds it into two existing
// offensive hooks (shot-mix in explainShotZoneSelection, openness in resolveShot) and one
// defensive hook (mismatch resistance in selectDefender).
//
// Every number here is centered so that an average lineup nets ~zero effect —
// the goal is roster-to-roster DIFFERENCES, not a league-wide efficiency shift.
// The baselines below were derived empirically (scripts/calibrate-spacing.ts)
// and the hook coefficients were tuned against the neutrality profile
// (scripts/profile-engine.ts) until the league aggregate did not drift.

// Scoring-threat floor (normalized 0-1, i.e. max(interior, mid, outside)/80)
// below which an off-ball player is NOT honored: his man can sag off to help,
// so his cutting/movement is a spacing NEGATIVE, not a positive. Above it,
// movement adds gravity. ~0.55 ≈ a 44 scoring rating. Tuned so genuine
// non-shooting, non-scoring bigs read as floor-cloggers while two-way wings do
// not.
export const SPACING_THREAT_FLOOR = 0.55;

// Weight on the off-ball MOVEMENT term (offensiveIQ × cutFreq, gated by the
// threat floor above). Deliberately small: shooting gravity is the primary
// driver per the design; movement is a minor, conditional adjustment.
export const SPACING_MOVEMENT_WEIGHT = 1.5;

// League-average off-ball-FOUR group gravity, and its spread, used to center
// and normalize spacing to a ~unit-variance z-score. Measured as the live
// POSSESSION-WEIGHTED mean of the off-ball four (finisher excluded) over a
// representative slice of simulated games — so it correctly includes bench
// minutes, which dilute on-court spacing below the starters-only mean (0.337),
// and it bakes in the finisher-exclusion bias (the finisher is usually the
// lineup's best shooter, so an off-ball-four mean sits below a five-man mean).
// scripts/calibrate-spacing.ts shows the roster-level derivation; the live value
// here is what the engine actually centers on. computeSpacing is pure
// arithmetic — it never touches state.rng — so this stays fully deterministic.
//
// NOTE (drift limitation): this is a STATIC baseline tuned against today's
// league. It will slowly drift as the draft/player development changes the
// league pool over a franchise's lifetime. A dynamic per-season snapshot
// (deterministically computed, never via rng) would track that drift; it is
// intentionally deferred — a static constant is acceptable for this task.
export const SPACING_BASELINE_OFFBALL_FOUR = 0.2168;
export const SPACING_SPREAD = 0.0707;

// Clamp on the spacing z-score so a pathological lineup can't run the hooks off
// the rails (keeps the additive offsets bounded, which matters because the shot
// weights and the contest path are both clamped downstream).
export const SPACING_CLAMP = 2.2;

// --- Offensive hook coefficients (additive, centered offsets) ---
// Shot-mix reshape in explainShotZoneSelection, modeled on the real Moreyball pattern: good
// spacing opens driving lanes (rim↑) and the deterred mid-range is the donor
// (mid↓), while threes stay flat-to-up (drive-and-kick, three↑ slightly). Poor
// spacing packs the paint (rim↓) and pushes settle-for pull-ups (mid↑, three↓).
// All three are additive offsets to the per-zone weight, scaled by the centered
// spacing z, so spacing=0 changes nothing. Bounded by the rim/mid/three shot-mix
// targets in the profile, which is the binding constraint on their size.
export const SPACING_RIM_FREQ_COEF = 0.015;
export const SPACING_MID_FREQ_COEF = 0.017;
export const SPACING_THREE_FREQ_COEF = 0.006;
// Additive offset to the rim-PROTECTION term specifically: good spacing reduces
// how much elite rim protection deters drives (the help defender is occupied),
// scaled by how much deterrence is present. Centered on spacing.
export const SPACING_RIM_DETER_RELIEF_COEF = 0.020;

// resolveShot openness: more spacing → less help on the ball → the contest runs
// softer. Routed through the existing contest / contestBonus path as a centered
// subtraction from the effective pressure bonus (good spacing lowers contest
// difficulty). Small — shot QUALITY is a lighter lever than shot FREQUENCY here.
export const SPACING_OPENNESS_COEF = 0.010;

// ---------------------------------------------------------------------------
// Defensive versatility (the deliberately-LIGHTER mirror of spacing). The
// offense's mismatch-hunting in selectDefender attacks the single softest
// defender every possession, relentlessly — so what stops it is the FLOOR of
// the lineup (the worst perimeter defender), NOT the mean. A lineup with four
// studs and one sieve has a high average but gets hunted into the ground. So
// versatility is driven by a WEAK-LINK (the min perimeter defender) plus a LOW
// SPREAD in mobility/size (everyone can credibly switch), with defensive IQ a
// minor contributor and rim protection at most a minor term — five immobile rim
// protectors are the OPPOSITE of switch-everything.
//
// Weights on the versatility components. W_FLOOR dominates by design.
export const VERSATILITY_W_FLOOR = 1.0;       // weak-link: min perimeter D (the hunted guy)
export const VERSATILITY_W_DEFIQ = 0.30;      // team defensive IQ, minor
export const VERSATILITY_W_ATH_SPREAD = 0.55; // penalty on athleticism spread (can't all switch)
export const VERSATILITY_W_SIZE_SPREAD = 0.20;// penalty on height spread
export const VERSATILITY_W_RIM = 0.12;        // rim protection — minor, must not dominate

// Center + normalize versatility to a z-score, measured as the live
// possession-weighted mean/spread of the on-court defensive five (same static-
// baseline tradeoff and drift caveat as the spacing baseline above).
export const VERSATILITY_BASELINE = 0.4917;
export const VERSATILITY_SPREAD = 0.0743;
export const VERSATILITY_CLAMP = 2.2;

// Additive, centered offset to the S3.b1 mismatch-hunt strength per versatility
// z-score: a switchable defense shifts selection away from soft defenders.
// Units are multiplier strength per z; sane tuning range 0-0.20.
export const VERSATILITY_HUNT_COEF = 0.085;

// BEGIN GENERATED S3B1 MATCHUP LIFT
// Generated by scripts/derive-s3b1-matchups.ts from 2017-18 through 2024-25.
// Values are partial-possession-weighted supply-adjusted lift (1 = independence).
export const S3B1_MATCHUP_LIFT: Readonly<Record<Position, Readonly<Record<RuntimeMatchupBucket, number>>>> = {
  PG: { G: 1.386808, F: 0.688320, C: 0.389838 },
  SG: { G: 1.164873, F: 0.929093, C: 0.433791 },
  SF: { G: 0.817975, F: 1.245403, C: 0.799189 },
  PF: { G: 0.446887, F: 1.322122, C: 2.483154 },
  C: { G: 0.391690, F: 1.206019, C: 3.363817 },
};
// END GENERATED S3B1 MATCHUP LIFT

// BEGIN GENERATED S3B2 DEFENDER INFLUENCE
// Generated by scripts/derive-s3b2-defender-influence.ts from 2013-14 through 2024-25.
// Values are interior-defense weights in a raw perimeter/interior blend; sane range [0, 1].
export const S3B2_RIM_INTERIOR_WEIGHT = 0.933818;
export const S3B2_SHORT_MIDRANGE_INTERIOR_WEIGHT = 0.589576;
export const S3B2_SHARED_THREE_INTERIOR_WEIGHT = 0.000000;
// Policy provenance: long two did not clear the unchanged clustered 95% slope-sum gate.
// This preserves accepted perimeter-only behavior; it is a legacy fallback, not a derived weight.
export const S3B2_LONG_MIDRANGE_LEGACY_INTERIOR_WEIGHT = 0;
export const S3B2_INTERIOR_WEIGHT_BY_ZONE: Readonly<Record<ShotZone, number>> = {
  rim: S3B2_RIM_INTERIOR_WEIGHT,
  short_midrange: S3B2_SHORT_MIDRANGE_INTERIOR_WEIGHT,
  long_midrange: S3B2_LONG_MIDRANGE_LEGACY_INTERIOR_WEIGHT,
  corner_three: S3B2_SHARED_THREE_INTERIOR_WEIGHT,
  above_break_three: S3B2_SHARED_THREE_INTERIOR_WEIGHT,
  deep_three: S3B2_SHARED_THREE_INTERIOR_WEIGHT,
};
// END GENERATED S3B2 DEFENDER INFLUENCE

// S3.b1 defender-selection weights. These multiply the empirical lift above;
// they do not change defender ability or shot resolution. All are dimensionless.
// Secondary position is evidence only when it beats the primary lift after this
// discount. Sane range 0-1; 1 would treat primary/secondary equally.
export const S3B1_SECONDARY_POS_FACTOR = 0.85;
// Rating-quality slope per 40-centered rating unit. Sane range 0-0.50; the
// selected 0.15 keeps quality secondary to matchup association.
export const S3B1_QUALITY_COEF = 0.15;
// Positive quality multiplier clamps. Sane envelope 0.5-1.5.
export const S3B1_QUALITY_MIN = 0.75;
export const S3B1_QUALITY_MAX = 1.25;
// Base weak-link hunt strength at centered versatility, used only for
// isolation/post_up. Sane range 0-1.
export const S3B1_HUNT_BASE = 0.55;
// Hunt-strength clamps after the centered versatility offset. Sane range 0-1.
export const S3B1_HUNT_MIN = 0.15;
export const S3B1_HUNT_MAX = 0.75;
// Positive per-defender hunt-term clamps. Sane envelope 0.25-2.0.
export const S3B1_HUNT_TERM_MIN = 0.50;
export const S3B1_HUNT_TERM_MAX = 1.50;
// Every on-court defender receives at least this fraction of the lineup's
// maximum raw weight. Sane range (0, 0.5]; 0.10 keeps all defenders reachable.
export const S3B1_DEFENDER_MIN_WEIGHT = 0.10;

// Minimum per-player base weight in selectPrimaryPlayer. estimateUsageRate
// already floors usageRate at 0.10, so this only fires on pathological
// posWeight * skillFit combinations. Must be > 0 to keep weightedChoice sane.
export const PRIMARY_PLAYER_MIN_WEIGHT = 0.01;

// Turns a lineup's transitionFreq, its share of plays in transition, into the
// chance it runs when it can: after a steal or a live defensive rebound, 31% of
// possessions. [measured] on 1,200 games of seed 2026, so that plays which end on
// a break are the same share of all plays as the lineups' average transitionFreq
// (19.7%). It is below 31% because a break only counts if it ends before the
// defense is set. Was 0.33 before S4.5a. Measured once, before that unit's tuning,
// which left it at 19.9% of plays. Not a tuning knob.
export const TRANSITION_ELIGIBLE_RATE = 0.247;
// A tiny finite floor keeps malformed-but-valid zero-frequency vectors safe for
// weightedChoice without creating meaningful mass in a category with no signal.
export const PLAY_TYPE_SELECTOR_MIN_WEIGHT = 0.0001;
// System/position/situation effects remain centered modifiers around
// the derived tendency rather than replacing it. These are bounded in [0, 1].
export const PLAY_TYPE_SYSTEM_MODIFIER_STRENGTH = 0.25;
export const PLAY_TYPE_POSITION_MODIFIER_STRENGTH = 0.25;
export const PLAY_TYPE_SITUATION_MODIFIER_STRENGTH = 0.25;

// A double-team is, by definition, two-on-the-ball — it almost always forces the
// kick-out. This is the real-kick-out replacement for the old assist-rate fudge.
export const DOUBLE_TEAM_PASS_PROB = 0.90;

// The advantage a pass cashes is only a genuinely OPEN look if the floor is
// spaced: a kick-out into a packed paint finds a help defender already recovering,
// while the same pass with shooters spotting the floor is a clean catch. So the
// realized advantage bonus is scaled by centered lineup spacing — positive
// (well-spaced) amplifies it, negative (clogged) damps it. CENTERED on league-
// average spacing (z≈0 ⇒ factor 1), so it is net-neutral on league efficiency;
// its job is to keep the spacing→efficiency link concentrated where it belongs
// (good spacing makes ball movement pay off) rather than letting a lone shooter
// in a non-spaced lineup vacuum up clean kick-outs. Factor clamped to a sane band.
export const SPACING_ADVANTAGE_COEF = 0.40;
export const SPACING_ADVANTAGE_MIN = 0.25;
export const SPACING_ADVANTAGE_MAX = 1.6;

// ---------------------------------------------------------------------------
// Effort / coasting — the real game's margin-compressing behavior (S1-Rb).
// Real NBA final margins (2023-24..2025-26: mean abs 12.87, signed-margin SD
// ~15.8) sit well BELOW the variance floor implied by ~102 independent
// possessions per side: teams protect large leads with lower-intensity
// offense and defense (coasting) while trailing teams play desperation-high
// effort. Without this negative feedback the engine's margins random-walk to
// a mean abs margin of ~16.8. This models that behavior as a deterministic,
// bounded, symmetric game-state response: once a team's lead exceeds
// COAST_LEAD_START the leading offense takes an additive make-probability
// penalty and the trailing offense an equal bonus, ramping linearly until the
// lead reaches COAST_LEAD_FULL and capped at COAST_SHOT_EFFORT_MAX. Equal and
// opposite by construction, so league-aggregate scoring/FG% are untouched; it
// reads the score only as a behavioral state (like threePointBias and the
// garbage-time rule), never targets a margin. Sane ranges: START 8-15 pts,
// FULL 20-30 pts, MAX 0.02-0.06 make-prob. Calibrated via `npm run profile`
// (S1-Rb): 0.05 brings mean abs margin from 16.8 to ~13.4 vs the 12.87 ± 1.0
// target with every other enforced stat unmoved; the implied full-coast
// leader-vs-trailer differential (2 × 0.05 make-prob ≈ ±11 net rating per
// 100) matches real garbage-time net-rating swings. Regression harness:
// scripts/test-coasting.ts.
export const COAST_LEAD_START = 8;
export const COAST_LEAD_FULL = 25;
export const COAST_SHOT_EFFORT_MAX = 0.05;

// Late-shot-clock floor: under this many seconds the offense is forced into a
// worse look because the alternative is a 24-second violation. The penalty is an
// additive hit to make probability. Threshold ~4s; penalty a few points.
export const SHOT_CLOCK_PRESSURE_THRESHOLD = 4;
export const SHOT_CLOCK_RUSH_PENALTY = -0.04;

// ---------------------------------------------------------------------------
// Half-court touch loop (S4.3, src/engine/touch/). The player with the ball
// holds, drives, passes or shoots; the clock runs; the shot clock ends it.
//
// Each knob is tagged. [measured] comes from data, with its source. [design]
// is a choice: no source gives it, so it carries a sane range instead.
// ---------------------------------------------------------------------------

// Decisions allowed in one call before the loop gives up. [design] A safety net,
// not a limit on play: every decision takes at least 0.4 s, so 24 s cannot
// reach it. Reaching it is a bug. Sane range 60+.
export const TOUCH_MAX_DECISIONS = 70;

// A shot counts as assisted when released this long after the catch. [measured]
// docs/TOUCH_TARGETS.md, assist credit by time and dribbles, 2015-16.
export const ASSIST_WINDOW_SECONDS = 2.5;

// Seconds each action takes, drawn evenly between the two ends.
// Bring-up: [measured] the ball crosses half court with 19.5 s left on average
// (2015-16 half-court windows), so 4.5 s are used.
export const TOUCH_BRING_UP_SECONDS = [3.0, 6.0] as const;
// After a made shot the game clock runs while the ball is taken out, but the
// shot clock waits for the inbound catch. It stops instead near the end of a
// period. [design] No source here times it; sane range 1-4 s. The cutoffs are
// NBA rules: the last minute of a period, the last two of the fourth and overtime.
export const TOUCH_INBOUND_SECONDS = 3.5;
export const CLOCK_STOPS_ON_MAKES_SECONDS = { early: 60, late: 120 } as const;
// The rest are [design], set so the first touch runs about 3.7 s after crossing,
// later ones about 2.1 s, and the half court about 10.6 s ([measured], same
// source). S4.4 shortened holds: with fewer early trips to the line, possessions
// ran long and too many shots came late. S4.5a lengthened them a little, because more
// breaks had made the game too fast, and S4.5b again, because screens and cuts find shots
// sooner. Sane ranges: within 0.8 s of each end. Every minimum is >= 0.4.
export const TOUCH_HOLD_SECONDS = [1.0, 2.45] as const;
export const TOUCH_DRIVE_SECONDS = [1.0, 2.2] as const;
export const TOUCH_RELEASE_SECONDS = [0.3, 1.3] as const; // decision to letting a pass go
export const TOUCH_FLIGHT_SECONDS = 0.6;                  // release to catch
export const TOUCH_SHOOT_SECONDS = [0.4, 1.0] as const;
// A shot can still be hurried off with this little time left. [design] 0.2-0.5.
export const TOUCH_MIN_SHOT_SECONDS = 0.3;

// Dribbles follow from time held, without a roll: none while settling after a
// catch, then a steady rate. [design] Together near the measured 2.35 dribbles
// in a 3.06 s touch. Sane ranges 0.5-1.5 and 0.8-1.6.
export const TOUCH_SETTLE_SECONDS = 0.9;
export const TOUCH_DRIBBLES_PER_SECOND = 1.1;

// Points a half-court possession is expected to score from here, by seconds
// left (index = second, read between points). [design] Falls to zero at a
// violation. scripts/measure-touch-baseline.ts compares it with what those
// possessions went on to score: within 0.1 from 7 seconds up, but 0.15-0.35 too
// low from 2 to 7 seconds, where late shots score better than they should until
// S4.4 adds help defense. Raising it there makes players wait even longer.
export const TOUCH_CONTINUE_VALUE = [
  0, 0.20, 0.50, 0.70, 0.81, 0.88, 0.93, 0.97, 1.00, 1.02, 1.04, 1.06, 1.08,
  1.10, 1.11, 1.12, 1.13, 1.14, 1.15, 1.15, 1.16, 1.16, 1.16, 1.16, 1.16,
] as const;
// Extra points while a defender is behind. [design] Sane ranges 0.03-0.12, 0.10-0.30.
export const TOUCH_ADVANTAGE_VALUE: Record<Advantage, number> = { none: 0, half: 0.06, beaten: 0.18 };

// How strongly a better option is preferred, per point of expected value, at
// average offensiveIQ, and how much IQ changes that. [design] 0 would ignore
// value; very large values would always take the best. Sane ranges 2-8, 0.2-0.8.
export const TOUCH_CHOICE_SHARPNESS = 5;
export const TOUCH_CHOICE_IQ_COEF = 0.5;

// Starting weight of each option before value, usage and tendency move it.
// [design] The main levers on passes, drives and shot timing. Only their ratios
// matter; `pass` is shared across the teammates. Sane range 0.1-15 each.
export const TOUCH_BASE_WEIGHT = { shoot: 0.5, drive: 3.55, pass: 5.85, hold: 15 } as const;
// The player bringing the ball up sets the play before acting. [design] 1-5.
export const TOUCH_INITIATE_HOLD_MULT = 3.2;
// Each hold makes another one in the same touch less likely, so nobody dribbles
// the clock away. [design] 0.5-1; at 1 touch lengths have no memory.
export const TOUCH_REPEAT_HOLD_MULT = 0.70;
// Poor handlers give it up sooner, per 40 points of ballHandling. [design] 0-1.
export const TOUCH_HOLD_SKILL_COEF = 0.8;
export const TOUCH_HOLD_SKILL_MIN = 0.2;
// How firmly the best handlers bring the ball up: the power on handling times
// passing. [design] 1-4.
export const TOUCH_BRING_UP_FOCUS = 2;
// Whose job it is, whatever the ratings say: some centers rate above their
// guards as handlers. [design] Falls from guards to centers, 0-1.
export const TOUCH_BRING_UP_POSITION: Record<Position, number> = { PG: 1, SG: 0.8, SF: 0.6, PF: 0.35, C: 0.12 };
// Nobody backs out of the paint after beating their man unless there is nothing
// on. [design] 0-1.
export const TOUCH_BACK_OUT_MULT = 0.15;
// How firmly standing matchups follow the S3.b1 fit between scorer and defender:
// the power on those weights. They were fitted to who guards each shot, which
// includes switches; a coach's plan is more deliberate. [design] 1-4.
export const TOUCH_MATCHUP_FOCUS = 2;
// Size counts beside position. A player this tall (inches) is a big whatever the
// listing says, and is kept off guards; at 83 it would catch wings such as Kevin
// Durant. [design] 82-86. A gap in height past the free few inches makes a
// pairing less likely, per inch, down to the minimum. [design] 0-0.2, 0.1-1.
export const TOUCH_BIG_HEIGHT = 84;
export const TOUCH_SIZE_GAP_FREE = 3;
export const TOUCH_SIZE_GAP_COEF = 0.1;
export const TOUCH_SIZE_GAP_MIN = 0.3;
// Someone who has driven into the paint is there to finish. [design] 1-10.
export const TOUCH_FINISH_MULT = 3;
// Before the set has reached the player it is for, nobody else looks for a shot
// unless a defender is behind. [design] 0.1-1.
export const TOUCH_EARLY_SHOT_MULT = 0.25;
// The first pass looks for the player the set is for. [design] 1-8.
export const TOUCH_SET_TARGET_MULT = 4;
// Throwing it straight back is less likely than finding someone new. [design] 0.2-1.
export const TOUCH_RETURN_PASS_MULT = 0.5;
// Attacking again after being stopped in the same touch. [design] 0.1-1.
export const TOUCH_REPEAT_DRIVE_MULT = 0.35;
// The set decides which action starts the possession: a drive, a screen, a post-up,
// a cut, and so on, for the player it is for. This is how much more likely that
// action is until it has happened. [design] 1-30.
export const TOUCH_SET_ACTION_MULT = 8;
// With less than this on the shot clock the set is given up and anyone may act. [design] 8-16.
export const TOUCH_SET_GIVEN_UP_SECONDS = 11;
// A player's drive weight follows how often they isolate or run pick-and-roll,
// against the league average of the two (pool mean, 582 players). [design] coef 0-1.
export const TOUCH_DRIVE_TENDENCY_MEAN = 0.229;
export const TOUCH_DRIVE_TENDENCY_COEF = 0.6;
// Drives: chance of each result for an average handler against an average
// defender, moved by the rating gap (per 40 points). A drive is stopped in what
// remains. [design] About 48 unstopped drives per team-game is the measured
// volume. Sane ranges 0.1-0.4 for the bases, 0-0.3 for the coefficients.
export const TOUCH_DRIVE_BEATEN_BASE = 0.24;
export const TOUCH_DRIVE_BEATEN_COEF = 0.18;
export const TOUCH_DRIVE_HALF_BASE = 0.32;
export const TOUCH_DRIVE_HALF_COEF = 0.08;
// Attacking a defender who is already late. [design] 0-0.3.
export const TOUCH_DRIVE_ADVANTAGE_BONUS: Record<Advantage, number> = { none: 0, half: 0.08, beaten: 0.16 };
export const TOUCH_DRIVE_CHANCE_MIN = 0.03;
export const TOUCH_DRIVE_CHANCE_MAX = 0.60;

// A quick swing with no advantage sometimes catches the defense moving.
// [design] Held at most this long; chance 0-0.2.
export const TOUCH_SWING_SECONDS = 1.5;
export const TOUCH_SWING_CREATE_PROB = 0.10;

// --- Help, rotation and double-teams (S4.4). The data on when help comes is weak
// (docs/TOUCH_TARGETS.md, limits), so these are [design] unless marked.

// Chance a teammate steps in when a drive gets half a step or beats the
// defender, at the average helpDefenseAggression of 0.5. A catch in the paint draws
// help on the same terms, and `none` is for one with the defense set. Sane ranges 0-0.4, 0.1-0.7, 0.4-0.95.
export const TOUCH_HELP_CHANCE: Record<Advantage, number> = { none: 0.2, half: 0.55, beaten: 0.9 };
export const TOUCH_HELP_CHANCE_MAX = 0.98;
// Who steps in: rim protectors and tall, smart defenders first, and not whoever
// is on a dangerous shooter. Per 40 rating points, per inch over the pool's mean
// height, and per unit of openManWeight. Sane ranges 0-6, 0-3, 0-0.3, 0-5.
export const TOUCH_HELPER_RIM_COEF = 4;
export const TOUCH_HELPER_IQ_COEF = 0.5;
export const TOUCH_HELPER_SIZE_COEF = 0.15;
export const TOUCH_HELPER_THREAT_COEF = 1;
export const TOUCH_HELPER_MIN = 0.08;
// Exponent on how suited each is, so one rim protector does most of the helping. Sane range 1-4.
export const TOUCH_HELPER_FOCUS = 2.5;
export const TOUCH_MEAN_HEIGHT = 78.6; // [measured] pool mean, 582 players
// The handler looks first for the teammate the helper left. [design] 1-5.
export const TOUCH_OPEN_MAN_MULT = 2.2;
// After the ball leaves, the two defenders trade men this often instead of
// recovering to their own. Sane ranges 0.1-0.6, 0.5-1.
export const TOUCH_SWAP_CHANCE = 0.35;
export const TOUCH_SWAP_CHANCE_SWITCHING = 0.85;
// Doubling starts to be worth it at this usage against the five on the floor,
// and is fully worth it here. Sane ranges 0.8-1.1, 1.1-1.6.
export const TOUCH_DOUBLE_USAGE_FROM = 0.95;
export const TOUCH_DOUBLE_USAGE_FULL = 1.35;

// --- Losing the ball (S4.4). Chances per action for average players, sized to
// the turnover types in docs/TOUCH_TARGETS.md. [design]
//
// Pass: stolen by the receiver's defender or by someone in the lane, or thrown
// away. `guard` is the receiver's defender's part of the chance; the rest is
// shared by the other defenders. Sane ranges 0.005-0.05, 0.002-0.03, 0.3-0.9.
export const TOUCH_PASS_LOSS = { stolen: 0.0215, out: 0.0070, guard: 0.5 } as const;
// A pass into the paint has further to go through more bodies; so does one out
// of a double-team. Sane range 1-3 each.
export const TOUCH_PASS_TO_PAINT_MULT = 1.8;
export const TOUCH_DOUBLED_LOSS_MULT = 1.8;
// Drive: stripped by the man on the ball or by whoever steps in, lost out of
// bounds, a travel, or a charge. Charges are [measured] at 0.35 per team-game. Sane range 0-0.04 each.
export const TOUCH_DRIVE_LOSS = { onBall: 0.0200, helper: 0.006, out: 0.006, travel: 0.004, charge: 0.0042 } as const;
// Of the charges, how many the help defender takes. Sane range 0.3-0.9.
export const TOUCH_CHARGE_BY_HELPER = 0.6;
// Hold: stripped by the man on the ball, lost out of bounds, or a travel. Sane range 0-0.01 each.
export const TOUCH_HOLD_LOSS = { onBall: 0.0032, out: 0.0010, travel: 0.0008 } as const;
// How much hands and a good read raise a defender's chance, and how much skill
// and a good read lower the handler's, per 40 rating points. Sane ranges 0-2 each.
export const TOUCH_STEAL_COEF = 1.5;
export const TOUCH_STEAL_IQ_COEF = 0.3;
export const TOUCH_STEAL_MULT_MIN = 0.1;
export const TOUCH_STEAL_MULT_MAX = 3;
export const TOUCH_CARE_COEF = 0.5;
export const TOUCH_CARE_MULT_MIN = 0.4;
export const TOUCH_CARE_MULT_MAX = 1.8;

// --- Fouls away from a shot (S4.4), per action. [design] split, sized so that
// with loose-ball fouls, which come with rebounds since S4.5a, they total the
// [measured] 7.05 per team-game. The `pass` rate, for fouls away from the ball,
// carried the loose-ball ones until then. Fewer drives and no up-front roll on a
// break had left the total at 5.7, so all three went up. `post` is backing a defender down. Sane range 0-0.05 each.
export const TOUCH_FOUL_CHANCE = { hold: 0.0076, drive: 0.029, pass: 0.0045, post: 0.025 } as const;
// A smart defender fouls less, per 40 points of defensiveIQ. Sane range 0-1.
export const TOUCH_FOUL_IQ_COEF = 0.4;

// --- How open a shot is (S4.4). The four levels stand for the NBA's distance to
// the closest defender: open 6+ feet, lightly contested 4-6, contested 2-4,
// heavily contested 0-2. The mapping was fixed before tuning.
//
// Each cut is where the chance of being at least that open is even, on a scale
// that everything below moves. Twos and threes start apart, because 49.3% of
// threes are open and 7.2% of twos ([measured]). The cuts began as the NBA shares
// in log-odds; the first two for threes were then lowered about 0.4 to offset
// the terms below. [design] within 1 of the log-odds.
export const TOUCH_OPEN_CUTS: Record<'two' | 'three', readonly [number, number, number]> = {
  two: [2.56, 0.91, -1.45], three: [-0.40, -2.30, -4.70],
};
// The rest is [design], on the same scale. How the shot came: off the catch or
// off the dribble (nobody dribbles into much room). Sane range -1 to 1.
export const TOUCH_OPEN_CATCH = 0.35;
export const TOUCH_OPEN_DRIBBLE = -0.45;
// Where the defender is. Sane range -2 to 2.
export const TOUCH_OPEN_ADVANTAGE: Record<Advantage, number> = { none: -0.25, half: 0.45, beaten: 1.3 };
export const TOUCH_OPEN_HELPER = -0.1; // a helper who stepped in front
export const TOUCH_OPEN_DOUBLED = -1.2;
// A set defense closes the gaps as the clock runs down: under 7 seconds, under 4.
// The last is large because the rush penalty alone left late shots far too good. Sane range -6 to 0.
export const TOUCH_OPEN_LATE = [0, -1.0, -5.0] as const;
export const TOUCH_LATE_SECONDS = 7;
// A better, more athletic defender gets there sooner, per 40 rating points; team
// pressure counts on the same footing as before. Sane range 0-1.5.
export const TOUCH_OPEN_SKILL_COEF = 0.6;
// Keeps league shooting where BASE_FG_PCT_BY_ZONE was tuned: the average contest
// effect under the old rules, advantage bonus included, less that under the new
// ones. [measured] over 900 engine games. Afterwards unblocked shots went in at
// 52.7% on twos and 38.4% on threes, against 53.8% and 38.6% before S4.4. Sane
// range within 0.08 of zero. S4.5b added what the old bonus by play label was worth on
// average, 1.7 points on twos and 2.4 on threes [measured] over 200 engine games and
// S4.5a's record, when that bonus was removed.
export const TOUCH_CONTEST_SHIFT: Record<'two' | 'three', number> = { two: 0.065, three: -0.008 };

// --- Blocks (S4.4). Chance for an average shot blocker on a contested shot,
// times how close they got, times a response to the block rating (per 40 points)
// and the height gap (per inch). [design] The response is far steeper than the
// old one: centers block 3.2 times as many shots as point guards on ratings only
// 1.5 times as high. Sane ranges 0-0.2, 0-3, 1-6, 0-0.15.
export const TOUCH_BLOCK_BASE: Record<ShotZone, number> = {
  rim: 0.070, short_midrange: 0.040, long_midrange: 0.05, corner_three: 0.02, above_break_three: 0.02, deep_three: 0.02,
};
export const TOUCH_BLOCK_BY_CONTEST = { open: 0, lightly_contested: 0.5, contested: 1, heavily_contested: 1.3 } as const;
export const TOUCH_BLOCK_COEF = 4;
// Above average the response bends upward, so the few elite rim protectors stand apart. Sane range 0-30.
export const TOUCH_BLOCK_ELITE_COEF = 2;
export const TOUCH_BLOCK_SIZE_COEF = 0.08;
export const TOUCH_BLOCK_MIN = 0.05;
export const TOUCH_BLOCK_MAX = 0.6; // ceiling on the chance itself. Sane range 0.2-0.7
// Contact also needs someone close. [design] Averages near 1 over all twos. Sane range 0-2.5.
export const TOUCH_FOUL_BY_CONTEST = { open: 0.15, lightly_contested: 0.65, contested: 1.05, heavily_contested: 1.5 } as const;

// --- Screens, handoffs, cuts and post-ups (S4.5b). No free source times any of
// this, says how teams cover screens, or counts screens away from the ball, so all
// of it is [design] unless marked. Weights are on the scale of TOUCH_BASE_WEIGHT.

// On-ball screens. The only counts are from 2015-16 and were never checked against
// official ones: about 1.05 per half-court possession, 10% of them switched.
// How keen a handler is to call for one, by how often they run pick-and-roll
// against the league average (pool mean, 582 players); the base is what everyone has.
// Sane ranges 0.5-20, 0-1.
export const TOUCH_SCREEN_WEIGHT = 3.3;
export const TOUCH_SCREEN_TENDENCY_BASE = 0.4;
export const TOUCH_SCREEN_TENDENCY_MEAN = 0.156;
export const TOUCH_REPEAT_SCREEN_MULT = 0.35;             // a second one in the same touch. 0-1
export const TOUCH_SCREEN_SECONDS = [0.8, 2.0] as const;  // coming off it. 0.5-3
// Who sets it: how often they screen, never less than the minimum, and size per
// inch over the league mean. Sane ranges 0.005-0.05, 0-0.2.
export const TOUCH_SCREENER_MIN = 0.01;
export const TOUCH_SCREENER_SIZE_COEF = 0.08;
// How the defense plays it. A switch is less likely per inch between the two
// defenders; a trap is likelier against a shooter, per 40 points. The big drops
// back otherwise. Sane ranges 0.1-0.5, 0.6-1, 0-0.06, 0-0.1, 0-3.
export const TOUCH_SWITCH_CHANCE = 0.30;
export const TOUCH_SWITCH_CHANCE_SWITCHING = 0.90;
export const TOUCH_SWITCH_SIZE_COEF = 0.025;
export const TOUCH_TRAP_CHANCE = 0.04;
export const TOUCH_TRAP_THREAT_COEF = 1.5;
// With the big back, how often the defender on the ball ends up behind the play. Sane range 0.3-0.95.
export const TOUCH_SCREEN_HALF_CHANCE = 0.75;
// Coming off it with the defense sorting itself out: pull up, or attack. Sane range 0.5-10 each.
export const TOUCH_SCREEN_SHOOT_MULT = 4.5;
export const TOUCH_SCREEN_DRIVE_MULT = 2.5;
// The big who dropped is the likeliest to meet a drive. Sane range 1-5.
export const TOUCH_DROP_HELPER_MULT = 2.5;
// Rolling or popping follows where the screener shoots from, and how well, per 40 points. 0-0.5.
export const TOUCH_POP_SHOOTING_COEF = 0.2;
// Illegal screens, per screen on or off the ball. The league has 1.13 offensive
// fouls per team-game that are not charges [measured], and does not say how many
// were screens; screeners get them all here. Sane range 0-0.03.
export const TOUCH_ILLEGAL_SCREEN_CHANCE = 0.012;

// Passes to someone on the move: to the roll man, a cutter, a shooter coming off a
// screen, someone taking a handoff, or the post. Each is shared by how often the
// player does it against the league average (pool means). Sane range 0-30 each.
export const TOUCH_MOVE_WEIGHT = { roll: 0.55, cut: 0.12, offScreen: 0.38, handoff: 0.46, post: 0.145 } as const;
export const TOUCH_CUT_TENDENCY_MEAN = 0.095;
export const TOUCH_OFF_SCREEN_TENDENCY_MEAN = 0.034;
export const TOUCH_HANDOFF_TENDENCY_MEAN = 0.044;
export const TOUCH_HANDOFF_GIVER_MEAN = 0.074;
export const TOUCH_POST_TENDENCY_MEAN = 0.034;
// A cut is worth trying when the defense is looking elsewhere. Sane range 0-3 each.
export const TOUCH_CUT_WHEN: Record<Advantage, number> = { none: 0.5, half: 1.2, beaten: 2 };
// Chance a cutter gets clean away, by how far behind the defense already is, and
// how athleticism against the defender's reading and feet moves it, per 40 points.
// Half a step otherwise. Sane ranges 0-1, 0-0.5.
export const TOUCH_CUT_BEATEN_BASE: Record<Advantage, number> = { none: 0.25, half: 0.4, beaten: 0.55 };
export const TOUCH_CUT_BEATEN_COEF = 0.2;
// Coming off a teammate's screen away from the ball; level otherwise. Sane range 0-1 each.
export const TOUCH_OFF_SCREEN_OPEN = { beaten: 0.12, half: 0.48 } as const;
// Someone who caught it on the move is there to shoot. Sane range 0.5-6.
export const TOUCH_MOVING_SHOOT_MULT = 9;
// The moment of the catch, before the defender is set: shoot it, go, or finish a
// roll or cut. Sane ranges 0.5-6, 0.5-6, 1-15.
export const TOUCH_CATCH_MULT = { shoot: 2.55, drive: 1.3, finish: 8 } as const;
// Handing it over is safer than throwing it. Sane range 0.1-1.
export const TOUCH_HANDOFF_LOSS_MULT = 0.4;

// Post-ups. `take` is a player with the ball backing their own man down; `backDown`
// is doing it, or doing it again, from the post. Sane range 0-20 each.
export const TOUCH_POST_WEIGHT = { take: 0.12, backDown: 3.5 } as const;
export const TOUCH_REPEAT_POST_MULT = 0.4;                // each time after the first. 0-1
export const TOUCH_POST_SHOOT_MULT = 9;                   // turning to shoot. 0.5-10
export const TOUCH_POST_SECONDS = [0.9, 2.2] as const;    // 0.5-4
// How a back-down goes, for an even matchup, moved by strength and skill inside per
// 40 points and by height per inch. Held off otherwise. Sane ranges 0-0.4, 0-0.5, 0-0.5, 0-0.1, 0.3-0.9.
export const TOUCH_POST_BEATEN_BASE = 0.16;
export const TOUCH_POST_HALF_BASE = 0.36;
export const TOUCH_POST_COEF = 0.3;
export const TOUCH_POST_SIZE_COEF = 0.04;
export const TOUCH_POST_CHANCE_MAX = 0.6;
// Losing it there. [measured] 6% of post touches end in a turnover, passes included. Sane range 0-0.04 each.
export const TOUCH_POST_LOSS = { onBall: 0.016, out: 0.006, travel: 0.005, charge: 0.004 } as const;

// --- After an offensive rebound (S4.5a).

// Going straight back up: seconds from the rebound to the release. [design]
// Quicker than a set shot. Sane range 0.2-1.5 at each end.
export const TOUCH_PUTBACK_SECONDS = [0.3, 0.9] as const;
// How much the rebounder wants to, before its worth moves it. [design] Set so that
// about 4.7 rebounders per team-game shoot within 3 seconds, the [measured]
// number. Sane range 1-60, on the scale of TOUCH_BASE_WEIGHT.
export const TOUCH_PUTBACK_WEIGHT = 50;
// How much more the rebounder looks to kick it out while the defense is still
// collapsed. [design] The aim is that about a quarter of quick second shots are
// threes ([measured] 23%); going back up more often left 13%. Sane range 1-20.
export const TOUCH_SCRAMBLE_PASS_MULT = 12;
// Openness for a putback: bodies all around the rim, whoever is guarding the
// rebounder. [design] Sane range -4 to 0; [measured] such shots go in 57%.
export const TOUCH_OPEN_CROWD = -3;
// Contact in that crowd is seldom called, against other shots as closely
// contested. [measured] About 0.8 shooting fouls per team-game within 3 seconds
// of 10.8 offensive rebounds, near 21% of unblocked misses. Sane range 0.1-1.
export const TOUCH_PUTBACK_FOUL_MULT = 0.25;

// --- Fast breaks (S4.5a). A break is played in the same loop: the player who won
// the ball pushes it, throws it ahead or hands it to a guard, and the defense is
// not set yet. No free source times any of this, so all of it is [design] unless
// marked. `near` is a ball won away from the rim it was attacking, so close to
// half court; `far` is one won in the paint: a rebound, or a steal in there.

// Seconds after the ball is won when the defense is set, whatever has happened,
// and the possession goes on in the half court. Sane range 6-8.5.
export const TOUCH_BREAK_SECONDS = 7.5;
// Bringing it over half court on the run. The far range is wide on purpose, from a
// sprint to a jog: a narrow one put nearly every shot 5 to 7 seconds after the
// rebound. With the longest hand-off it still beats the eight-second rule. Sane range 0.5-6.1.
export const TOUCH_PUSH_SECONDS = { near: [1.0, 2.7], far: [1.0, 6.1] } as const;
// Throwing it ahead: from the decision to letting it go. After a rebound someone
// usually has to run the floor first, unless they had already gone. Sane range 0.2-4.
export const TOUCH_AHEAD_SECONDS = { near: [0.3, 1.3], far: [0.6, 3.2] } as const;
// How far behind the defense starts; otherwise it is level. Sane range 0-1 each.
export const TOUCH_BREAK_START = { near: { beaten: 0.55, half: 0.35 }, far: { beaten: 0.25, half: 0.45 } } as const;
// Every so many seconds the defense gets back a level. Sane range 1-4.
export const TOUCH_BREAK_FADE_SECONDS = 2.5;
// Chance the player with the ball is picked up by whoever is nearest instead of
// their own man. Those two trades of men last for the possession. Sane range 0-0.6.
export const TOUCH_BREAK_TRADE_CHANCE = { near: 0.35, far: 0.2 } as const;
// Starting weights on the run, on the scale of TOUCH_BASE_WEIGHT. In the
// backcourt: push it, hand it to a guard, throw it ahead. Over half court: shoot,
// attack, pass, or stop and wait for the others. The passes set how many touches a
// break has: the league has 212 in the front court in all. Sane range 0.01-30 each.
export const TOUCH_BREAK_WEIGHT = { push: 6, outlet: 2, ahead: 0.24, shoot: 0.7, drive: 6, pass: 0.02, hold: 1.1 } as const;
// A look for the player the break is for, and for someone running to the rim, for
// a player who runs at the league average rate (pool mean, 582 players). Sane range 0.2-5.
export const TOUCH_BREAK_TARGET_MULT = 1.5;
export const TOUCH_BREAK_PAINT_MULT = 1;
export const TOUCH_RUN_TENDENCY_MEAN = 0.206;
// Playing fast loses the ball more often, and fewer defenders are back to help.
// Sane ranges 0.8-2.5, 0.2-1.
export const TOUCH_BREAK_LOSS_MULT = 1.3;
export const TOUCH_BREAK_HELP_MULT = 0.6;
// A shot or drive that starts this soon after the catch is a spot-up, when plays
// are labelled. [design], from the NBA's catch-and-shoot limit. For reporting
// only, and fixed for S4.5: never move it to change the mix.
export const SPOT_UP_SECONDS = 2;

// SUPERSEDED: coarse hand-set league averages, kept only for reference. The
// calibration oracle is now the derived TARGETS table in
// scripts/profile-engine.ts (from scripts/derive-league-targets.ts;
// provenance in docs/LEAGUE_TARGETS.md). No code consumes this constant —
// do not tune against it.
export const LEAGUE_AVG = {
  pace: 100,
  pointsPerGame: 112,
  fieldGoalPct: 0.471,
  threePointPct: 0.365,
  freeThrowPct: 0.781,
  turnoversPerGame: 14,
  reboundsPerGame: 44,
  assistsPerGame: 25,
  stealsPerGame: 7.5,
  blocksPerGame: 5,
  foulsPerGame: 20,
};
