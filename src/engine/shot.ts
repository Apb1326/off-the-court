import { Player } from '@/models/player';
import { ContestLevel, ShotZone, PlayType } from '@/models/game';
import { SeededRNG } from '@/lib/rng';
import { getEffectiveRating } from './fatigue';
import {
  BASE_FG_PCT_BY_ZONE,
  PLAY_TYPE_EFFICIENCY_MOD,
  SHOOTING_FOUL_RATE_ON_MAKE,
  SHOOTING_FOUL_RATE_ON_MISS,
  DRAW_FOUL_MEAN,
  DRAW_FOUL_COEF,
  DRAW_FOUL_MAX,
  POINTS_BY_ZONE,
  FT_LEAGUE_AVG_PCT,
  FT_PCT_SLOPE,
  FT_SIM_PCT_MIN,
  FT_SIM_PCT_MAX,
  BLOCK_BASE_RATE,
  S3B2_INTERIOR_WEIGHT_BY_ZONE,
  TOUCH_BLOCK_BASE,
  TOUCH_BLOCK_BY_CONTEST,
  TOUCH_BLOCK_COEF,
  TOUCH_BLOCK_ELITE_COEF,
  TOUCH_BLOCK_MAX,
  TOUCH_BLOCK_MIN,
  TOUCH_BLOCK_SIZE_COEF,
  TOUCH_CONTEST_SHIFT,
  TOUCH_FOUL_BY_CONTEST,
} from './constants';

export type { ContestLevel } from '@/models/game';

const CONTEST_MODIFIER: Record<ContestLevel, number> = {
  open: 0.06,
  lightly_contested: 0,
  contested: -0.04,
  heavily_contested: -0.10,
};

export function ratingToModifier(rating: number): number {
  // Sigmoid-like curve: rating 40 (avg) -> 0, rating 80 -> +0.10625, rating 1 -> -0.1031.
  // The shooter and defender modifiers compound on every shot, so the per-side
  // swing is kept modest — otherwise an elite-vs-poor mismatch produces shot
  // probabilities far outside what real NBA efficiency gaps support, which in
  // turn inflates blowout margins (calibrated vs real games, ~11 pt avg margin).
  const centered = (rating - 40) / 40; // -1 to +1
  return centered * 0.085 * (1 + 0.25 * Math.abs(centered));
}

function getShooterRating(player: Player, zone: ShotZone): number {
  switch (zone) {
    case 'rim':
      return player.ratings.interiorScoring;
    case 'short_midrange':
    case 'long_midrange':
      return player.ratings.midrangeShooting;
    case 'corner_three':
    case 'above_break_three':
    case 'deep_three':
      return player.ratings.outsideShooting;
  }
}

/** Pure raw-rating blend; fatigue is deliberately applied after this step. */
export function blendDefenderRating(
  perimeterDefense: number,
  interiorDefense: number,
  interiorWeight: number,
): number {
  return perimeterDefense * (1 - interiorWeight) + interiorDefense * interiorWeight;
}

export function getDefenderRating(defender: Player, zone: ShotZone): number {
  return blendDefenderRating(
    defender.ratings.perimeterDefense,
    defender.ratings.interiorDefense,
    S3B2_INTERIOR_WEIGHT_BY_ZONE[zone],
  );
}

export function getDefenderModifier(
  defender: Player,
  defenderFatigue: number,
  zone: ShotZone,
): number {
  const rawBlend = getDefenderRating(defender, zone);
  return -ratingToModifier(getEffectiveRating(rawBlend, defenderFatigue));
}

export const CONTEST_LEVELS: readonly ContestLevel[] = ['open', 'lightly_contested', 'contested', 'heavily_contested'];

