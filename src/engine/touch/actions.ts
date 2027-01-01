import { Player } from '@/models/player';
import { PassKind } from '@/models/game';
import { SeededRNG } from '@/lib/rng';
import {
  TOUCH_BREAK_LOSS_MULT, TOUCH_CARE_COEF, TOUCH_CARE_MULT_MAX, TOUCH_CARE_MULT_MIN, TOUCH_DOUBLED_LOSS_MULT, TOUCH_DRIVE_ADVANTAGE_BONUS,
  TOUCH_DRIVE_BEATEN_BASE, TOUCH_DRIVE_BEATEN_COEF, TOUCH_DRIVE_CHANCE_MAX, TOUCH_DRIVE_CHANCE_MIN, TOUCH_DRIVE_HALF_BASE,
  TOUCH_DRIVE_HALF_COEF, TOUCH_DRIVE_LOSS, TOUCH_DRIBBLES_PER_SECOND, TOUCH_FOUL_CHANCE, TOUCH_FOUL_IQ_COEF, TOUCH_HOLD_LOSS,
  TOUCH_HANDOFF_LOSS_MULT, TOUCH_PASS_LOSS, TOUCH_PASS_TO_PAINT_MULT, TOUCH_POST_BEATEN_BASE, TOUCH_POST_CHANCE_MAX, TOUCH_POST_COEF, TOUCH_POST_HALF_BASE, TOUCH_POST_LOSS, TOUCH_POST_SIZE_COEF, TOUCH_SETTLE_SECONDS, TOUCH_STEAL_COEF, TOUCH_STEAL_IQ_COEF,
  TOUCH_STEAL_MULT_MAX, TOUCH_STEAL_MULT_MIN,
} from '../constants';
import { Ball, Court } from './court';

/** One decision's rolls. All are drawn, in this order, whatever the decision turns out to be. */
export interface Rolls {
  double: number;  // whether a second defender comes before the player acts
  choice: number;
  time: number;
  result: number;  // ball lost, foul, or how the drive went
  who: number;     // which defender: the thief, the doubler or the helper
  help: number;    // whether help comes to a drive, or whether a swing catches the defense
  recover: number; // whether the defenders trade men once the ball leaves
  coverage: number; // how a screen or handoff is played
  gap: number;      // how open a screen, cut or handoff leaves someone
  roll: number;     // whether the screener rolls or pops
}

export const ROLLS_PER_DECISION = 10;

export function drawRolls(rng: SeededRNG): Rolls {
  return {
    double: rng.next(), choice: rng.next(), time: rng.next(), result: rng.next(), who: rng.next(), help: rng.next(), recover: rng.next(),
    coverage: rng.next(), gap: rng.next(), roll: rng.next(),
  };
}

/** Seconds between two ends, in whole tenths. */
export function seconds([low, high]: readonly [number, number], roll: number, scale = 1): number {
  return Math.round((low + (high - low) * roll) * scale * 10) / 10;
}

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));

/** What a defender's hands and reading of the play are worth, 1 for average. */
function hands(court: Court, d: Player): number {
  return clamp(1 + TOUCH_STEAL_COEF * (court.rating(d, 'steal') - 40) / 40 + TOUCH_STEAL_IQ_COEF * (court.rating(d, 'defensiveIQ') - 40) / 40,
    TOUCH_STEAL_MULT_MIN, TOUCH_STEAL_MULT_MAX);
}

/** How likely this player is to give it away, 1 for average. */
function carelessness(court: Court, p: Player, skill: 'passing' | 'ballHandling'): number {
  return clamp(1 - TOUCH_CARE_COEF * ((court.rating(p, skill) + court.rating(p, 'offensiveIQ')) / 2 - 40) / 40,
    TOUCH_CARE_MULT_MIN, TOUCH_CARE_MULT_MAX);
}

