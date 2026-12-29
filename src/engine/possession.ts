import { Player } from '@/models/player';
import { OffensiveSystem, DefensiveSystem } from '@/models/team';
import { ClockState, advanceClock, resetShotClock } from './clock';
import { resolveFreeThrows } from './shot';
import { selectPlayType, selectPrimaryPlayer, checkTransitionOpportunity, explainPlayTypeSelection, getTransitionOpportunityChance } from './play-types';
import { buildContext, shouldIntentionalFoul } from './tactics';
import { rimProtection, defensivePressure } from './defense';
import {
  GameState, PossessionResult, addFoulStat, addFreeThrowStats, addScore, addTeamFoul, carryPossession, createEvent, updateState,
} from './game-state';
import { playTouches } from './touch/loop';
import { playTransitionChain } from './transition-chain';
import {
  NON_SHOOTING_FOUL_RATE, OFFENSE_KEEPS_BALL_SHOT_CLOCK, TEAM_FOUL_BONUS_THRESHOLD,
  COAST_LEAD_START, COAST_LEAD_FULL, COAST_SHOT_EFFORT_MAX,
} from './constants';

export type { GameState, PossessionResult } from './game-state';

/** A foul before anyone acts has to come before the shot clock runs out. */
function foulTime(clock: ClockState, seconds: number): number {
  return clock.shotClock < clock.gameClock ? Math.min(seconds, Math.max(0, clock.shotClock - 0.1)) : seconds;
}

