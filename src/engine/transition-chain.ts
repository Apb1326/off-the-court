import { Player } from '@/models/player';
import { PlayType, TurnoverType } from '@/models/game';
import { DefensiveSystem } from '@/models/team';
import { SeededRNG } from '@/lib/rng';
import { advanceClock } from './clock';
import { getEffectiveRating } from './fatigue';
import { resolveShot } from './shot';
import { selectShotZone, selectDefender } from './play-types';
import { checkTurnover } from './turnover';
import { GameContext, clockUsageMultiplier, threePointBias } from './tactics';
import { DefensivePressure, shouldDoubleTeam } from './defense';
import { computeSpacing, openManWeight } from './spacing';
import { GameState, PossessionResult, addTurnoverStats, appendEvent, createEvent, updateState } from './game-state';
import { finishShot } from './shot-outcome';
import {
  TRANSITION_POSSESSION_TIME_MIN, TRANSITION_POSSESSION_TIME_MAX,
  SPACING_OPENNESS_COEF, MAX_EXTRA_PASSES, PLAY_TYPE_PASS_RATE, PASS_PROB_PASSING_COEF, PASS_PROB_SPACING_COEF,
  PASS_PROB_PRESSURE_COEF, DOUBLE_TEAM_PASS_PROB, PASS_TIME_MIN, PASS_TIME_MAX, MIN_CREATE_TIME,
  PASS_TURNOVER_BASE, PASS_TURNOVER_SKILL_COEF, PASS_TURNOVER_STEAL_COEF, PASS_TURNOVER_DT_MULT,
  PASS_TURNOVER_MIN, PASS_TURNOVER_MAX, ADVANTAGE_DRIVE_PROB, ADVANTAGE_NONDRIVE_PROB,
  ADVANTAGE_CREATE_PROB, ADVANTAGE_PERSIST_PROB, ADVANTAGE_SHOT_BONUS, ADVANTAGE_BONUS_DIMINISH,
  ADVANTAGE_BONUS_CEIL, SHOT_CLOCK_PRESSURE_THRESHOLD, SHOT_CLOCK_RUSH_PENALTY,
  SPACING_ADVANTAGE_COEF, SPACING_ADVANTAGE_MIN, SPACING_ADVANTAGE_MAX,
  TURNOVER_STEAL_BASE, TURNOVER_STEAL_RATING_COEF, TURNOVER_STEAL_CAP,
} from './constants';

export interface ChainInput {
  playType: PlayType;
  primaryPlayer: Player;
  offPlayers: Player[];
  defPlayers: Player[];
  isHome: boolean;
  defensiveSystem: DefensiveSystem;
  ctx: GameContext;
  pressure: DefensivePressure;
  rimDeterrence: number;
  offMomentum: number;
  coastMod: number;
}

/**
 * The pre-S4 possession: one up-front turnover check, a chain of at most
 * MAX_EXTRA_PASSES passes, one shot. DELETE in S4.5, when transition gets its
 * own touches. Until then it plays the possessions the transition check picks.
 */