/** The ways an action can lose the ball. Each thief's own chance is their part of `stolen`. */
export interface LossOdds {
  thieves: { defender: Player; chance: number }[];
  stolen: number;
  out: number;
  travel: number;
  charge: number;
  /** All of the above. */
  total: number;
}

function lossOdds(thieves: LossOdds['thieves'], out: number, travel = 0, charge = 0): LossOdds {
  const stolen = thieves.reduce((s, t) => s + t.chance, 0);
  return { thieves, stolen, out, travel, charge, total: stolen + out + travel + charge };
}

/** True when this player's defender has left them to help or double. */
export const isLeftOpen = (ball: Ball, p: Player) => ball.help?.left.id === p.id;

/**
 * A pass is stolen by the receiver's defender or by one of the others in the
 * lane. Nobody is on a receiver left open, so only the lane is a danger.
 */
export function passLoss(court: Court, ball: Ball, receiver: Player, toPaint: boolean, kind?: PassKind): LossOdds {
  const risk = carelessness(court, ball.handler, 'passing') * (kind === 'handoff' ? TOUCH_HANDOFF_LOSS_MULT : 1)
    * (toPaint ? TOUCH_PASS_TO_PAINT_MULT : 1) * (ball.run ? TOUCH_BREAK_LOSS_MULT : 1) * (ball.help?.kind === 'double' ? TOUCH_DOUBLED_LOSS_MULT : 1);
  const stealRisk = TOUCH_PASS_LOSS.stolen * risk * court.input.pressure.stealMult;
  const guard = isLeftOpen(ball, receiver) ? undefined : court.defenderOf(receiver);
  const { defPlayers } = court.input;
  const lane = defPlayers.length > 1 ? (1 - TOUCH_PASS_LOSS.guard) / (defPlayers.length - 1) : 0;
  return lossOdds(defPlayers.map((defender) => ({
    defender, chance: stealRisk * (defender.id === guard?.id ? TOUCH_PASS_LOSS.guard : lane) * hands(court, defender),
  })), TOUCH_PASS_LOSS.out * risk);
}

/** A dribble is stripped by the player guarding it, or by whoever steps in on the drive. */
export function dribbleLoss(court: Court, ball: Ball, action: 'hold' | 'drive' | 'post'): LossOdds {
  const risk = carelessness(court, ball.handler, 'ballHandling') * (ball.help?.kind === 'double' ? TOUCH_DOUBLED_LOSS_MULT : 1)
    * (ball.run ? TOUCH_BREAK_LOSS_MULT : 1);
  const stealRisk = risk * court.input.pressure.stealMult;
  const onBall = court.defenderOf(ball.handler);
  if (action === 'hold') {
    const chance = TOUCH_HOLD_LOSS.onBall * stealRisk;
    const pair = ball.help ? [onBall, ball.help.defender] : [onBall];
    return lossOdds(pair.map((defender) => ({ defender, chance: (chance / pair.length) * hands(court, defender) })),
      TOUCH_HOLD_LOSS.out * risk, TOUCH_HOLD_LOSS.travel * risk);
  }
  if (action === 'post') {
    return lossOdds([{ defender: onBall, chance: TOUCH_POST_LOSS.onBall * stealRisk * hands(court, onBall) }],
      TOUCH_POST_LOSS.out * risk, TOUCH_POST_LOSS.travel * risk, TOUCH_POST_LOSS.charge * risk);
  }
  // A doubled player is stripped by one of the two on them; otherwise anyone might step in.
  const helpers = ball.help ? [{ defender: ball.help.defender, weight: 1 }] : court.helpers(ball.handler);
  const total = helpers.reduce((s, h) => s + h.weight, 0);
  const reach = TOUCH_DRIVE_LOSS.helper * stealRisk * (court.input.defensiveSystem.helpDefenseAggression / 0.5);
  return lossOdds([
    { defender: onBall, chance: TOUCH_DRIVE_LOSS.onBall * stealRisk * hands(court, onBall) },
    ...helpers.map((h) => ({ defender: h.defender, chance: reach * (h.weight / total) * hands(court, h.defender) })),
  ], TOUCH_DRIVE_LOSS.out * risk, TOUCH_DRIVE_LOSS.travel * risk, TOUCH_DRIVE_LOSS.charge * risk);
}

