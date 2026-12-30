import { Advantage } from '@/models/game';
import {
  TOUCH_LATE_SECONDS, TOUCH_OPEN_ADVANTAGE, TOUCH_OPEN_CATCH, TOUCH_OPEN_CROWD, TOUCH_OPEN_CUTS, TOUCH_OPEN_DOUBLED, TOUCH_OPEN_DRIBBLE,
  TOUCH_OPEN_HELPER, TOUCH_OPEN_LATE, TOUCH_OPEN_SKILL_COEF, SHOT_CLOCK_PRESSURE_THRESHOLD,
} from '../constants';
import { ShotFamily } from '../shot';

/** Who is contesting: the shooter's own defender, a helper who stepped in, two at once, or everyone still at the rim after a miss. */
export type Contester = 'own' | 'helper' | 'doubled' | 'crowd';

export interface OpennessInput {
  offDribble: boolean;
  /** How far behind the shooter's own defender is. Ignored when a helper contests. */
  advantage: Advantage;
  /** What lineup spacing makes of an advantage that came with a pass; 1 otherwise. */
  spacingFactor: number;
  contester: Contester;
  shotClock: number;
  /** Mean of defensiveIQ and athleticism over 40, less one, after fatigue. */
  skill: number;
  /** Team pressure, less what spacing gives back. */
  pressureBonus: number;
}

/** 0 with time to play, 1 under seven seconds, 2 under the pressure threshold. */
export function lateStage(shotClock: number): 0 | 1 | 2 {
  return shotClock < SHOT_CLOCK_PRESSURE_THRESHOLD ? 2 : shotClock < TOUCH_LATE_SECONDS ? 1 : 0;
}

const chance = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * Odds of each contest level, open first, for a two and for a three. One scale
 * of openness is cut in three places, so the four odds are never negative and
 * always sum to one. Pure arithmetic.
 */
export function contestOdds(input: OpennessInput): Record<ShotFamily, readonly number[]> {
  let open = input.offDribble ? TOUCH_OPEN_DRIBBLE : TOUCH_OPEN_CATCH;
  if (input.contester === 'doubled') open += TOUCH_OPEN_DOUBLED;
  else if (input.contester === 'helper') open += TOUCH_OPEN_HELPER;
  else if (input.contester === 'crowd') open += TOUCH_OPEN_CROWD;
  else {
    const late = TOUCH_OPEN_ADVANTAGE[input.advantage];
    open += late > 0 ? late * input.spacingFactor : late;
  }
  open += TOUCH_OPEN_LATE[lateStage(input.shotClock)];
  // Pressure counts for as much as before: 0.01 of it is worth one rating point.
  open -= TOUCH_OPEN_SKILL_COEF * (input.skill + input.pressureBonus * 100 / 40);
  const split = (family: ShotFamily): readonly number[] => {
    const [a, b, c] = TOUCH_OPEN_CUTS[family].map((cut) => chance(open - cut));
    return [a, b - a, c - b, 1 - c];
  };
  return { two: split('two'), three: split('three') };
}
