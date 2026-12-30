import { Player } from '@/models/player';
import { OffensiveSystem, DefensiveSystem } from '@/models/team';
import { ClockState, advanceClock } from './clock';
import { resolveFreeThrows } from './shot';
import { selectDefender, selectPlayType, selectPrimaryPlayer, checkTransitionOpportunity, explainPlayTypeSelection, getTransitionOpportunityChance } from './play-types';
import { buildContext, shouldIntentionalFoul } from './tactics';
import { rimProtection, defensivePressure } from './defense';
import {
  GameState, PossessionResult, addFoulStat, addFreeThrowStats, addScore, addTeamFoul, createEvent, updateState,
} from './game-state';
import { isInPenalty, nonShootingFoul } from './foul-outcome';
import { afterFreeThrows } from './live-ball';
import { playTouches } from './touch/loop';
import { playTransitionChain } from './transition-chain';
import {
  TRANSITION_NON_SHOOTING_FOUL_RATE,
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

  // A foul called on the last miss comes first, with no time passing. The ball is
  // dead, so a team that has just won it starts in its own backcourt.
  if (state.looseBallFoul) {
    const { fouler, fouled } = state.looseBallFoul;
    state.looseBallFoul = undefined;
    const last = state.playByPlay[state.playByPlay.length - 1];
    return nonShootingFoul(state, {
      fouler, fouled, clock: state.clock, playType: 'isolation', isHome, offense: offPlayers, defense: defPlayers,
      how: 'going for the rebound over', touch: { looseBall: true, miscPlay: true },
      resumes: last?.possessionNumber === state.possessionNumber ? 'perimeter' : 'backcourt',
    });
  }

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
    event.miscPlay = true;
    const ns = updateState(state, clock, event);
    addScore(ns, isHome, ft.made);
    addFoulStat(ns, fouler.id);
    addFreeThrowStats(ns, fouled.id, ft.made, ft.attempted);
    addTeamFoul(ns, !isHome, state.clock.quarter);
    return afterFreeThrows(ns, event, ft, fouler.id, offPlayers, defPlayers);
  }

  // Check for transition opportunity
  const isTransition = checkTransitionOpportunity(
    offPlayers,
    state.previousPossessionTurnover,
    state.previousPossessionLongRebound,
    state.previousPossessionFreeThrowRebound,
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
    previousPossessionWasFreeThrowRebound: state.previousPossessionFreeThrowRebound,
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

  // A fast break can be stopped by a foul before it develops. In the half court
  // these fouls happen inside the touch loop. (Until S4.5 gives transition touches.)
  if (isTransition && state.rng.nextBool(TRANSITION_NON_SHOOTING_FOUL_RATE)) {
    return nonShootingFoul(state, {
      fouler: selectDefender(defPlayers, primaryPlayer, state.rng, playType), fouled: primaryPlayer,
      clock: advanceClock(state.clock, foulTime(state.clock, state.rng.nextInt(2, 5))), playType: 'isolation', isHome, offense: offPlayers, defense: defPlayers,
    });
  }

  const shared = { playType, primaryPlayer, offPlayers, defPlayers, isHome, ctx, pressure, rimDeterrence, offMomentum, coastMod, defensiveSystem };
  return isTransition
    ? playTransitionChain(state, shared)
    : playTouches(state, { ...shared, inPenalty: isInPenalty(state, isHome) });
}
