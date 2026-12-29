import { Player } from '@/models/player';
import { PlayByPlayEvent, TurnoverType } from '@/models/game';
import { ClockState, advanceClock, isShotClockViolation } from '../clock';
import {
  ASSIST_WINDOW_SECONDS, CLOCK_STOPS_ON_MAKES_SECONDS, TOUCH_BRING_UP_FOCUS, TOUCH_BRING_UP_POSITION,
  TOUCH_BRING_UP_SECONDS, TOUCH_DRIVE_SECONDS,
  TOUCH_FLIGHT_SECONDS, TOUCH_HANDLING_ERRORS, TOUCH_HOLD_SECONDS, TOUCH_INBOUND_SECONDS,  TOUCH_MAX_DECISIONS, TOUCH_MIN_SHOT_SECONDS, TOUCH_RELEASE_SECONDS, TOUCH_SHOOT_SECONDS, TOUCH_SWING_CREATE_PROB,
  TOUCH_SWING_SECONDS, TURNOVER_STEAL_BASE, TURNOVER_STEAL_CAP, TURNOVER_STEAL_RATING_COEF,
} from '../constants';
import { GameState, PossessionResult, addTurnoverStats, appendEvent, createEvent, updateState } from '../game-state';
import { finishShot } from '../shot-outcome';
import { resolveShot } from '../shot';
import { clockUsageMultiplier } from '../tactics';
import { Rolls, dribblesFor, drawRolls, driveOdds, lossChance, seconds } from './actions';
import { Ball, Court, TouchInput, advantageAfterPass, lowerAdvantage, shotLook } from './court';
import { chooseOption, playOnValue, weighOptions } from './decision';
import { assignMatchups } from './matchups';

const nameOf = (p: Player) => `${p.firstName} ${p.lastName}`;
const tenths = (x: number) => Math.round(x * 10) / 10;
/** Time the handler can use: whichever clock runs out first. */
const timeLeft = (c: ClockState) => Math.min(c.shotClock, c.gameClock);

/**
 * A half-court possession, one decision at a time, until a shot, a turnover or
 * a clock ends this call. An offensive rebound or a non-penalty foul brings the
 * same possession back here through GameState.touch.
 */
