import { Player } from '@/models/player';
import { OffensiveSystem, DefensiveSystem } from '@/models/team';
import { advanceClock, isShotClockViolation } from './clock';
import { resolveFreeThrows } from './shot';
import { selectPlayType, selectPrimaryPlayer, checkTransitionOpportunity, explainPlayTypeSelection, getTransitionOpportunityChance } from './play-types';
import { buildContext, clockUsageMultiplier, shouldIntentionalFoul } from './tactics';
import { rimProtection, defensivePressure } from './defense';
import {
  GameState, PossessionResult, addFoulStat, addFreeThrowStats, addScore, addTeamFoul, createEvent, updateState,
} from './game-state';
import { playTransitionChain } from './transition-chain';
import {
  BASE_POSSESSION_TIME_MIN, BASE_POSSESSION_TIME_MAX,
  TRANSITION_POSSESSION_TIME_MIN, TRANSITION_POSSESSION_TIME_MAX,
  NON_SHOOTING_FOUL_RATE, TEAM_FOUL_BONUS_THRESHOLD,
  COAST_LEAD_START, COAST_LEAD_FULL, COAST_SHOT_EFFORT_MAX,
} from './constants';

export type { GameState, PossessionResult } from './game-state';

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
    const clock = advanceClock(state.clock, state.rng.nextInt(2, 4));
    const fouled = offPlayers[0];
    const fouler = defPlayers[state.rng.nextInt(0, defPlayers.length - 1)];
    const ft = resolveFreeThrows(fouled, state.fatigue.get(fouled.id) ?? 0, 2, state.rng);
    const desc = `Intentional foul on ${fouled.firstName} ${fouled.lastName}. FT: ${ft.made}/${ft.attempted}`;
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
    const clock = advanceClock(state.clock, state.rng.nextInt(2, 5));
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
      `Loose-ball foul on ${fouler.firstName} ${fouler.lastName}`);
    event.foulPlayerId = fouler.id;
    const ns = updateState(state, clock, event);
    addFoulStat(ns, fouler.id);
    addTeamFoul(ns, !isHome, state.clock.quarter);
    ns.previousPossessionTurnover = false;
    ns.previousPossessionLongRebound = false;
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

  // Determine possession time, then stretch/shrink it for clock management.
  // Cap at the shot clock remaining — after an offensive rebound only 14s are
  // left, so a possession can't run the full 24 (which would otherwise produce
  // a flood of phantom shot-clock violations).
  const baseTime = isTransition
    ? state.rng.nextInt(TRANSITION_POSSESSION_TIME_MIN, TRANSITION_POSSESSION_TIME_MAX)
    : state.rng.nextInt(BASE_POSSESSION_TIME_MIN, BASE_POSSESSION_TIME_MAX);
  const stretched = Math.round(baseTime * clockUsageMultiplier(ctx));
  const possTime = Math.max(1, Math.min(state.clock.shotClock - 1, stretched));

  // Advance clock
  const newClock = advanceClock(state.clock, possTime);

  // Check shot clock violation
  if (isShotClockViolation(newClock) && newClock.gameClock > 0) {
    const event = createEvent(state, newClock, playType, offPlayers[0], 'turnover',
      `Shot clock violation by ${offPlayers[0].firstName} ${offPlayers[0].lastName}`);
    event.turnoverType = 'shot_clock_violation';

    const newState = updateState(state, newClock, event);
    return { state: newState, switchPossession: true, isDeadBall: true };
  }

  // Select primary player and defender
  const primaryPlayer = selectPrimaryPlayer(offPlayers, playType, state.rng);
  state.diagPrimarySelection?.({
    initialPlayType: playType,
    primaryPlayerId: primaryPlayer.id,
    primaryPosition: primaryPlayer.position,
  });

  return playTransitionChain(state, {
    playType, primaryPlayer, possTime, newClock, offPlayers, defPlayers, isHome,
    defensiveSystem, ctx, pressure, rimDeterrence, offMomentum, coastMod,
  });
}