/** Cumulative percent cutoffs for the first three contest levels; the rest is heavily contested. */
function contestCutoffs(defender: Player, defenderFatigue: number, pressureBonus: number): readonly [number, number, number] {
  const defIQ = getEffectiveRating(defender.ratings.defensiveIQ, defenderFatigue);
  const athleticism = getEffectiveRating(defender.ratings.athleticism, defenderFatigue);
  // Team defensive pressure makes contests tougher (or softer) on every shot.
  const contestSkill = (defIQ + athleticism) / 2 + pressureBonus * 100;
  if (contestSkill > 60) return [10, 30, 70];
  if (contestSkill > 40) return [20, 50, 80];
  return [30, 60, 85];
}

export function determineContestLevel(
  defender: Player,
  defenderFatigue: number,
  rng: SeededRNG,
  pressureBonus: number = 0,
): ContestLevel {
  const cutoffs = contestCutoffs(defender, defenderFatigue, pressureBonus);
  const roll = rng.next() * 100;
  const level = cutoffs.findIndex((c) => roll < c);
  return CONTEST_LEVELS[level === -1 ? 3 : level];
}

export interface ShotResult {
  made: boolean;
  points: number;
  zone: ShotZone;
  fouled: boolean;
  blocked: boolean;
  contestLevel: ContestLevel;
}

export interface ShotContext {
  /** Team defensive pressure toughening contests (from defensivePressure). */
  pressureBonus?: number;
  /** The shooter is being double-teamed — extra contest, lower make. */
  doubleTeamed?: boolean;
  /** Live momentum swing for the shooting team (small, +/-). */
  momentum?: number;
  /** Multiplier on shooting-foul rate from defensive aggressiveness. */
  foulMult?: number;
  /**
   * Shot-quality bonus from a possession that developed and CASHED an advantage
   * (a kick-out off a double-team, a drive-and-kick off a collapsed defense).
   * Additive to make probability, already capped by the chain. On perimeter
   * shots it is scaled by the finisher's own shooting so an "open" look only
   * helps a shooter who can punish it — an open three for a non-shooter is not a
   * good shot.
   */
  advantageBonus?: number;
  /**
   * Late-shot-clock rush: the shot is forced under the shot-clock pressure
   * threshold (the alternative is a violation), so it is a worse look. Additive,
   * negative.
   */
  rushPenalty?: number;
  /**
   * Effort/coasting game-state response (possession.ts): negative for an
   * offense protecting a big lead, positive for a trailing offense pressing.
   * Additive, bounded by COAST_SHOT_EFFORT_MAX, equal-and-opposite around the
   * lead so it is league-aggregate neutral.
   */
  effortMod?: number;
  /**
   * Half-court touches only: the odds of each contest level, open first, worked
   * out from the play (touch/openness.ts). Blocks and fouls then follow from how
   * close the defender got. Unset in transition, where the level is rolled from
   * the defender's ratings alone until S4.5.
   */
  contestOdds?: Record<ShotFamily, readonly number[]>;
}

export type ShotFamily = 'two' | 'three';
export const familyOf = (zone: ShotZone): ShotFamily => (POINTS_BY_ZONE[zone] === 3 ? 'three' : 'two');