export function playTouches(state: GameState, input: TouchInput): PossessionResult {
  const { rng } = state;
  const { offPlayers, defPlayers, playType, primaryPlayer } = input;

  const carry = state.touch?.possessionNumber === state.possessionNumber ? state.touch : undefined;
  const matchups = assignMatchups(offPlayers, defPlayers, state.matchups, rng);
  const court = new Court(state, input, matchups);
  const pace = clockUsageMultiplier(input.ctx);

  // Who starts with it. Both rolls are drawn whether or not they are needed.
  const start = carry?.start ?? 'backcourt';
  const chosen = rng.weightedChoice(offPlayers, offPlayers.map((p) => (start === 'paint'
    ? p.ratings.rebounding : TOUCH_BRING_UP_POSITION[p.position] * (p.ratings.ballHandling * p.ratings.passing) ** TOUCH_BRING_UP_FOCUS)));
  const bringUpRoll = rng.next();
  let ball: Ball = {
    handler: offPlayers.find((p) => p.id === carry?.handlerId) ?? chosen,
    source: start === 'backcourt' ? 'bring_up' : start === 'paint' ? 'rebound' : 'restart',
    location: start, held: 0, dribbles: 0, advantage: 'none', advantagePassed: false, drove: false, spentDrives: 0, holds: 0,
  };
  let clock = state.clock;

  /** Write a step that does not end the possession. */
  const step = (outcome: 'hold' | 'drive' | 'pass', by: Player, text: string, fields: Partial<PlayByPlayEvent>) => {
    const event = createEvent(state, clock, playType, by, outcome, text);
    appendEvent(state, Object.assign(event, fields));
  };
  const describeBall = (b: Ball) => ({
    ballLocation: b.location, secondsHeld: b.held, dribbles: b.dribbles, advantage: b.advantage,
  });

  if (start === 'backcourt') {
    // Taking it out after a make costs game clock only.
    const inbound = inboundSeconds(state);
    if (inbound > 0) clock = { ...clock, gameClock: advanceClock(clock, inbound).gameClock };
    const spent = seconds(TOUCH_BRING_UP_SECONDS, bringUpRoll, pace);
    if (spent >= timeLeft(clock)) return runOut(state, input, ball, clock);
    clock = advanceClock(clock, spent);
    ball.held = spent;
    ball.dribbles = dribblesFor('bring_up', spent);
    step('hold', ball.handler, `${nameOf(ball.handler)} brings it up`, describeBall(ball));
    ball.location = 'perimeter';
  }

  let setPending = true; // until the player the set is for has decided something with the ball
  let passes = 0;

  for (let n = 0; n < TOUCH_MAX_DECISIONS; n++) {
    const rolls = drawRolls(rng);
    const left = timeLeft(clock);
    const options = weighOptions(court, ball, clock.shotClock, left, setPending);
    const pick = chooseOption(options, rolls.choice);
    state.diagDecision?.({
      possessionNumber: state.possessionNumber, handlerId: ball.handler.id, shotClock: clock.shotClock,
      continueValue: playOnValue(left, ball.advantage), action: pick.action,
    });
    if (ball.handler.id === primaryPlayer.id) setPending = false;

    if (pick.action === 'shoot') {
      // A hurried shot still beats the clock, down to the shortest possible release.
      if (left < TOUCH_MIN_SHOT_SECONDS) return runOut(state, input, ball, clock);
      const spent = Math.min(seconds(TOUCH_SHOOT_SECONDS, rolls.time), tenths(left - 0.1));
      ball.held = tenths(ball.held + spent);
      return shoot(state, court, ball, advanceClock(clock, spent), passes);
    }

    if (pick.action === 'hold') {
      const spent = seconds(TOUCH_HOLD_SECONDS, rolls.time, pace);
      if (spent >= left) return runOut(state, input, ball, clock);
      clock = advanceClock(clock, spent);
      ball.held = tenths(ball.held + spent);
      ball.dribbles = Math.max(ball.dribbles, dribblesFor(ball.source, ball.held));
      const defender = court.defenderOf(ball.handler);
      if (rolls.result < lossChance(court, 'hold', ball.handler, defender)) {
        return loseBall(state, court, ball, clock, rolls, 'hold', defender);
      }
      ball.advantage = lowerAdvantage(ball.advantage);
      ball.holds++;
      const backsOut = ball.drove;
      if (backsOut) {
        Object.assign(ball, { location: 'perimeter', drove: false });
        ball.spentDrives++;
      }
      step('hold', ball.handler,
        `${nameOf(ball.handler)} ${backsOut ? 'backs it out' : ball.dribbles > 0 ? 'keeps the dribble alive' : 'holds it'}`, describeBall(ball));
      continue;
    }

    if (pick.action === 'drive') {
      const spent = seconds(TOUCH_DRIVE_SECONDS, rolls.time);
      if (spent >= left) return runOut(state, input, ball, clock);
      const odds = driveOdds(court, ball);
      const defender = court.defenderOf(ball.handler);
      clock = advanceClock(clock, spent);
      ball.held = tenths(ball.held + spent);
      ball.dribbles = Math.max(ball.dribbles + 1, dribblesFor(ball.source, ball.held));
      if (rolls.result < odds.lost) return loseBall(state, court, ball, clock, rolls, 'drive', defender);
      const beaten = rolls.result < odds.lost + odds.beaten;
      const half = !beaten && rolls.result < odds.lost + odds.beaten + odds.half;
      if (beaten || half) {
        ball.advantage = beaten || ball.advantage === 'beaten' ? 'beaten' : 'half';
        Object.assign(ball, { advantagePassed: false, location: 'paint', drove: true });
      } else {
        ball.advantage = lowerAdvantage(ball.advantage);
        ball.spentDrives++;
      }
      step('drive', ball.handler, `${nameOf(ball.handler)} ${beaten ? 'drives past' : half ? 'gets a step on' : 'is cut off by'} ${nameOf(defender)}`, describeBall(ball));
      continue;
    }

    // Pass.
    const { receiver, toPaint } = pick;
    const release = seconds(TOUCH_RELEASE_SECONDS, rolls.time);
    const spent = tenths(release + TOUCH_FLIGHT_SECONDS);
    if (spent >= left) return runOut(state, input, ball, clock);
    clock = advanceClock(clock, spent);
    ball.held = tenths(ball.held + release);
    const guard = court.defenderOf(receiver);
    if (rolls.result < lossChance(court, 'pass', ball.handler, guard)) {
      return loseBall(state, court, ball, clock, rolls, 'pass', guard);
    }
    let handed = advantageAfterPass(ball);
    if (ball.advantage === 'none' && ball.source === 'pass' && ball.held <= TOUCH_SWING_SECONDS
      && rolls.steal < TOUCH_SWING_CREATE_PROB) handed = 'half';
    const location = toPaint ? 'paint' : 'perimeter';
    step('pass', ball.handler, `${nameOf(ball.handler)} passes to ${nameOf(receiver)}${toPaint ? ' in the paint' : ''}`, {
      receiverPlayerId: receiver.id, ballLocation: location, secondsHeld: ball.held, dribbles: ball.dribbles, advantage: handed,
    });
    passes++;
    ball = {
      handler: receiver, source: 'pass', passer: ball.handler, location, held: 0, dribbles: 0,
      advantage: handed, advantagePassed: handed !== 'none', drove: false, spentDrives: 0, holds: 0,
    };
  }

  // The safety net. Unreachable unless some decision takes no time.
  state.diagDecisionCap?.();
  return runOut(state, input, ball, clock);
}