export function playTransitionChain(state: GameState, input: ChainInput): PossessionResult {
  const {
    playType, primaryPlayer, offPlayers, defPlayers, isHome,
    defensiveSystem, ctx, pressure, rimDeterrence, offMomentum, coastMod,
  } = input;

  // Possession time, stretched or shrunk for clock management and capped at the
  // shot clock remaining.
  const baseTime = state.rng.nextInt(TRANSITION_POSSESSION_TIME_MIN, TRANSITION_POSSESSION_TIME_MAX);
  const stretched = Math.round(baseTime * clockUsageMultiplier(ctx));
  const possTime = Math.max(1, Math.min(state.clock.shotClock - 1, stretched));
  const newClock = advanceClock(state.clock, possTime);

  const defender = selectDefender(defPlayers, primaryPlayer, state.rng, playType);
  const primaryFatigue = state.fatigue.get(primaryPlayer.id) ?? 0;
  const defFatigue = state.fatigue.get(defender.id) ?? 0;

  // Lineup spacing from the four OFF-BALL players (everyone except the finisher,
  // who is already fixed here). Centered on a league-average off-ball four, so
  // an average lineup nets zero. offPlayers is iterated in lineup order with the
  // finisher filtered out — deterministic, no RNG.
  const offBallFour = offPlayers.filter((p) => p.id !== primaryPlayer.id);
  const spacing = computeSpacing(offBallFour);

  // The defense may send a second man at an elite scorer.
  const doubleTeamed = (playType === 'isolation' || playType === 'post_up' || playType === 'pick_and_roll')
    && shouldDoubleTeam(primaryPlayer, defensiveSystem, state.rng);

  // Turnover check (defensive pressure + the chaos of a double-team add risk)
  const turnoverResult = checkTurnover(
    primaryPlayer, primaryFatigue, defPlayers,
    state.fatigue, playType, state.rng,
    pressure.stealMult * (doubleTeamed ? 1.3 : 1),
  );

  if (turnoverResult.occurred) {
    let desc = `${primaryPlayer.firstName} ${primaryPlayer.lastName} turnover (${turnoverResult.type?.replaceAll('_', ' ')})`;
    if (turnoverResult.stealBy) {
      desc = `${turnoverResult.stealBy.firstName} ${turnoverResult.stealBy.lastName} steals from ${primaryPlayer.firstName} ${primaryPlayer.lastName}`;
    }

    const event = createEvent(state, newClock, playType, primaryPlayer, 'turnover', desc);
    event.turnoverType = turnoverResult.type;
    if (turnoverResult.stealBy) {
      event.stealPlayerId = turnoverResult.stealBy.id;
      event.stealCause = 'lost_ball'; // checkTurnover models a strip of the handler
    }

    const newState = updateState(state, newClock, event);
    addTurnoverStats(newState, primaryPlayer.id, turnoverResult.stealBy?.id);
    // Only a steal leaves the ball live to run with.
    const live = turnoverResult.stealBy !== undefined;
    newState.previousPossessionTurnover = live;
    newState.previousPossessionLongRebound = false;

    return { state: newState, switchPossession: true, isDeadBall: !live };
  }

  // --- Ball-movement chain --------------------------------------------------
  // The possession can now DEVELOP. The initial action above creates (or fails
  // to create) an advantage; if it does, the offense relocates the ball to a
  // teammate to exploit it before the defense recovers. Quality is keyed to the
  // ADVANTAGE STATE, never the raw pass count: a pass that cashes a live
  // advantage (kick-out off a double-team, drive-and-kick off a collapsed
  // defense) earns a bonus with diminishing returns and a hard ceiling; a
  // no-advantage reset/swing earns nothing but still costs clock and carries
  // bad-pass risk. Hard bound: initial + up to MAX_EXTRA_PASSES actions.
  let finisher = primaryPlayer;
  let finisherDefender = defender;
  let finisherFatigue = primaryFatigue;
  let finisherDefFatigue = defFatigue;
  let finisherPlayType = playType;
  let finisherDoubled = doubleTeamed;
  let assister: Player | undefined; // the player who threw the pass into the shot
  let advantageBonus = 0;           // accumulated, advantage-driven shot-quality bonus
  let passSeconds = 0;              // shot-clock burned by the extra passes
  const passes: CompletedPass[] = []; // completed passes, written out just before the terminal event

  // A double-team is two-on-the-ball, so it IS a live advantage; otherwise a real
  // drive (rim pressure that collapses the help) creates one more often than a
  // stationary action.
  let advantageActive = doubleTeamed;
  if (!advantageActive) {
    const driveType = playType === 'isolation' || playType === 'pick_and_roll'
      || playType === 'post_up' || playType === 'cut' || playType === 'transition';
    advantageActive = state.rng.nextBool(driveType ? ADVANTAGE_DRIVE_PROB : ADVANTAGE_NONDRIVE_PROB);
  }

  for (let pass = 0; pass < MAX_EXTRA_PASSES; pass++) {
    const candidates = offPlayers.filter((p) => p.id !== finisher.id);
    if (candidates.length === 0) break;

    // Pass probability: passing/IQ, spacing (open lanes), and a pressured/doubled
    // primary giving it up, all CENTERED on the play-type base. A double-team on
    // the FIRST decision almost always forces the kick-out.
    let passProb: number;
    if (pass === 0 && doubleTeamed) {
      passProb = DOUBLE_TEAM_PASS_PROB;
    } else {
      const skill = (finisher.ratings.passing + finisher.ratings.offensiveIQ) / 2 - 40;
      passProb = PLAY_TYPE_PASS_RATE[finisherPlayType]
        + PASS_PROB_PASSING_COEF * skill
        + PASS_PROB_SPACING_COEF * spacing
        + PASS_PROB_PRESSURE_COEF * pressure.contestBonus;
      passProb = Math.max(0.02, Math.min(0.97, passProb));
    }
    if (!state.rng.nextBool(passProb)) break;

    // Each extra pass burns a couple seconds of shot clock.
    const thisPassSeconds = state.rng.nextInt(PASS_TIME_MIN, PASS_TIME_MAX);
    passSeconds += thisPassSeconds;

    // Bad-pass / steal risk on the pass itself — small, centered on passer skill
    // and the best defender's hands; a kick-out out of a double-team is riskier.
    const skillNorm = (finisher.ratings.passing + finisher.ratings.offensiveIQ) / 2 / 80;
    const stealer = bestStealer(defPlayers, state.fatigue);
    const stealNorm = getEffectiveRating(stealer.ratings.steal, state.fatigue.get(stealer.id) ?? 0) / 80;
    let toRisk = PASS_TURNOVER_BASE
      - PASS_TURNOVER_SKILL_COEF * (skillNorm - 0.5)
      + PASS_TURNOVER_STEAL_COEF * (stealNorm - 0.5);
    if (pass === 0 && doubleTeamed) toRisk *= PASS_TURNOVER_DT_MULT;
    toRisk = Math.max(PASS_TURNOVER_MIN, Math.min(PASS_TURNOVER_MAX, toRisk * pressure.stealMult));

    if (state.rng.nextBool(toRisk)) {
      // The pass is lost. Half-ish of forced giveaways are steals (the defender's
      // hands), the rest a bad pass out of bounds.
      const stolen = state.rng.nextBool(Math.min(TURNOVER_STEAL_CAP, TURNOVER_STEAL_BASE + stealNorm * TURNOVER_STEAL_RATING_COEF));
      // Under a second can be left, and a play still takes time.
      const toElapsed = Math.max(1, Math.min(state.clock.shotClock - 1, possTime));
      const toClock = advanceClock(state.clock, toElapsed);
      const toType: TurnoverType = stolen ? 'steal' : 'bad_pass';
      const desc = stolen
        ? `${stealer.firstName} ${stealer.lastName} steals the pass from ${finisher.firstName} ${finisher.lastName}`
        : `Bad pass by ${finisher.firstName} ${finisher.lastName} (turnover)`;
      // PBP events carry the possession's ORIGINATING play-type label (Synergy
      // semantics); shot math still uses the physical finisher action.
      const event = createEvent(state, toClock, playType, finisher, 'turnover', desc);
      event.turnoverType = toType;
      if (stolen) {
        event.stealPlayerId = stealer.id;
        event.stealCause = 'bad_pass';
      }
      appendPasses(state, passes, playType, toElapsed);
      const ns = updateState(state, toClock, event);
      addTurnoverStats(ns, finisher.id, stolen ? stealer.id : undefined);
      ns.previousPossessionTurnover = stolen;
      ns.previousPossessionLongRebound = false;
      return { state: ns, switchPossession: true, isDeadBall: !stolen };
    }

    // The ball moves to a teammate, weighted toward the open shooter via the
    // spacing model (openManWeight). When a live advantage is being exploited the
    // weighting sharpens toward the shot worth creating.
    const receiver = selectReceiver(candidates, advantageActive, state.rng);

    // Cash the advantage (if any) into shot quality, with diminishing returns and
    // a hard ceiling, then let the defense (usually) recover. A no-advantage swing
    // earns nothing but can occasionally manufacture a fresh advantage.
    if (advantageActive) {
      const inc = ADVANTAGE_SHOT_BONUS * (pass === 0 ? 1 : ADVANTAGE_BONUS_DIMINISH);
      advantageBonus = Math.min(ADVANTAGE_BONUS_CEIL, advantageBonus + inc);
      advantageActive = state.rng.nextBool(ADVANTAGE_PERSIST_PROB);
    } else {
      advantageActive = state.rng.nextBool(ADVANTAGE_CREATE_PROB);
    }

    passes.push({ passer: finisher, receiver, seconds: thisPassSeconds });
    assister = finisher; // the thrower of THIS pass; overwritten only if a later pass lands the shot
    finisher = receiver;
    finisherDefender = selectDefender(defPlayers, receiver, state.rng, 'spot_up');
    finisherFatigue = state.fatigue.get(receiver.id) ?? 0;
    finisherDefFatigue = state.fatigue.get(finisherDefender.id) ?? 0;
    finisherPlayType = selectReceiverPlayType(receiver, state.rng);
    finisherDoubled = false; // only the initial primary was the doubled man
  }

  // The shot is taken when the chain ends. Pass time is absorbed into the
  // possession's create window (mean possession length is unchanged for the
  // common case), and only extends a short possession into late clock — exactly
  // the tension the per-pass cost is meant to create. Capped at the shot clock.
  const shotElapsed = Math.min(
    Math.max(1, state.clock.shotClock - 1),
    Math.max(possTime, MIN_CREATE_TIME + passSeconds),
  );
  const shotClockState = advanceClock(state.clock, shotElapsed);

  // Late-shot-clock floor: under the pressure threshold the offense is forced
  // into a worse look because the alternative is a violation.
  const rushPenalty = shotClockState.shotClock < SHOT_CLOCK_PRESSURE_THRESHOLD
    ? SHOT_CLOCK_RUSH_PENALTY : 0;

  // A cashed advantage only becomes a clean look on a spaced floor; in a packed
  // paint the help recovers. Centered on league-average spacing, so net-neutral.
  const advSpacingFactor = Math.max(SPACING_ADVANTAGE_MIN,
    Math.min(SPACING_ADVANTAGE_MAX, 1 + SPACING_ADVANTAGE_COEF * spacing));
  const realizedAdvantageBonus = advantageBonus * advSpacingFactor;

  // Shot attempt — shaped by rim protection, late-game three-point chasing, and
  // lineup spacing (good spacing opens the rim, mid-range donates, threes flat-
  // to-up).
  const shotThreePointBias = threePointBias(ctx);
  const shotZone = selectShotZone(finisher, finisherPlayType, state.rng, {
    threePointBias: shotThreePointBias,
    rimDeterrence,
    spacing,
  });
  // More spacing → the on-ball defender gets less help → a softer contest,
  // routed through the existing contest/contestBonus path as a centered
  // subtraction from the effective pressure bonus. Poor spacing → tougher.
  const spacingPressureBonus = pressure.contestBonus - SPACING_OPENNESS_COEF * spacing;
  const shotResult = resolveShot(
    finisher, finisherFatigue,
    finisherDefender, finisherDefFatigue,
    shotZone, finisherPlayType, state.rng,
    state.shootingForm.get(finisher.id) ?? 0,
    {
      pressureBonus: spacingPressureBonus,
      foulMult: pressure.foulMult,
      doubleTeamed: finisherDoubled,
      momentum: offMomentum,
      advantageBonus: realizedAdvantageBonus,
      rushPenalty,
      effortMod: coastMod,
    },
  );
  // Origin label for the emitted event (see the turnover emission note above).
  const eventPlayType = playType;

  // Diagnostic emission (observer only) — no RNG, no state mutation.
  state.diagShot?.({
    initialPlayType: playType,
    terminalPlayType: finisherPlayType,
    passCount: passes.length,
    initialDoubled: doubleTeamed,
    advantageCashed: advantageBonus > 0,
    zone: shotZone,
    made: shotResult.made,
    assisted: shotResult.made && assister !== undefined,
    emittedPlayType: eventPlayType,
    shooterId: finisher.id,
    zoneThreePointBias: shotThreePointBias,
    zoneRimDeterrence: rimDeterrence,
    zoneSpacing: spacing,
  });

  appendPasses(state, passes, playType, shotElapsed);

  return finishShot(state, {
    finisher, finisherFatigue, finisherDefender, shotZone, shotResult, shotClockState, eventPlayType, assister,
  }, offPlayers, defPlayers, isHome);
}

