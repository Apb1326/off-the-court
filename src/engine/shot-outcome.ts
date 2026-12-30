import { Player } from '@/models/player';
import { PlayByPlayEvent, PlayType, ShotZone } from '@/models/game';
import { ClockState } from './clock';
import { POINTS_BY_ZONE } from './constants';
import {
  GameState, PossessionResult, addAssistStat, addBlockStat, addFoulStat, addFreeThrowStats, addScore,
  addShotStats, addTeamFoul, createEvent, describeShotZone, updateState,
} from './game-state';
import { afterFreeThrows, settleRebound } from './live-ball';
import { Boards, Spots, missKind } from './rebound';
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
  /** Everyone who could rebound a miss, and where the play left them. */
  boards: Boards;
  spots: Spots;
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
  const { finisher, finisherFatigue, finisherDefender, shotZone, shotResult, shotClockState, eventPlayType, assister, boards, spots, touch } = shot;
  const putback = eventPlayType === 'putback';
  const shooter = `${finisher.firstName} ${finisher.lastName}`;
  // Record FGA
  const newState: GameState = { ...state, clock: shotClockState };

  if (shotResult.blocked) {
    const desc = `${shooter}'s ${putback ? 'putback' : 'shot'} blocked by ${finisherDefender.firstName} ${finisherDefender.lastName}${touch?.helpPlayerId === finisherDefender.id ? ', coming over to help' : ''}`;
    const event = createEvent(state, shotClockState, eventPlayType, finisher, 'missed_shot', desc);
    event.shotZone = shotZone;
    Object.assign(event, touch);
    event.shotMade = false;
    event.blockPlayerId = finisherDefender.id;

    const updatedState = updateState(newState, shotClockState, event);
    addShotStats(updatedState, finisher.id, shotZone, false, false);
    addBlockStat(updatedState, finisherDefender.id);

    return settleRebound(updatedState, event, boards, spots, 'blocked');
  }

  if (shotResult.fouled && !shotResult.made) {
    // Shooting foul, missed shot
    const ftAttempts = POINTS_BY_ZONE[shotZone] === 3 ? 3 : 2;
    const ftResult = resolveFreeThrows(finisher, finisherFatigue, ftAttempts, state.rng);

    const desc = `${finisher.firstName} ${finisher.lastName} fouled on a ${ftAttempts === 3 ? 'three-pointer' : putback ? 'putback' : shotZone === 'rim' ? 'layup' : touch?.shotStyle === 'paint' ? 'shot in the paint' : 'jumper'} by ${finisherDefender.firstName} ${finisherDefender.lastName}. FT: ${ftResult.made}/${ftResult.attempted}`;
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

    return afterFreeThrows(updatedState, event, ftResult, finisherDefender.id, offPlayers, defPlayers);
  }

  if (shotResult.made) {
    let totalPoints = shotResult.points;
    let desc = putback ? `${shooter} puts it back in` : `${shooter} makes ${describeShotZone(shotZone, touch?.shotStyle)}`;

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
      event.description += ` and is fouled by ${finisherDefender.firstName} ${finisherDefender.lastName}. FT: ${ftResult.made}/${ftResult.attempted}`;
      return afterFreeThrows(updatedState, event, ftResult, finisherDefender.id, offPlayers, defPlayers);
    }

    updatedState.previousPossessionTurnover = false;
    updatedState.previousPossessionLongRebound = false;
    updatedState.previousPossessionFreeThrowRebound = false;

    return { state: updatedState, switchPossession: true, isDeadBall: false };
  }

  // Missed shot
  const desc = `${shooter} misses ${putback ? 'the putback' : describeShotZone(shotZone, touch?.shotStyle)}`;
  const event = createEvent(state, shotClockState, eventPlayType, finisher, 'missed_shot', desc);
  event.shotZone = shotZone;
  Object.assign(event, touch);
  event.shotMade = false;

  const updatedState = updateState(newState, shotClockState, event);
  addShotStats(updatedState, finisher.id, shotZone, false, false);

  return settleRebound(updatedState, event, boards, spots, missKind(shotZone, false));
}
