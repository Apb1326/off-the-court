import { Player } from '@/models/player';
import { PlayByPlayEvent } from '@/models/game';
import { resetShotClock } from './clock';
import { GameState, PossessionResult, addReboundStat, carryPossession, winBall } from './game-state';
import { Boards, MissKind, Spots, USUAL_SPOTS, resolveRebound, winsItInside } from './rebound';
import { FreeThrows } from './shot';

/** Who has the ball after a miss, written on the event that missed. */
export function settleRebound(state: GameState, event: PlayByPlayEvent, boards: Boards, spots: Spots, kind: MissKind): PossessionResult {
  const { rebounder, type, looseBallFoul } = resolveRebound(boards, spots, kind, state.rng);
  event.description += rebounder
    ? `. ${rebounder.firstName} ${rebounder.lastName} ${type} rebound` : `. Team rebound (${type})`;
  event.reboundType = type;
  if (rebounder) {
    addReboundStat(state, rebounder.id, type);
    event.reboundPlayerId = rebounder.id;
  }
  // The miss is this call's last event, so the next call tells the foul. Not once the period is over.
  if (looseBallFoul && state.clock.gameClock > 0) state.looseBallFoul = looseBallFoul;

  // A team rebound is a dead ball, with nothing to run on.
  const isDeadBall = rebounder === null;
  state.previousPossessionTurnover = false;
  state.previousPossessionLongRebound = type === 'defensive' && !isDeadBall && kind !== 'freeThrow';
  state.previousPossessionFreeThrowRebound = type === 'defensive' && !isDeadBall && kind === 'freeThrow';
  if (type === 'defensive') {
    if (rebounder) winBall(state, rebounder.id, 'paint');
    return { state, switchPossession: true, isDeadBall };
  }

  // A blocked shot never reached the rim, so the shot clock keeps running.
  if (kind !== 'blocked') state.clock = resetShotClock(state.clock, false);
  carryPossession(state, rebounder && winsItInside(rebounder, kind, spots) ? 'paint' : 'perimeter', rebounder?.id);
  return { state, switchPossession: false, isDeadBall };
}

/**
 * After the last free throw of a trip that gives the ball up. A make, or no time
 * left, is a dead ball. A miss is live: if that foul was the fouler's sixth they
 * leave first, then the ten on the floor contest it.
 */
export function afterFreeThrows(
  state: GameState, event: PlayByPlayEvent, freeThrows: FreeThrows, foulerId: string, offense: Player[], defense: Player[],
): PossessionResult {
  state.previousPossessionTurnover = false;
  state.previousPossessionLongRebound = false;
  state.previousPossessionFreeThrowRebound = false;
  if (!freeThrows.lastMissed || state.clock.gameClock <= 0) return { state, switchPossession: true, isDeadBall: true };

  const replacement = state.replaceFouledOut?.(state, foulerId);
  const five = replacement ? defense.map((d) => (d.id === foulerId ? replacement : d)) : defense;
  const men = state.coverage?.possessionNumber === state.possessionNumber ? state.coverage.men : state.matchups;
  return settleRebound(state, event, new Boards(offense, five, state.fatigue, men), USUAL_SPOTS, 'freeThrow');
}
