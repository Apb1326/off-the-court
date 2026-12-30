import { Player } from '@/models/player';
import { PlayByPlayEvent, PlayType, ShotZone } from '@/models/game';
import { ClockState, resetShotClock } from './clock';
import { POINTS_BY_ZONE } from './constants';
import {
  GameState, PossessionResult, addAssistStat, addBlockStat, addFoulStat, addFreeThrowStats, addReboundStat,
  addScore, addShotStats, addTeamFoul, carryPossession, createEvent, describeShotZone, updateState,
} from './game-state';
import { ReboundResult, resolveRebound } from './rebound';
import { ShotResult, resolveFreeThrows } from './shot';

export interface TakenShot {
  finisher: Player;
  finisherFatigue: number;
  finisherDefender: Player;
  shotZone: ShotZone;
  shotResult: ShotResult;
  /** Clock at release. */
  shotClockState: ClockState;
  /** The possession's originating play-type label, not the shot's own action. */
  eventPlayType: PlayType;
  /** Credited if the shot goes in. */
  assister?: Player;
  /** Half-court touches only: how the shot came about. */
  touch?: Pick<PlayByPlayEvent, 'ballLocation' | 'secondsHeld' | 'dribbles' | 'advantage' | 'shotStyle' | 'contest' | 'helpPlayerId' | 'openPlayerId' | 'doubleTeam'>;
}