// --- Ball-movement chain helpers -------------------------------------------

// The best ball-hawk on the floor, used to attribute steals on a stolen pass and
// to scale per-pass bad-pass risk. Mirrors the read in turnover.ts.
function bestStealer(defenders: Player[], fatigue: Map<string, number>): Player {
  return defenders.reduce((best, d) => {
    const f = fatigue.get(d.id) ?? 0;
    const fb = fatigue.get(best.id) ?? 0;
    const r = getEffectiveRating(d.ratings.steal, f) + getEffectiveRating(d.ratings.defensiveIQ, f);
    const rb = getEffectiveRating(best.ratings.steal, fb) + getEffectiveRating(best.ratings.defensiveIQ, fb);
    return r > rb ? d : best;
  });
}

// Choose the teammate the ball moves to, weighted toward the open shooter via the
// spacing model's openManWeight. When a live advantage is being exploited the
// weighting sharpens (squared) toward the shot most worth creating — but the shot
// is still resolved from the receiver's own ratings, so a non-shooter is never
// fed an "open three" the engine would mis-score as a quality look.
function selectReceiver(candidates: Player[], advantageActive: boolean, rng: SeededRNG): Player {
  const weights = candidates.map((p) => {
    const w = openManWeight(p);
    return advantageActive ? w * w : w;
  });
  return rng.weightedChoice(candidates, weights);
}