/** Game clock that runs before the ball is back in play: only after a basket, and not late in a period. */
function inboundSeconds(state: GameState): number {
  const last = state.playByPlay[state.playByPlay.length - 1];
  const { quarter, gameClock } = state.clock;
  if (last === undefined || last.outcome !== 'made_shot' || last.quarter !== quarter) return 0;
  const stops = quarter >= 4 ? CLOCK_STOPS_ON_MAKES_SECONDS.late : CLOCK_STOPS_ON_MAKES_SECONDS.early;
  return gameClock > stops ? TOUCH_INBOUND_SECONDS : 0;
}

/** The clock beats the offense: a violation, or the period ends with no shot. */
function runOut(state: GameState, input: TouchInput, ball: Ball, clock: ClockState): PossessionResult {
  const end = advanceClock(clock, timeLeft(clock));
  const violation = isShotClockViolation(end);
  const event = createEvent(state, end, input.playType, ball.handler, violation ? 'turnover' : 'end_of_period',
    violation ? `Shot clock violation by ${nameOf(ball.handler)}` : 'Time runs out before a shot');
  if (violation) event.turnoverType = 'shot_clock_violation';
  event.ballLocation = ball.location;
  const ns = updateState(state, end, event);
  // A dead ball or a new period: nothing for the next team to run on.
  ns.previousPossessionTurnover = false;
  ns.previousPossessionLongRebound = false;
  return { state: ns, switchPossession: true, isDeadBall: true };
}

/** The ball is lost, to the defender on this play or out of play. */
function loseBall(
  state: GameState, court: Court, ball: Ball, clock: ClockState, rolls: Rolls, how: 'pass' | 'drive' | 'hold', defender: Player,
): PossessionResult {
  const hands = court.rating(defender, 'steal') / 80;
  const stolen = rolls.steal < Math.min(TURNOVER_STEAL_CAP, TURNOVER_STEAL_BASE + hands * TURNOVER_STEAL_RATING_COEF);
  let type: TurnoverType = stolen ? 'steal' : 'bad_pass';
  if (!stolen && how !== 'pass') {
    let left = rolls.detail;
    type = (TOUCH_HANDLING_ERRORS.find(([, share]) => (left -= share) < 0) ?? TOUCH_HANDLING_ERRORS[0])[0];
  }
  const handler = nameOf(ball.handler);
  const text = stolen
    ? `${nameOf(defender)} steals ${how === 'pass' ? 'the pass from' : 'it from'} ${handler}`
    : how === 'pass' ? `Bad pass by ${handler} (turnover)` : `${handler} turnover (${type.replaceAll('_', ' ')})`;
  const event = createEvent(state, clock, court.input.playType, ball.handler, 'turnover', text);
  Object.assign(event, {
    turnoverType: type, ballLocation: ball.location, secondsHeld: ball.held, dribbles: ball.dribbles, advantage: ball.advantage,
  });
  if (how === 'drive') event.duringDrive = true;
  if (stolen) {
    event.stealPlayerId = defender.id;
    event.stealCause = how === 'pass' ? 'bad_pass' : 'lost_ball';
  }
  const ns = updateState(state, clock, event);
  addTurnoverStats(ns, ball.handler.id, stolen ? defender.id : undefined);
  // Only a steal leaves the ball live to run with; anything else is a whistle.
  ns.previousPossessionTurnover = stolen;
  ns.previousPossessionLongRebound = false;
  return { state: ns, switchPossession: true, isDeadBall: !stolen };
}

function shoot(state: GameState, court: Court, ball: Ball, release: ClockState, passes: number): PossessionResult {
  const { input } = court;
  const { handler } = ball;
  const look = shotLook(input.playType, handler.id === input.primaryPlayer.id, ball);
  const { zones, weights } = court.zones(handler, look);
  const zone = state.rng.weightedChoice(zones, weights);
  const defender = court.defenderOf(handler);
  const result = resolveShot(
    handler, court.fatigue(handler), defender, court.fatigue(defender), zone, look.action, state.rng, court.form(handler),
    court.shotContext(handler, ball.advantage, ball.advantagePassed, release.shotClock));
  // The only assist source: the last pass, if the shot came straight off it.
  const assister = ball.held <= ASSIST_WINDOW_SECONDS ? ball.passer : undefined;

  state.diagShot?.({
    initialPlayType: input.playType,
    terminalPlayType: look.action,
    passCount: passes,
    initialDoubled: false,
    advantageCashed: ball.advantage !== 'none',
    zone,
    made: result.made,
    assisted: result.made && assister !== undefined,
    emittedPlayType: input.playType,
    shooterId: handler.id,
    zoneThreePointBias: court.threeBias,
    zoneRimDeterrence: input.rimDeterrence,
    zoneSpacing: court.spacing(handler),
  });

  return finishShot(state, {
    finisher: handler, finisherFatigue: court.fatigue(handler), finisherDefender: defender, shotZone: zone,
    shotResult: result, shotClockState: release, eventPlayType: input.playType, assister,
    touch: {
      ballLocation: ball.location, secondsHeld: ball.held, dribbles: ball.dribbles, advantage: ball.advantage, shotStyle: look.style,
    },
  }, input.offPlayers, input.defPlayers, input.isHome);
}
