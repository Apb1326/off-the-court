import { PlayByPlayEvent, PlayType } from '@/models/game';
import { SPOT_UP_SECONDS } from '../constants';
import type { Ball } from './court';

type Label = Pick<PlayByPlayEvent, 'type' | 'miscPlay' | 'playRole'>;

/**
 * What the event that ends a play is reported as: by how the player who ended
 * it came to have the ball. The first rule that fits wins. For counting only,
 * worked out after the play, so it never reaches the shot math. The table was
 * fixed before S4.5's tuning (docs/prompts/S4_5B_HALF_COURT_PLAYS_PROMPT.md).
 *
 * `startedAt` is how long the player had held it when the shot went up.
 */
export function labelPlay(set: PlayType, ball: Ball, how: 'shot' | 'foul' | 'turnover' | 'away', startedAt?: number): Label {
  if (ball.run) return { type: 'transition' };
  // Nothing was tried on this touch, or it happened away from the ball.
  const tried = ball.droveAt !== undefined || ball.posting || ball.screen !== undefined || ball.via === 'handoff';
  if (how === 'away' || (how === 'turnover' && !tried)) return { type: set, miscPlay: true };
  if (ball.posting) return { type: 'post_up' };
  if (ball.screen) return { type: 'pick_and_roll', playRole: 'handler' };
  if (ball.via === 'roll' || ball.via === 'pop') return { type: 'pick_and_roll', playRole: 'roll_man' };
  if (ball.via === 'handoff' || ball.via === 'off_screen' || ball.via === 'cut') return { type: ball.via };
  const began = how === 'shot' && !ball.drove ? startedAt : ball.droveAt;
  return { type: ball.source === 'pass' && began !== undefined && began <= SPOT_UP_SECONDS ? 'spot_up' : 'isolation' };
}
