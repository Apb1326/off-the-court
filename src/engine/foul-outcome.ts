import { Player } from '@/models/player';
import { BallLocation, PlayByPlayEvent, PlayType } from '@/models/game';
import { ClockState, resetShotClock } from './clock';
import { OFFENSE_KEEPS_BALL_SHOT_CLOCK, TEAM_FOUL_BONUS_THRESHOLD } from './constants';
import {
  GameState, PossessionResult, addFoulStat, addFreeThrowStats, addScore, addTeamFoul, carryPossession, createEvent, updateState,
} from './game-state';
import { afterFreeThrows } from './live-ball';
import { resolveFreeThrows } from './shot';

export interface NonShootingFoul {
  fouler: Player;
  fouled: Player;
  clock: ClockState;
  playType: PlayType;
  /** The offense is the home team. */
  isHome: boolean;
  /** How it happened, such as "reaching in on". */
  how?: string;
  touch?: Partial<PlayByPlayEvent>;
  offense: Player[];
  defense: Player[];
  /** Where the offense resumes if it keeps the ball without free throws. */
  resumes?: BallLocation;
}

/** True when the defense's next foul this quarter sends the offense to the line. */
export function isInPenalty(state: GameState, offenseIsHome: boolean): boolean {
  const quarter = Math.min(state.clock.quarter - 1, 3);
  const fouls = offenseIsHome ? state.teamFouls.away[quarter] : state.teamFouls.home[quarter];
  return fouls + 1 >= TEAM_FOUL_BONUS_THRESHOLD;
}

/** A foul by the team without the ball, away from a shot: two free throws in the penalty, otherwise the offense keeps the ball. */
export function nonShootingFoul(state: GameState, foul: NonShootingFoul): PossessionResult {
  const { fouler, fouled, clock, playType, isHome, how, touch } = foul;
  const name = (p: Player) => `${p.firstName} ${p.lastName}`;
  const inPenalty = isInPenalty(state, isHome);
  const ft = inPenalty ? resolveFreeThrows(fouled, state.fatigue.get(fouled.id) ?? 0, 2, state.rng) : undefined;
  const event = createEvent(state, clock, playType, fouled, 'foul', ft
    ? `Penalty foul on ${name(fouler)}${how ? ` ${how} ${name(fouled)}` : ''}, ${name(fouled)} to the line. FT: ${ft.made}/${ft.attempted}`
    : `Non-shooting foul on ${name(fouler)}${how ? ` ${how} ${name(fouled)}` : ''}`);
  Object.assign(event, touch);
  event.foulPlayerId = fouler.id;
  if (ft) {
    event.freeThrowsMade = ft.made;
    event.freeThrowsAttempted = ft.attempted;
    event.points = ft.made;
  }
  const ns = updateState(state, clock, event);
  if (ft) {
    addScore(ns, isHome, ft.made);
    addFreeThrowStats(ns, fouled.id, ft.made, ft.attempted);
  }
  addFoulStat(ns, fouler.id);
  addTeamFoul(ns, !isHome, state.clock.quarter);
  ns.previousPossessionTurnover = false;
  ns.previousPossessionLongRebound = false;
  ns.previousPossessionFreeThrowRebound = false;
  if (ft) return afterFreeThrows(ns, event, ft, fouler.id, foul.offense, foul.defense);

  // The offense gets at least 14 seconds back.
  if (ns.clock.shotClock < OFFENSE_KEEPS_BALL_SHOT_CLOCK) ns.clock = resetShotClock(ns.clock, false);
  carryPossession(ns, foul.resumes ?? 'perimeter');
  return { state: ns, switchPossession: false, isDeadBall: true };
}