/** Everything after a resolved shot: the event, free throws, the rebound, and who has the ball next. */
export function finishShot(
  state: GameState,
  shot: TakenShot,
  offPlayers: Player[],
  defPlayers: Player[],
  isHome: boolean,
): PossessionResult {
  const { finisher, finisherFatigue, finisherDefender, shotZone, shotResult, shotClockState, eventPlayType, assister, touch } = shot;
  // Record FGA
  const newState: GameState = { ...state, clock: shotClockState };

  if (shotResult.blocked) {
    const desc = `${finisher.firstName} ${finisher.lastName}'s shot blocked by ${finisherDefender.firstName} ${finisherDefender.lastName}${touch?.helpPlayerId === finisherDefender.id ? ', coming over to help' : ''}`;
    const event = createEvent(state, shotClockState, eventPlayType, finisher, 'missed_shot', desc);
    event.shotZone = shotZone;
    Object.assign(event, touch);
    event.shotMade = false;
    event.blockPlayerId = finisherDefender.id;

    const updatedState = updateState(newState, shotClockState, event);
    addShotStats(updatedState, finisher.id, shotZone, false, false);
    addBlockStat(updatedState, finisherDefender.id);

    // Rebound
    const rebResult = resolveRebound(offPlayers, defPlayers, state.fatigue, state.fatigue, state.rng);
    if (rebResult.rebounder) {
      addReboundStat(updatedState, rebResult.rebounder.id, rebResult.type);
      event.reboundPlayerId = rebResult.rebounder.id;
    }
    // A blocked shot never reached the rim, so the shot clock keeps running.
    return afterRebound(updatedState, event, rebResult, false);
  }

  if (shotResult.fouled && !shotResult.made) {
    // Shooting foul, missed shot
    const ftAttempts = POINTS_BY_ZONE[shotZone] === 3 ? 3 : 2;
    const ftResult = resolveFreeThrows(finisher, finisherFatigue, ftAttempts, state.rng);

    const desc = `${finisher.firstName} ${finisher.lastName} fouled on a ${ftAttempts === 3 ? 'three-pointer' : shotZone === 'rim' ? 'layup' : touch?.shotStyle === 'paint' ? 'shot in the paint' : 'jumper'} by ${finisherDefender.firstName} ${finisherDefender.lastName}. FT: ${ftResult.made}/${ftResult.attempted}`;
    const event = createEvent(state, shotClockState, eventPlayType, finisher, 'foul', desc);
    event.shotZone = shotZone;
    Object.assign(event, touch);
    event.foulPlayerId = finisherDefender.id;
    event.freeThrowsMade = ftResult.made;
    event.freeThrowsAttempted = ftResult.attempted;
    event.points = ftResult.made;

    const updatedState = updateState(newState, shotClockState, event);
    addScore(updatedState, isHome, ftResult.made);
    addFoulStat(updatedState, finisherDefender.id);
    addFreeThrowStats(updatedState, finisher.id, ftResult.made, ftResult.attempted);
    addTeamFoul(updatedState, !isHome, state.clock.quarter);

    updatedState.previousPossessionTurnover = false;
    updatedState.previousPossessionLongRebound = false;

    return { state: updatedState, switchPossession: true, isDeadBall: true };
  }

  if (shotResult.made) {
    let totalPoints = shotResult.points;
    let desc = `${finisher.firstName} ${finisher.lastName} makes ${describeShotZone(shotZone, touch?.shotStyle)}`;

    // The ONLY assist source is the chain: the player who threw the pass into
    // this make is credited. No pass → no assist (a self-created shot).
    if (assister) {
      desc += ` (assist: ${assister.firstName} ${assister.lastName})`;
    }

    const event = createEvent(state, shotClockState, eventPlayType, finisher,
      shotResult.fouled ? 'and_one' : 'made_shot', desc);
    event.shotZone = shotZone;
    Object.assign(event, touch);
    event.shotMade = true;
    event.points = shotResult.points;
    if (assister) event.assistPlayerId = assister.id;

    const updatedState = updateState(newState, shotClockState, event);
    addShotStats(updatedState, finisher.id, shotZone, true, false);
    addScore(updatedState, isHome, shotResult.points);
    if (assister) addAssistStat(updatedState, assister.id);

    // And-one
    if (shotResult.fouled) {
      const ftResult = resolveFreeThrows(finisher, finisherFatigue, 1, state.rng);
      addFreeThrowStats(updatedState, finisher.id, ftResult.made, ftResult.attempted);
      addFoulStat(updatedState, finisherDefender.id);
      addTeamFoul(updatedState, !isHome, state.clock.quarter);
      addScore(updatedState, isHome, ftResult.made);
      totalPoints += ftResult.made;
      event.foulPlayerId = finisherDefender.id;
      event.freeThrowsMade = ftResult.made;
      event.freeThrowsAttempted = ftResult.attempted;
      event.points = totalPoints;
    }

    updatedState.previousPossessionTurnover = false;
    updatedState.previousPossessionLongRebound = false;

    return { state: updatedState, switchPossession: true, isDeadBall: shotResult.fouled };
  }

  // Missed shot
  const desc = `${finisher.firstName} ${finisher.lastName} misses ${describeShotZone(shotZone, touch?.shotStyle)}`;
  const event = createEvent(state, shotClockState, eventPlayType, finisher, 'missed_shot', desc);
  event.shotZone = shotZone;
  Object.assign(event, touch);
  event.shotMade = false;

  const updatedState = updateState(newState, shotClockState, event);
  addShotStats(updatedState, finisher.id, shotZone, false, false);

  // Rebound
  const rebResult = resolveRebound(offPlayers, defPlayers, state.fatigue, state.fatigue, state.rng);
  if (rebResult.rebounder) {
    addReboundStat(updatedState, rebResult.rebounder.id, rebResult.type);
    event.reboundPlayerId = rebResult.rebounder.id;
  }
  return afterRebound(updatedState, event, rebResult, true);
}

/** Who has the ball after a miss or a block. */
function afterRebound(state: GameState, event: PlayByPlayEvent, rebound: ReboundResult, hitRim: boolean): PossessionResult {
  const { rebounder, type } = rebound;
  event.description += rebounder
    ? `. ${rebounder.firstName} ${rebounder.lastName} ${type} rebound` : `. Team rebound (${type})`;
  event.reboundType = type;

  // A team rebound went out of bounds: a dead ball, with nothing to run on.
  const isDeadBall = rebounder === null;
  state.previousPossessionTurnover = false;
  state.previousPossessionLongRebound = type === 'defensive' && !isDeadBall;
  if (type === 'defensive') return { state, switchPossession: true, isDeadBall };

  if (hitRim) state.clock = resetShotClock(state.clock, false);
  carryPossession(state, isDeadBall ? 'perimeter' : 'paint', rebounder?.id);
  return { state, switchPossession: false, isDeadBall };
}