/** Chance the receiver is held or bumped away from the ball. There is nobody to do it to a player left open. */
export function offBallFoulChance(court: Court, ball: Ball, receiver: Player): number {
  return isLeftOpen(ball, receiver) ? 0 : foulChance(court, 'pass', court.defenderOf(receiver));
}

/** Chance this defender fouls away from a shot. */
export function foulChance(court: Court, action: keyof typeof TOUCH_FOUL_CHANCE, defender: Player): number {
  return TOUCH_FOUL_CHANCE[action] * court.input.pressure.foulMult
    * (1 - TOUCH_FOUL_IQ_COEF * (court.rating(defender, 'defensiveIQ') - 40) / 40);
}

/** Chances for a drive that keeps the ball: it beats the defender, gets half a step, or is stopped. */
export interface DriveOdds {
  beaten: number;
  half: number;
  stopped: number;
}

/** `lost` is the chance it never gets that far, through a turnover or a foul. */
export function driveOdds(court: Court, ball: Ball, lost: number): DriveOdds {
  const defender = court.defenderOf(ball.handler);
  const attack = (court.rating(ball.handler, 'ballHandling') + court.rating(ball.handler, 'athleticism')) / 2;
  const guard = (court.rating(defender, 'perimeterDefense') + court.rating(defender, 'athleticism')) / 2;
  const edge = (attack - guard) / 40;
  const beaten = clamp(
    TOUCH_DRIVE_BEATEN_BASE + TOUCH_DRIVE_BEATEN_COEF * edge + TOUCH_DRIVE_ADVANTAGE_BONUS[ball.advantage],
    TOUCH_DRIVE_CHANCE_MIN, Math.min(TOUCH_DRIVE_CHANCE_MAX, 1 - lost));
  const half = clamp(
    TOUCH_DRIVE_HALF_BASE + TOUCH_DRIVE_HALF_COEF * edge,
    0, Math.min(TOUCH_DRIVE_CHANCE_MAX, 1 - beaten - lost));
  return { beaten, half, stopped: Math.max(0, 1 - lost - beaten - half) };
}

/**
 * Backing a defender down: strength, touch around the basket and size against
 * strength, interior defense and size. A small defender switched onto a big is
 * what makes throwing it in worthwhile.
 */
export function postOdds(court: Court, p: Player, lost: number): DriveOdds {
  const defender = court.defenderOf(p);
  const edge = ((court.rating(p, 'strength') + court.rating(p, 'interiorScoring')) / 2
    - (court.rating(defender, 'strength') + court.rating(defender, 'interiorDefense')) / 2) / 40
    + TOUCH_POST_SIZE_COEF * (p.height - defender.height);
  const beaten = clamp(TOUCH_POST_BEATEN_BASE + TOUCH_POST_COEF * edge, 0.03, Math.min(TOUCH_POST_CHANCE_MAX, 1 - lost));
  const half = clamp(TOUCH_POST_HALF_BASE + 0.5 * TOUCH_POST_COEF * edge, 0, Math.min(TOUCH_POST_CHANCE_MAX, 1 - beaten - lost));
  return { beaten, half, stopped: Math.max(0, 1 - lost - beaten - half) };
}

/** Dribbles after holding for `held` seconds in all. Someone who catches it settles first, unless they took it on the move. */
export function dribblesFor({ source, via }: Pick<Ball, 'source' | 'via'>, held: number): number {
  const settle = source === 'bring_up' || via === 'handoff' ? 0 : TOUCH_SETTLE_SECONDS;
  return Math.floor(Math.max(0, held - settle) * TOUCH_DRIBBLES_PER_SECOND);
}
