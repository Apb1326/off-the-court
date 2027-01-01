import { Player } from '@/models/player';
import { Advantage, PassKind, ScreenCoverage } from '@/models/game';
import {
  TOUCH_CUT_BEATEN_BASE, TOUCH_CUT_BEATEN_COEF, TOUCH_ILLEGAL_SCREEN_CHANCE, TOUCH_MEAN_HEIGHT, TOUCH_OFF_SCREEN_OPEN, TOUCH_POP_SHOOTING_COEF,
  TOUCH_SCREEN_HALF_CHANCE, TOUCH_SCREENER_MIN, TOUCH_SCREENER_SIZE_COEF, TOUCH_SWITCH_CHANCE, TOUCH_SWITCH_CHANCE_SWITCHING,
  TOUCH_SWITCH_SIZE_COEF, TOUCH_TRAP_CHANCE, TOUCH_TRAP_THREAT_COEF,
} from '../constants';
import type { Ball, Court } from './court';
import { pickByRoll } from './matchups';

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));

/** How likely each teammate is to be the one who screens: people who do it, and size. */
export function screenerWeight(p: Player): number {
  return Math.max(TOUCH_SCREENER_MIN, p.tendencies.pickAndRollScreenerFreq)
    * Math.max(0.2, 1 + TOUCH_SCREENER_SIZE_COEF * (p.height - TOUCH_MEAN_HEIGHT));
}

export function pickScreener(from: Player[], roll: number): Player {
  return from[pickByRoll(from.map(screenerWeight), roll)];
}

/** Chance of each answer to a screen for this player. Traps are rare and meant for shooters; players of one size switch. */
export function coverageOdds(court: Court, handler: Player, screener: Player): Record<ScreenCoverage, number> {
  // Short-handed, one defender may have both.
  if (court.defenderOf(handler).id === court.defenderOf(screener).id) return { trap: 0, switch: 0, drop: 1 };
  const threat = (Math.max(court.rating(handler, 'outsideShooting'), court.rating(handler, 'midrangeShooting')) - 40) / 40;
  const trap = clamp(TOUCH_TRAP_CHANCE * (1 + TOUCH_TRAP_THREAT_COEF * threat), 0, 0.2);
  const gap = Math.abs(court.defenderOf(handler).height - court.defenderOf(screener).height);
  const switching = court.input.defensiveSystem.scheme === 'switch_all';
  const trade = clamp((switching ? TOUCH_SWITCH_CHANCE_SWITCHING : TOUCH_SWITCH_CHANCE) - TOUCH_SWITCH_SIZE_COEF * gap, 0.03, 0.95 - trap);
  return { trap, switch: trade, drop: 1 - trap - trade };
}

export function pickCoverage(odds: Record<ScreenCoverage, number>, roll: number): ScreenCoverage {
  return roll < odds.trap ? 'trap' : roll < odds.trap + odds.switch ? 'switch' : 'drop';
}

/** Chance the screen or handoff leaves the defender on the ball half a step behind. */
export const screenHalfChance = TOUCH_SCREEN_HALF_CHANCE;

/** Chance the screener steps out for a jumper instead of going to the rim. */
export function popChance(p: Player): number {
  const { rimRate, threePointRate } = p.tendencies;
  return clamp(threePointRate / Math.max(0.05, threePointRate + rimRate) + TOUCH_POP_SHOOTING_COEF * (p.ratings.outsideShooting - 40) / 40, 0.03, 0.95);
}

/** Moving screens and shoves. A smart screener is caught less. */
export function illegalScreenChance(court: Court, screener: Player): number {
  return TOUCH_ILLEGAL_SCREEN_CHANCE * clamp(1 - 0.4 * (court.rating(screener, 'offensiveIQ') - 40) / 40, 0.4, 1.6);
}

/** How far behind a cutter leaves their defender: chance of beaten, otherwise half a step. */
export function cutBeatenChance(court: Court, ball: Ball, cutter: Player): number {
  if (ball.help?.left.id === cutter.id) return 1; // nobody is on them
  const edge = (court.rating(cutter, 'athleticism') - (court.rating(court.defenderOf(cutter), 'defensiveIQ') + court.rating(court.defenderOf(cutter), 'athleticism')) / 2) / 40;
  return clamp(TOUCH_CUT_BEATEN_BASE[ball.advantage] + TOUCH_CUT_BEATEN_COEF * edge, 0.05, 0.9);
}

/** What someone gets with the ball by moving for it, as chances of each advantage. Plain passes and rolls follow advantageAfterPass. */
export function arrivalOdds(court: Court, ball: Ball, receiver: Player, kind: PassKind): { advantage: Advantage; chance: number }[] | undefined {
  if (kind === 'cut') {
    const beaten = cutBeatenChance(court, ball, receiver);
    return [{ advantage: 'beaten', chance: beaten }, { advantage: 'half', chance: 1 - beaten }];
  }
  if (kind === 'off_screen') {
    const { beaten, half } = TOUCH_OFF_SCREEN_OPEN;
    return [{ advantage: 'beaten', chance: beaten }, { advantage: 'half', chance: half }, { advantage: 'none', chance: 1 - beaten - half }];
  }
  if (kind === 'handoff') {
    const half = (1 - coverageOdds(court, receiver, ball.handler).switch) * screenHalfChance;
    return [{ advantage: 'half', chance: half }, { advantage: 'none', chance: 1 - half }];
  }
  if (kind === 'post') return [{ advantage: 'none', chance: 1 }];
  return undefined;
}

export function arrival(odds: { advantage: Advantage; chance: number }[], roll: number): Advantage {
  return odds[pickByRoll(odds.map((o) => o.chance), roll)].advantage;
}
