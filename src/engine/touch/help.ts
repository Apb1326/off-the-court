import { Player } from '@/models/player';
import { Advantage } from '@/models/game';
import {
  TOUCH_BREAK_HELP_MULT, TOUCH_HELP_CHANCE, TOUCH_HELP_CHANCE_MAX, TOUCH_HELPER_FOCUS, TOUCH_HELPER_IQ_COEF, TOUCH_HELPER_MIN, TOUCH_HELPER_RIM_COEF,
  TOUCH_HELPER_SIZE_COEF, TOUCH_HELPER_THREAT_COEF, TOUCH_MEAN_HEIGHT, TOUCH_SWAP_CHANCE, TOUCH_SWAP_CHANCE_SWITCHING,
} from '../constants';
import { openManWeight } from '../spacing';
import { Court } from './court';
import { pickByRoll } from './matchups';

/** A second defender on the play, and the teammate that leaves open. */
export interface Help {
  defender: Player;
  left: Player;
  kind: 'help' | 'double';
}

export interface Helper extends Omit<Help, 'kind'> {
  weight: number;
}

/** Everyone who could leave their man to help against this player, and how likely each is to be the one. */
export function possibleHelpers(court: Court, against: Player): Helper[] {
  const { offPlayers, defPlayers } = court.input;
  const onBall = court.defenderOf(against);
  const out: Helper[] = [];
  for (const defender of defPlayers) {
    if (defender.id === onBall.id) continue;
    const left = offPlayers.find((p) => p.id !== against.id && court.defenderOf(p).id === defender.id);
    if (!left) continue;
    const suited = 1
      + TOUCH_HELPER_RIM_COEF * ((court.rating(defender, 'interiorDefense') - 40) / 40)
      + TOUCH_HELPER_IQ_COEF * ((court.rating(defender, 'defensiveIQ') - 40) / 40)
      + TOUCH_HELPER_SIZE_COEF * (defender.height - TOUCH_MEAN_HEIGHT);
    out.push({ defender, left, weight: Math.max(TOUCH_HELPER_MIN, suited) ** TOUCH_HELPER_FOCUS / (1 + TOUCH_HELPER_THREAT_COEF * openManWeight(left)) });
  }
  return out;
}

export function pickHelper(helpers: Helper[], roll: number): Helper | undefined {
  return helpers.length === 0 ? undefined : helpers[pickByRoll(helpers.map((h) => h.weight), roll)];
}

/** Chance someone steps in once a drive has this advantage. Lineup spacing is priced elsewhere, on the pass out. */
export function helpChance(court: Court, advantage: Advantage, onBreak: boolean): number {
  const { helpDefenseAggression } = court.input.defensiveSystem;
  return Math.min(TOUCH_HELP_CHANCE_MAX, TOUCH_HELP_CHANCE[advantage] * (helpDefenseAggression / 0.5) * (onBreak ? TOUCH_BREAK_HELP_MULT : 1));
}

export function swapChance(court: Court): number {
  return court.input.defensiveSystem.scheme === 'switch_all' ? TOUCH_SWAP_CHANCE_SWITCHING : TOUCH_SWAP_CHANCE;
}