export function simulatePossession(
  state: GameState,
  allPlayers: Map<string, Player>,
  offensiveSystem: OffensiveSystem,
  defensiveSystem: DefensiveSystem,
): PossessionResult {
  const isHome = state.possessionTeamId === state.homeTeamId;
  const offLineup = isHome ? state.homeLineup : state.awayLineup;
  const defLineup = isHome ? state.awayLineup : state.homeLineup;

  const offPlayers = offLineup.map((id) => allPlayers.get(id)!).filter(Boolean);
  const defPlayers = defLineup.map((id) => allPlayers.get(id)!).filter(Boolean);

  if (offPlayers.length === 0 || defPlayers.length === 0) {
    return { state, switchPossession: true, isDeadBall: true };
  }

  // Game-state awareness + team defensive behavior for this possession.
  const scoreDiff = isHome
    ? state.homeScore - state.awayScore
    : state.awayScore - state.homeScore;
  const ctx = buildContext(state.clock, scoreDiff);
  const pressure = defensivePressure(defensiveSystem);
  const rimDeterrence = rimProtection(defPlayers, state.fatigue);
  const offMomentum = isHome ? state.homeMomentum : state.awayMomentum;
  // Effort/coasting: a team protecting a big lead plays lower-intensity
  // offense (and concedes easier looks on defense) while the trailing team
  // presses — the real game's margin-compressing negative feedback. Additive,
  // bounded, equal-and-opposite around the lead (see constants.ts), computed
  // deterministically from the score state — no RNG, no margin target.
  const coastRamp = Math.min(1, Math.max(0,
    (Math.abs(scoreDiff) - COAST_LEAD_START) / (COAST_LEAD_FULL - COAST_LEAD_START)));
  const coastMod = -Math.sign(scoreDiff) * COAST_SHOT_EFFORT_MAX * coastRamp;

  // Intentional foul: the trailing defense fouls late to stop the clock and get
  // the ball back, sending the ball handler to the line.
  if (shouldIntentionalFoul(-scoreDiff, ctx.secondsLeft)) {
    const clock = advanceClock(state.clock, foulTime(state.clock, state.rng.nextInt(2, 4)));
    const fouled = offPlayers[0];
    const fouler = defPlayers[state.rng.nextInt(0, defPlayers.length - 1)];
    const ft = resolveFreeThrows(fouled, state.fatigue.get(fouled.id) ?? 0, 2, state.rng);
    const desc = `Intentional foul on ${fouler.lastName}, ${fouled.firstName} ${fouled.lastName} to the line. FT: ${ft.made}/${ft.attempted}`;
    const event = createEvent(state, clock, 'isolation', fouled, 'foul', desc);
    event.foulPlayerId = fouler.id;
    event.freeThrowsMade = ft.made;
    event.freeThrowsAttempted = ft.attempted;
    event.points = ft.made;
    const ns = updateState(state, clock, event);
    addScore(ns, isHome, ft.made);
    addFoulStat(ns, fouler.id);
    addFreeThrowStats(ns, fouled.id, ft.made, ft.attempted);
    addTeamFoul(ns, !isHome, state.clock.quarter);
    ns.previousPossessionTurnover = false;
    ns.previousPossessionLongRebound = false;
    return { state: ns, switchPossession: true, isDeadBall: true };
  }

  // Non-shooting defensive foul (reach-in, off-ball, loose ball). Once the
  // defense is in the penalty it sends the offense to the line for two; before
  // that it just adds to the team-foul count and the offense keeps the ball.
  const defQIdx = Math.min(state.clock.quarter - 1, 3);
  const defFoulsBefore = isHome ? state.teamFouls.away[defQIdx] : state.teamFouls.home[defQIdx];
  if (state.rng.nextBool(NON_SHOOTING_FOUL_RATE)) {
    const clock = advanceClock(state.clock, foulTime(state.clock, state.rng.nextInt(2, 5)));
    const fouler = defPlayers[state.rng.nextInt(0, defPlayers.length - 1)];
    const inPenalty = defFoulsBefore + 1 >= TEAM_FOUL_BONUS_THRESHOLD;

    if (inPenalty) {
      const fouled = offPlayers[0];
      const ft = resolveFreeThrows(fouled, state.fatigue.get(fouled.id) ?? 0, 2, state.rng);
      const desc = `Penalty foul on ${fouler.lastName}, ${fouled.firstName} ${fouled.lastName} to the line. FT: ${ft.made}/${ft.attempted}`;
      const event = createEvent(state, clock, 'isolation', fouled, 'foul', desc);
      event.foulPlayerId = fouler.id;
      event.freeThrowsMade = ft.made;
      event.freeThrowsAttempted = ft.attempted;
      event.points = ft.made;
      const ns = updateState(state, clock, event);
      addScore(ns, isHome, ft.made);
      addFoulStat(ns, fouler.id);
      addFreeThrowStats(ns, fouled.id, ft.made, ft.attempted);
      addTeamFoul(ns, !isHome, state.clock.quarter);
      ns.previousPossessionTurnover = false;
      ns.previousPossessionLongRebound = false;
      return { state: ns, switchPossession: true, isDeadBall: true };
    }

    const event = createEvent(state, clock, 'isolation', offPlayers[0], 'foul',
      `Non-shooting foul on ${fouler.firstName} ${fouler.lastName}`);
    event.foulPlayerId = fouler.id;
    const ns = updateState(state, clock, event);
    addFoulStat(ns, fouler.id);
    addTeamFoul(ns, !isHome, state.clock.quarter);
    ns.previousPossessionTurnover = false;
    ns.previousPossessionLongRebound = false;
    // The offense gets at least 14 seconds back.
    if (ns.clock.shotClock < OFFENSE_KEEPS_BALL_SHOT_CLOCK) ns.clock = resetShotClock(ns.clock, false);
    carryPossession(ns, 'perimeter');
    return { state: ns, switchPossession: false, isDeadBall: true };
  }

  // Check for transition opportunity
  const isTransition = checkTransitionOpportunity(
    offPlayers,
    state.previousPossessionTurnover,
    state.previousPossessionLongRebound,
    state.rng,
  );

  const playType = selectPlayType(
    offPlayers[0], // PG or first in lineup
    offensiveSystem,
    { scoreDiff, gameClock: state.clock.gameClock, quarter: state.clock.quarter },
    isTransition,
    state.rng,
    offPlayers,
  );
  const situation = { scoreDiff, gameClock: state.clock.gameClock, quarter: state.clock.quarter };
  state.diagInitialSelection?.({
    initialPlayType: playType,
    ballHandlerId: offPlayers[0].id,
    isTransitionOpportunity: isTransition,
    previousPossessionWasTurnover: state.previousPossessionTurnover,
    previousPossessionWasLongRebound: state.previousPossessionLongRebound,
    transitionChance: getTransitionOpportunityChance(offPlayers),
    breakdown: explainPlayTypeSelection(offPlayers, offensiveSystem, situation),
  });

  // Who the play is for.
  const primaryPlayer = selectPrimaryPlayer(offPlayers, playType, state.rng);
  state.diagPrimarySelection?.({
    initialPlayType: playType,
    primaryPlayerId: primaryPlayer.id,
    primaryPosition: primaryPlayer.position,
  });

  const shared = { playType, primaryPlayer, offPlayers, defPlayers, isHome, ctx, pressure, rimDeterrence, offMomentum, coastMod };
  return isTransition
    ? playTransitionChain(state, { ...shared, defensiveSystem })
    : playTouches(state, shared);
}
