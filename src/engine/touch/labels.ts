import { PlayByPlayEvent, PlayType } from '@/models/game';
import { SPOT_UP_SECONDS } from '../constants';
import type { Ball } from './court';

/**
 * What the event that ends a play is reported as: by how the player who ended
 * it came to have the ball. For counting only, worked out after the play, so it
 * never reaches the shot math. Outside possessions that began as a break, `type`
 * is still the set until S4.5b.
 *
 * `startedAt` is how long the player had held it when the shot went up.
 */
export function labelPlay(
  set: PlayType, beganAsBreak: boolean, ball: Ball, how: 'shot' | 'foul' | 'turnover' | 'away', startedAt?: number,
): Pick<PlayByPlayEvent, 'type' | 'miscPlay'> {
  if (ball.run) return { type: 'transition' };
  // Nothing was tried on this touch, or it happened away from the ball.
  if (how === 'away' || (how === 'turnover' && ball.droveAt === undefined)) return { type: set, miscPlay: true };
  if (!beganAsBreak) return { type: set };
  const began = how === 'shot' && !ball.drove ? startedAt : ball.droveAt;
  return { type: ball.source === 'pass' && began !== undefined && began <= SPOT_UP_SECONDS ? 'spot_up' : 'isolation' };
}