/** Make probability at a given contest level: every shot term, additive, then clamped. */
function makeProbability(
  shooter: Player,
  shooterFatigue: number,
  defender: Player,
  defenderFatigue: number,
  zone: ShotZone,
  playType: PlayType,
  contestLevel: ContestLevel,
  shooterForm: number,
  ctx: ShotContext,
): number {
  const basePct = BASE_FG_PCT_BY_ZONE[zone];
  const shooterMod = ratingToModifier(getEffectiveRating(getShooterRating(shooter, zone), shooterFatigue));
  const defenderMod = getDefenderModifier(defender, defenderFatigue, zone);
  const fatigueMod = -0.08 * shooterFatigue;
  const playTypeMod = PLAY_TYPE_EFFICIENCY_MOD[playType];
  // The touch loop has its own mix of levels; the shift keeps league shooting where the bases were tuned.
  const contestMod = CONTEST_MODIFIER[contestLevel] + (ctx.contestOdds ? TOUCH_CONTEST_SHIFT[familyOf(zone)] : 0);
  // Per-game "hot/cold" form: shifts a player's accuracy for the whole game.
  // Threes swing more than twos (streaky shooting), interior is steadiest.
  const formScale = zone === 'rim' ? 0.5 : POINTS_BY_ZONE[zone] === 3 ? 1.3 : 1.0;
  const formMod = shooterForm * formScale;
  // A double-team meaningfully lowers shot quality; momentum nudges it.
  const doubleMod = ctx.doubleTeamed ? -0.08 : 0;
  const momentumMod = (ctx.momentum ?? 0) * formScale;
  // Advantage cashed by ball movement. On a three the "open" value is gated on
  // the finisher's outside shooting (an open look only helps a shooter who can
  // punish it); twos take it closer to full since a collapsed defense yields a
  // genuine layup/short look for anyone.
  const advRaw = ctx.advantageBonus ?? 0;
  const isThree = POINTS_BY_ZONE[zone] === 3;
  const advScale = isThree
    ? 0.35 + 0.65 * (getEffectiveRating(getShooterRating(shooter, zone), shooterFatigue) / 80)
    : 1.0;
  const advantageMod = advRaw * advScale;
  // Forced shot under the shot-clock floor.
  const rushMod = ctx.rushPenalty ?? 0;
  // Effort/coasting game-state response (see ShotContext.effortMod).
  const effortMod = ctx.effortMod ?? 0;

  return Math.max(0.05, Math.min(0.95,
    basePct + shooterMod + defenderMod + fatigueMod + playTypeMod + contestMod +
    formMod + doubleMod + momentumMod + advantageMod + rushMod + effortMod
  ));
}

function blockProbability(
  shooter: Player, defender: Player, defenderFatigue: number, zone: ShotZone, level: ContestLevel, ctx: ShotContext,
): number {
  const blockRating = getEffectiveRating(defender.ratings.block, defenderFatigue);
  if (!ctx.contestOdds) return (blockRating / 80) * BLOCK_BASE_RATE * (zone === 'rim' ? 2.0 : zone === 'short_midrange' ? 0.5 : 0.1);
  const skill = (blockRating - 40) / 40;
  const reach = 1 + TOUCH_BLOCK_COEF * skill + TOUCH_BLOCK_ELITE_COEF * Math.max(0, skill) ** 2
    + TOUCH_BLOCK_SIZE_COEF * (defender.height - shooter.height);
  return Math.min(TOUCH_BLOCK_MAX, TOUCH_BLOCK_BASE[zone] * TOUCH_BLOCK_BY_CONTEST[level] * Math.max(TOUCH_BLOCK_MIN, reach));
}

/** Contact is far likelier to spoil a shot than to come with a make. */
function shootingFoulProbability(shooter: Player, zone: ShotZone, made: boolean, level: ContestLevel, ctx: ShotContext): number {
  const base = (made ? SHOOTING_FOUL_RATE_ON_MAKE : SHOOTING_FOUL_RATE_ON_MISS)[zone];
  const draws = 1 + DRAW_FOUL_COEF * (shooter.tendencies.drawFoulRate / DRAW_FOUL_MEAN - 1);
  const contact = ctx.contestOdds ? TOUCH_FOUL_BY_CONTEST[level] : 1;
  return Math.min(0.9, base * Math.min(DRAW_FOUL_MAX, draws) * contact * (ctx.foulMult ?? 1));
}

/** Pick a contest level from odds that sum to one, open first. */
function pickLevel(odds: readonly number[], roll: number): ContestLevel {
  let left = roll;
  for (let i = 0; i < odds.length - 1; i++) {
    left -= odds[i];
    if (left < 0) return CONTEST_LEVELS[i];
  }
  return CONTEST_LEVELS[odds.length - 1];
}

