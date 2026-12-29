import { Player } from '@/models/player';
import { SeededRNG } from '@/lib/rng';
import {
  TOUCH_DRIVE_ADVANTAGE_BONUS, TOUCH_DRIVE_BEATEN_BASE, TOUCH_DRIVE_BEATEN_COEF, TOUCH_DRIVE_CHANCE_MAX,
  TOUCH_DRIVE_CHANCE_MIN, TOUCH_DRIVE_HALF_BASE, TOUCH_DRIVE_HALF_COEF, TOUCH_DRIBBLES_PER_SECOND, TOUCH_LOSS_BASE,
  TOUCH_LOSS_MULT_MAX, TOUCH_LOSS_MULT_MIN, TOUCH_LOSS_SKILL_COEF, TOUCH_LOSS_STEAL_COEF, TOUCH_SETTLE_SECONDS,
} from '../constants';
import { Ball, Court } from './court';

/** One decision's rolls. All are drawn, in this order, whatever the decision turns out to be. */
export interface Rolls {
  choice: number;
  time: number;
  result: number;
  steal: number;  // who took a lost ball, or whether a swing catches the defense
  detail: number; // what kind of turnover it was
}

export function drawRolls(rng: SeededRNG): Rolls {
  return { choice: rng.next(), time: rng.next(), result: rng.next(), steal: rng.next(), detail: rng.next() };
}

/** Seconds between two ends, in whole tenths. */
export function seconds([low, high]: readonly [number, number], roll: number, scale = 1): number {
  return Math.round((low + (high - low) * roll) * scale * 10) / 10;
}

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));

/** Chance the ball is lost on this action to this defender. */
export function lossChance(court: Court, action: keyof typeof TOUCH_LOSS_BASE, handler: Player, defender: Player): number {
  const skill = court.rating(handler, action === 'pass' ? 'passing' : 'ballHandling');
  const care = ((skill + court.rating(handler, 'offensiveIQ')) / 2 - 40) / 40;
  const hands = (court.rating(defender, 'steal') - 40) / 40;
  const scale = clamp(
    1 - TOUCH_LOSS_SKILL_COEF * care + TOUCH_LOSS_STEAL_COEF * hands, TOUCH_LOSS_MULT_MIN, TOUCH_LOSS_MULT_MAX);
  return TOUCH_LOSS_BASE[action] * scale * court.input.pressure.stealMult;
}

export interface DriveOdds {
  lost: number;
  beaten: number;
  half: number;
  stopped: number;
}

export function driveOdds(court: Court, ball: Ball): DriveOdds {
  const defender = court.defenderOf(ball.handler);
  const attack = (court.rating(ball.handler, 'ballHandling') + court.rating(ball.handler, 'athleticism')) / 2;
  const guard = (court.rating(defender, 'perimeterDefense') + court.rating(defender, 'athleticism')) / 2;
  const edge = (attack - guard) / 40;
  const lost = lossChance(court, 'drive', ball.handler, defender);
  const beaten = clamp(
    TOUCH_DRIVE_BEATEN_BASE + TOUCH_DRIVE_BEATEN_COEF * edge + TOUCH_DRIVE_ADVANTAGE_BONUS[ball.advantage],
    TOUCH_DRIVE_CHANCE_MIN, TOUCH_DRIVE_CHANCE_MAX);
  const half = clamp(
    TOUCH_DRIVE_HALF_BASE + TOUCH_DRIVE_HALF_COEF * edge,
    TOUCH_DRIVE_CHANCE_MIN, Math.min(TOUCH_DRIVE_CHANCE_MAX, 1 - beaten - lost));
  return { lost, beaten, half, stopped: Math.max(0, 1 - lost - beaten - half) };
}

/** Dribbles after holding for `held` seconds in all. Someone who catches it settles first. */
export function dribblesFor(source: Ball['source'], held: number): number {
  const settle = source === 'bring_up' ? 0 : TOUCH_SETTLE_SECONDS;
  return Math.floor(Math.max(0, held - settle) * TOUCH_DRIBBLES_PER_SECOND);
}