// The action the receiver finishes with, in character: a shooter spots up, a big
// cuts to the rim, a driver attacks the closeout (a drive or a pull-up), a
// connector takes the handoff. The blend is tuned so the post-pass shot mix
// mirrors the league rim/mid/three shares instead of funneling every kick-out
// into a catch-and-shoot three.
function selectReceiverPlayType(receiver: Player, rng: SeededRNG): PlayType {
  const types: PlayType[] = ['spot_up', 'cut', 'isolation', 'handoff'];
  const weights = [
    0.24 + receiver.tendencies.spotUpFreq * 2.0 + receiver.ratings.outsideShooting / 80,
    0.38 + receiver.tendencies.cutFreq * 2.0 + receiver.ratings.interiorScoring / 80,
    0.66 + receiver.tendencies.isolationFreq * 1.5 + receiver.ratings.ballHandling / 80, // attack the closeout
    0.30 + receiver.tendencies.handoffFreq * 2.0,
  ];
  return rng.weightedChoice(types, weights);
}

interface CompletedPass {
  passer: Player;
  receiver: Player;
  seconds: number; // drawn in the chain: from this release to the next event
}

// Writes the chain's completed passes, just before the terminal event they lead
// to. Record-keeping only: no RNG, and the game clock is not advanced. Times are
// counted back from the terminal event, so the last pass sits its own drawn
// seconds before the shot; with little time left, early passes can share a time.
function appendPasses(state: GameState, passes: CompletedPass[], playType: PlayType, terminalElapsed: number): void {
  let secondsBack = passes.reduce((sum, p) => sum + p.seconds, 0);
  for (const { passer, receiver, seconds } of passes) {
    const clock = advanceClock(state.clock, Math.max(0, terminalElapsed - secondsBack));
    const event = createEvent(state, clock, playType, passer, 'pass',
      `${passer.firstName} ${passer.lastName} passes to ${receiver.firstName} ${receiver.lastName}`);
    event.receiverPlayerId = receiver.id;
    appendEvent(state, event);
    secondsBack -= seconds;
  }
}