export function resolveShot(
  shooter: Player,
  shooterFatigue: number,
  defender: Player,
  defenderFatigue: number,
  zone: ShotZone,
  playType: PlayType,
  rng: SeededRNG,
  shooterForm: number = 0,
  ctx: ShotContext = {},
): ShotResult {
  const contestLevel = ctx.contestOdds
    ? pickLevel(ctx.contestOdds[familyOf(zone)], rng.next())
    : determineContestLevel(defender, defenderFatigue, rng, ctx.pressureBonus ?? 0);
  const finalProbability = makeProbability(
    shooter, shooterFatigue, defender, defenderFatigue, zone, playType, contestLevel, shooterForm, ctx);

  // Block check (before shot)
  if (rng.nextBool(blockProbability(shooter, defender, defenderFatigue, zone, contestLevel, ctx))) {
    return { made: false, points: 0, zone, fouled: false, blocked: true, contestLevel };
  }

  const made = rng.nextBool(finalProbability);
  const points = made ? POINTS_BY_ZONE[zone] : 0;
  const fouled = rng.nextBool(shootingFoulProbability(shooter, zone, made, contestLevel, ctx));

  return { made, points, zone, fouled, blocked: false, contestLevel };
}

/**
 * Points a shot is worth before it is taken, with the same terms resolveShot
 * rolls against: contest odds, blocks, makes, fouls and free throws. A miss
 * keeps the chance of an offensive rebound, worth `secondChance` points: one
 * figure off the rim, another after a block. Rebounds of missed free throws are
 * left out; the offense wins about 0.3 a game.
 */
export function expectedShotPoints(
  shooter: Player,
  shooterFatigue: number,
  defender: Player,
  defenderFatigue: number,
  zone: ShotZone,
  playType: PlayType,
  shooterForm: number,
  ctx: ShotContext,
  secondChance: { miss: number; block: number },
): number {
  const ft = freeThrowProbability(shooter, shooterFatigue);
  const worth = POINTS_BY_ZONE[zone];
  let odds = ctx.contestOdds?.[familyOf(zone)];
  if (!odds) {
    const [open, light, contested] = contestCutoffs(defender, defenderFatigue, ctx.pressureBonus ?? 0).map((c) => c / 100);
    odds = [open, light - open, contested - light, 1 - contested];
  }
  let value = 0;
  for (let i = 0; i < odds.length; i++) {
    if (odds[i] === 0) continue;
    const level = CONTEST_LEVELS[i];
    const make = makeProbability(shooter, shooterFatigue, defender, defenderFatigue, zone, playType, level, shooterForm, ctx);
    const block = blockProbability(shooter, defender, defenderFatigue, zone, level, ctx);
    const foulOnMake = shootingFoulProbability(shooter, zone, true, level, ctx);
    const foulOnMiss = shootingFoulProbability(shooter, zone, false, level, ctx);
    const unblocked = make * (worth + foulOnMake * ft)
      + (1 - make) * (foulOnMiss * worth * ft + (1 - foulOnMiss) * secondChance.miss);
    value += odds[i] * ((1 - block) * unblocked + block * secondChance.block);
  }
  return value;
}

export function freeThrowProbability(shooter: Player, shooterFatigue: number): number {
  const ftRating = getEffectiveRating(shooter.ratings.freeThrowShooting, shooterFatigue);
  return Math.max(FT_SIM_PCT_MIN, Math.min(
    FT_SIM_PCT_MAX,
    FT_LEAGUE_AVG_PCT + ((ftRating - 40) / 40) * FT_PCT_SLOPE,
  ));
}

export interface FreeThrows {
  made: number;
  attempted: number;
  /** The last one missed, so the ball may be live. */
  lastMissed: boolean;
}

export function resolveFreeThrows(
  shooter: Player,
  shooterFatigue: number,
  attempts: number,
  rng: SeededRNG,
): FreeThrows {
  const ftPct = freeThrowProbability(shooter, shooterFatigue);

  let made = 0;
  let lastMissed = false;
  for (let i = 0; i < attempts; i++) {
    lastMissed = !rng.nextBool(ftPct);
    if (!lastMissed) made++;
  }
  return { made, attempted: attempts, lastMissed };
}
