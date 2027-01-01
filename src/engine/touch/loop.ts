import { Player } from '@/models/player';
import { PassKind, PlayByPlayEvent, TurnoverType } from '@/models/game';
import { ClockState, advanceClock, isShotClockViolation } from '../clock';
import {
  ASSIST_WINDOW_SECONDS, TOUCH_AHEAD_SECONDS, CLOCK_STOPS_ON_MAKES_SECONDS, TOUCH_BREAK_SECONDS, TOUCH_BREAK_START, TOUCH_BREAK_TRADE_CHANCE,
  TOUCH_BRING_UP_SECONDS, TOUCH_CHARGE_BY_HELPER, TOUCH_DRIVE_SECONDS, TOUCH_FLIGHT_SECONDS, TOUCH_HOLD_SECONDS,
  TOUCH_INBOUND_SECONDS, TOUCH_MAX_DECISIONS, TOUCH_MIN_SHOT_SECONDS, TOUCH_PUSH_SECONDS, TOUCH_PUTBACK_SECONDS,
  TOUCH_POST_SECONDS, TOUCH_RELEASE_SECONDS, TOUCH_SCREEN_SECONDS, TOUCH_SET_GIVEN_UP_SECONDS, TOUCH_SHOOT_SECONDS,
  TOUCH_SWING_CREATE_PROB, TOUCH_SWING_SECONDS,
} from '../constants';
import { GameState, PossessionResult, addTurnoverStats, appendEvent, createEvent, updateState, winBall } from '../game-state';
import { doubleTeamChance } from '../defense';
import { nonShootingFoul } from '../foul-outcome';
import { finishShot } from '../shot-outcome';
import { resolveShot } from '../shot';
import { clockUsageMultiplier } from '../tactics';
import { LossOdds, dribbleLoss, dribblesFor, drawRolls, driveOdds, foulChance, isLeftOpen, offBallFoulChance, passLoss, postOdds, seconds } from './actions';
import {
  Ball, Court, LOOKS, Shot, ShotLook, TouchInput, advantageAfterPass, betterAdvantage, bringUpWeight, lowerAdvantage, runAdvantage, shotLook,
} from './court';
import { chooseOption, offBallScreener, playOnValue, setIsRun, weighOptions } from './decision';
import { Help, helpChance, pickHelper, swapChance } from './help';
import { labelPlay } from './labels';
import { assignMatchups, pickByRoll } from './matchups';
import { arrival, arrivalOdds, coverageOdds, illegalScreenChance, pickCoverage, pickScreener, popChance, screenHalfChance } from './screens';

const nameOf = (p: Player) => `${p.firstName} ${p.lastName}`;
const tenths = (x: number) => Math.round(x * 10) / 10;
/** Time the handler can use: whichever clock runs out first. */
const timeLeft = (c: ClockState) => Math.min(c.shotClock, c.gameClock);

/**
 * A possession, one decision at a time, until a shot, a turnover or a clock ends
 * this call. An offensive rebound or a non-penalty foul brings the same
 * possession back here through GameState.touch. A fast break starts with the
 * player who won the ball and a defense that is not set; when it runs out the
 * possession goes on in the half court, on the same clock.
 */
export function playTouches(state: GameState, input: TouchInput): PossessionResult {
  const { rng } = state;
  const { offPlayers, defPlayers, playType, primaryPlayer } = input;

  // Where the ball was just won only matters to a team that runs with it.
  const isWin = state.touch?.far !== undefined;
  const carry = state.touch?.possessionNumber === state.possessionNumber && isWin === input.isBreak ? state.touch : undefined;
  const plan = assignMatchups(offPlayers, defPlayers, state.matchups, rng);
  const coverage = state.coverage = coverageFor(state, input, plan);
  const court = new Court(state, input, coverage);
  const pace = clockUsageMultiplier(input.ctx);

  // Who starts with it. Both rolls are drawn whether or not they are needed.
  const start = carry?.start ?? 'backcourt';
  const chosen = rng.weightedChoice(offPlayers, offPlayers.map((p) => (start === 'paint' ? p.ratings.rebounding : bringUpWeight(p))));
  const bringUpRoll = rng.next();
  let ball: Ball = {
    handler: offPlayers.find((p) => p.id === carry?.handlerId) ?? chosen,
    source: start === 'backcourt' || input.isBreak ? 'bring_up' : start === 'paint' ? 'rebound' : 'restart',
    location: start, held: 0, dribbles: 0, advantage: 'none', advantagePassed: false, drove: false, spentDrives: 0, holds: 0,
  };
  let clock = state.clock;
  if (input.isBreak) {
    const far = carry?.far ?? true;
    const odds = TOUCH_BREAK_START[far ? 'far' : 'near'];
    const lead = bringUpRoll < odds.beaten ? 'beaten' : bringUpRoll < odds.beaten + odds.half ? 'half' : 'none';
    ball.run = { from: clock.gameClock, now: clock.gameClock, lead, far, fresh: true };
    ball.advantage = lead;
  }
  if (start === 'paint') {
    court.goesInside(ball.handler, clock.gameClock);
    ball.scramble = court.scramble(clock.gameClock);
  }

  let news = ''; // what the defense just did, told with the next event
  /** Write a step that does not end the possession. */
  const step = (outcome: 'hold' | 'drive' | 'pass' | 'screen' | 'post', by: Player, text: string, fields: Partial<PlayByPlayEvent>) => {
    const event = createEvent(state, clock, playType, by, outcome, news + text);
    news = '';
    appendEvent(state, Object.assign(event, fields));
  };

  if (start === 'backcourt' && !input.isBreak) {
    // Taking it out after a make costs game clock only.
    const inbound = inboundSeconds(state);
    if (inbound > 0) clock = { ...clock, gameClock: advanceClock(clock, inbound).gameClock };
    const spent = seconds(TOUCH_BRING_UP_SECONDS, bringUpRoll, pace);
    if (spent >= timeLeft(clock)) return runOut(state, input, ball, clock);
    clock = advanceClock(clock, spent);
    ball.held = spent;
    ball.dribbles = dribblesFor(ball, spent);
    step('hold', ball.handler, `${nameOf(ball.handler)} brings it up`, describeBall(ball));
    ball.location = 'perimeter';
  }

  // Until the set has been run. A break is not run for anyone once it is over.
  let setPending = true;
  let passes = 0;

  for (let n = 0; n < TOUCH_MAX_DECISIONS; n++) {
    const rolls = drawRolls(rng);
    const left = timeLeft(clock);

    if (ball.run) {
      ball.run.now = clock.gameClock;
      if (ball.run.fresh) {
        ball.run.fresh = false;
        // Getting back, someone may have to take whoever is nearest.
        const chance = TOUCH_BREAK_TRADE_CHANCE[ball.run.far ? 'far' : 'near'];
        const others = offPlayers.filter((p) => p.id !== ball.handler.id && court.defenderOf(p).id !== court.defenderOf(ball.handler).id);
        if (rolls.recover < chance && others.length > 0) {
          const other = others[pickByRoll(others.map(() => 1), rolls.double)];
          court.switchMen(ball.handler, other);
          news = `${nameOf(court.defenderOf(ball.handler))} and ${nameOf(court.defenderOf(other))} trade men getting back. `;
        }
      }
      if (ball.location !== 'backcourt' && tenths(ball.run.from - clock.gameClock) >= TOUCH_BREAK_SECONDS) {
        ball.run = undefined;
        news += 'The defense is back. ';
      }
    }
    if (input.isBreak && !ball.run) setPending = false;
    const isPrimary = ball.handler.id === primaryPlayer.id;
    if (clock.shotClock < TOUCH_SET_GIVEN_UP_SECONDS) setPending = false;

    // Once a possession, the defense decides whether to double the player the set is for.
    if (ball.handler.id === primaryPlayer.id && !coverage.doubleDecided && !ball.run) {
      coverage.doubleDecided = true;
      const chance = doubleTeamChance(primaryPlayer, input.defensiveSystem, court.usageShare(primaryPlayer));
      const second = rolls.double < chance ? pickHelper(court.helpers(primaryPlayer), rolls.double / chance) : undefined;
      if (second) {
        ball.help = { ...second, kind: 'double' };
        court.leavesMan(second.defender, clock.gameClock);
        news += `${nameOf(second.defender)} leaves ${nameOf(second.left)} to double ${nameOf(primaryPlayer)}. `;
      }
    }

    const options = weighOptions(court, ball, clock.shotClock, left, setPending);
    const pick = chooseOption(options, rolls.choice);
    state.diagDecision?.({
      possessionNumber: state.possessionNumber, handlerId: ball.handler.id, shotClock: clock.shotClock,
      continueValue: playOnValue(left, ball.advantage), action: pick.action === 'putback' ? 'shoot' : pick.action, passKind: pick.action === 'pass' ? pick.kind : undefined,
      eventIndex: state.playByPlay.length, guarding: new Map(coverage.men),
    });
    if (setIsRun(playType, isPrimary, ball, clock.shotClock)) setPending = false;

    if (pick.action === 'shoot' || pick.action === 'putback') {
      // A hurried shot still beats the clock, down to the shortest possible release.
      if (left < TOUCH_MIN_SHOT_SECONDS) return tellFirst(news, state, () => runOut(state, input, ball, clock));
      const isPutback = pick.action === 'putback';
      const spent = Math.min(seconds(isPutback ? TOUCH_PUTBACK_SECONDS : TOUCH_SHOOT_SECONDS, rolls.time), tenths(left - 0.1));
      const startedAt = ball.held;
      ball.held = tenths(ball.held + spent);
      const look = isPutback ? LOOKS.putback : shotLook(ball);
      return tellFirst(news, state, () => shoot(state, court, ball, look, startedAt, advanceClock(clock, spent), passes));
    }

    if (pick.action === 'hold') {
      const pushes = ball.location === 'backcourt' ? ball.run : undefined;
      const spent = pushes ? seconds(TOUCH_PUSH_SECONDS[pushes.far ? 'far' : 'near'], rolls.time) : seconds(TOUCH_HOLD_SECONDS, rolls.time, pace);
      if (spent >= left) return tellFirst(news, state, () => runOut(state, input, ball, clock));
      clock = advanceClock(clock, spent);
      ball.held = tenths(ball.held + spent);
      ball.dribbles = Math.max(ball.dribbles, dribblesFor(ball, ball.held));
      const defender = court.defenderOf(ball.handler);
      const loss = dribbleLoss(court, ball, 'hold');
      if (rolls.result < loss.total) return tellFirst(news, state, () => loseBall(state, court, ball, clock, loss, rolls.result, rolls.who, 'hold'));
      if (rolls.result < loss.total + foulChance(court, 'hold', defender)) {
        return tellFirst(news, state, () => foulOnBall(state, input, ball, clock, defender, 'reaching in on'));
      }
      if (pushes) {
        ball.advantage = runAdvantage(pushes, clock.gameClock);
        step('hold', ball.handler, `${nameOf(ball.handler)} pushes it up the floor`, describeBall(ball));
        ball.location = 'perimeter';
        continue;
      }
      const stops = ball.run !== undefined;
      ball.run = undefined; // waiting for the others lets the defense get back
      ball.advantage = lowerAdvantage(ball.advantage);
      ball.holds++;
      if (ball.screen) ball.screen = { ...ball.screen, live: false };
      ball.scramble = undefined; // the defense has found its men again
      const backsOut = ball.drove;
      if (backsOut) {
        Object.assign(ball, { location: 'perimeter', drove: false, help: undefined });
        ball.spentDrives++;
      }
      step('hold', ball.handler,
        `${nameOf(ball.handler)} ${backsOut ? 'backs it out' : stops ? 'slows it down' : ball.dribbles > 0 ? 'keeps the dribble alive' : 'holds it'}`, describeBall(ball));
      continue;
    }

    if (pick.action === 'drive') {
      const spent = seconds(TOUCH_DRIVE_SECONDS, rolls.time);
      if (spent >= left) return tellFirst(news, state, () => runOut(state, input, ball, clock));
      const loss = dribbleLoss(court, ball, 'drive');
      const defender = court.defenderOf(ball.handler);
      clock = advanceClock(clock, spent);
      ball.droveAt = ball.held;
      ball.held = tenths(ball.held + spent);
      ball.dribbles = Math.max(ball.dribbles + 1, dribblesFor(ball, ball.held));
      if (rolls.result < loss.total) return tellFirst(news, state, () => loseBall(state, court, ball, clock, loss, rolls.result, rolls.who, 'drive'));
      const notRun = loss.total + foulChance(court, 'drive', defender);
      if (rolls.result < notRun) {
        return tellFirst(news, state, () => foulOnBall(state, input, ball, clock, defender, 'bumping'));
      }
      const odds = driveOdds(court, ball, notRun);
      const beaten = rolls.result < notRun + odds.beaten;
      const half = !beaten && rolls.result < notRun + odds.beaten + odds.half;
      let arrives = '';
      if (beaten || half) {
        ball.advantage = beaten || ball.advantage === 'beaten' ? 'beaten' : 'half';
        Object.assign(ball, { advantagePassed: false, location: 'paint', drove: true });
        court.goesInside(ball.handler, clock.gameClock);
        // A doubled player already has a second defender on them.
        const helper = ball.help === undefined && rolls.help < helpChance(court, ball.advantage, ball.run !== undefined) ? pickHelper(court.helpers(ball.handler, ball.screen), rolls.who) : undefined;
        if (helper) {
          ball.help = { ...helper, kind: 'help' };
          court.leavesMan(helper.defender, clock.gameClock);
          court.goesInside(helper.defender, clock.gameClock);
          arrives = `. ${nameOf(helper.defender)} steps in, leaving ${nameOf(helper.left)}`;
        }
      } else {
        ball.advantage = lowerAdvantage(ball.advantage);
        ball.spentDrives++;
        if (ball.run) ball.run.lead = 'none'; // the ball is stopped
      }
      step('drive', ball.handler, `${nameOf(ball.handler)} ${beaten ? 'drives past' : half ? 'gets a step on' : 'is cut off by'} ${nameOf(defender)}${arrives}`, describeBall(ball));
      continue;
    }

    if (pick.action === 'screen') {
      const spent = seconds(TOUCH_SCREEN_SECONDS, rolls.time);
      if (spent >= left) return tellFirst(news, state, () => runOut(state, input, ball, clock));
      clock = advanceClock(clock, spent);
      ball.held = tenths(ball.held + spent);
      ball.dribbles = Math.max(ball.dribbles + 1, dribblesFor(ball, ball.held));
      const defender = court.defenderOf(ball.handler);
      const screener = pickScreener(offPlayers.filter((p) => p.id !== ball.handler.id), rolls.who);
      const loss = dribbleLoss(court, ball, 'hold');
      if (rolls.result < loss.total) return tellFirst(news, state, () => loseBall(state, court, ball, clock, loss, rolls.result, rolls.recover, 'hold'));
      const whistle = loss.total + foulChance(court, 'hold', defender);
      if (rolls.result < whistle) return tellFirst(news, state, () => foulOnBall(state, input, ball, clock, defender, 'reaching in on'));
      if (rolls.result < whistle + illegalScreenChance(court, screener)) return tellFirst(news, state, () => illegalScreen(state, court, ball, clock, screener, defender));

      const odds = coverageOdds(court, ball.handler, screener);
      const big = court.defenderOf(screener);
      const answer = pickCoverage(odds, rolls.coverage);
      const then = rolls.roll < popChance(screener) ? 'pop' as const : 'roll' as const;
      const behind = answer === 'drop' && rolls.gap < screenHalfChance;
      ball.screen = { screener, coverage: answer, then, live: true };
      ball.advantage = behind ? betterAdvantage(ball.advantage, 'half') : lowerAdvantage(ball.advantage);
      ball.advantagePassed = false;
      if (then === 'roll') court.goesInside(screener, clock.gameClock);
      let how: string;
      if (answer === 'switch') {
        court.switchMen(ball.handler, screener);
        how = `${nameOf(defender)} and ${nameOf(big)} switch`;
      } else if (answer === 'trap') {
        ball.help = { defender: big, left: screener, kind: 'double' };
        court.leavesMan(big, clock.gameClock);
        how = `${nameOf(defender)} and ${nameOf(big)} trap the ball`;
      } else how = behind ? `${nameOf(defender)} trails and ${nameOf(big)} drops back` : `${nameOf(defender)} fights through it`;
      step('screen', ball.handler, `${nameOf(screener)} screens for ${nameOf(ball.handler)} and ${then === 'pop' ? 'pops out' : 'rolls to the rim'}. ${how}`, {
        ...describeBall(ball), screenerPlayerId: screener.id, screenCoverage: answer,
      });
      continue;
    }

    if (pick.action === 'post') {
      const spent = seconds(TOUCH_POST_SECONDS, rolls.time);
      if (spent >= left) return tellFirst(news, state, () => runOut(state, input, ball, clock));
      const defender = court.defenderOf(ball.handler);
      const loss = dribbleLoss(court, ball, 'post');
      clock = advanceClock(clock, spent);
      ball.held = tenths(ball.held + spent);
      ball.dribbles = Math.max(ball.dribbles + 1, dribblesFor(ball, ball.held));
      ball.posting = true;
      if (rolls.result < loss.total) return tellFirst(news, state, () => loseBall(state, court, ball, clock, loss, rolls.result, rolls.who, 'post'));
      const notRun = loss.total + foulChance(court, 'post', defender);
      if (rolls.result < notRun) return tellFirst(news, state, () => foulOnBall(state, input, ball, clock, defender, 'leaning on in the post'));
      const odds = postOdds(court, ball.handler, notRun);
      const beaten = rolls.result < notRun + odds.beaten;
      const half = !beaten && rolls.result < notRun + odds.beaten + odds.half;
      Object.assign(ball, { location: 'paint', advantagePassed: false, drove: false, scramble: undefined });
      ball.holds++;
      court.goesInside(ball.handler, clock.gameClock);
      let arrives = '';
      if (beaten || half) {
        ball.advantage = beaten || ball.advantage === 'beaten' ? 'beaten' : 'half';
        const helper = rolls.help < helpChance(court, ball.advantage, false) ? pickHelper(court.helpers(ball.handler), rolls.who) : undefined;
        if (helper) {
          ball.help = { ...helper, kind: 'help' };
          court.leavesMan(helper.defender, clock.gameClock);
          court.goesInside(helper.defender, clock.gameClock);
          arrives = `. ${nameOf(helper.defender)} comes to help, leaving ${nameOf(helper.left)}`;
        }
      } else ball.advantage = lowerAdvantage(ball.advantage);
      step('post', ball.handler, `${nameOf(ball.handler)} ${beaten ? 'spins past' : half ? 'backs down' : 'is held off in the post by'} ${nameOf(defender)}${arrives}`, describeBall(ball));
      continue;
    }

    // Pass.
    const { receiver, to: location, kind } = pick;
    const toPaint = location === 'paint';
    const { run } = ball;
    const release = seconds(run && ball.location === 'backcourt' && location !== 'backcourt'
      ? TOUCH_AHEAD_SECONDS[run.far ? 'far' : 'near'] : TOUCH_RELEASE_SECONDS, rolls.time);
    const spent = tenths(release + TOUCH_FLIGHT_SECONDS);
    if (spent >= left) return tellFirst(news, state, () => runOut(state, input, ball, clock));
    const guard = court.defenderOf(receiver);
    const loss = passLoss(court, ball, receiver, toPaint, kind);
    const picker = kind === 'off_screen' ? offBallScreener(offPlayers.filter((p) => p.id !== ball.handler.id), receiver) : undefined;
    ball.held = tenths(ball.held + release);
    if (rolls.result >= loss.total && rolls.result < loss.total + offBallFoulChance(court, ball, receiver)) {
      // Away from the ball, before the pass is thrown.
      return tellFirst(news, state, () => nonShootingFoul(state, {
        fouler: guard, fouled: receiver, clock: advanceClock(clock, release), playType: input.playType, isHome: input.isHome, offense: offPlayers, defense: defPlayers, how: 'holding',
        resumes: ball.location === 'backcourt' ? 'backcourt' : 'perimeter',
        touch: { ...describeBall(ball), offBall: true, ...labelPlay(playType, ball, 'away') },
      }));
    }
    const whistle = loss.total + offBallFoulChance(court, ball, receiver);
    if (picker && rolls.result >= whistle && rolls.result < whistle + illegalScreenChance(court, picker)) {
      return tellFirst(news, state, () => illegalScreen(state, court, ball, advanceClock(clock, release), picker, guard));
    }
    clock = advanceClock(clock, spent);
    if (rolls.result < loss.total) return tellFirst(news, state, () => loseBall(state, court, ball, clock, loss, rolls.result, rolls.who, 'pass', receiver, toPaint));
    let handed = betterAdvantage(advantageAfterPass(ball, receiver), run ? runAdvantage(run, clock.gameClock) : 'none');
    if (ball.advantage === 'none' && ball.source === 'pass' && ball.held <= TOUCH_SWING_SECONDS
      && ball.help === undefined && kind === undefined && rolls.help < TOUCH_SWING_CREATE_PROB) handed = 'half';
    // Someone who moved to get it has whatever the move won them. A switched handoff wins nothing.
    let moved = '';
    if (kind === 'handoff' && rolls.coverage < coverageOdds(court, receiver, ball.handler).switch) {
      moved = `. ${nameOf(guard)} and ${nameOf(court.defenderOf(ball.handler))} switch`;
      court.switchMen(ball.handler, receiver);
      handed = 'none';
    } else if (kind === 'handoff') handed = rolls.gap < screenHalfChance ? 'half' : 'none';
    else if (kind) {
      const odds = arrivalOdds(court, ball, receiver, kind);
      if (odds) handed = arrival(odds, rolls.gap);
    }
    const { help } = ball;
    // The two defenders recover to their own men, or trade.
    const swap = help !== undefined && rolls.recover < swapChance(court);
    if (swap) {
      court.switchMen(ball.handler, help.left);
      court.backOnMan(help.defender);
    }
    const throws = kind === 'handoff' ? 'gives a handoff to' : ball.location !== 'backcourt' ? 'passes to' : location === 'backcourt' ? 'hands it off to' : 'throws ahead to';
    step('pass', ball.handler, `${nameOf(ball.handler)} ${throws} ${isLeftOpen(ball, receiver) ? 'the open ' : ''}${nameOf(receiver)}${kind ? CAUGHT[kind] : toPaint ? ' in the paint' : ''}${picker ? ` by ${nameOf(picker)}` : ''}${moved}`
      + (swap ? `. ${nameOf(help.defender)} and ${nameOf(court.defenderOf(help.left))} trade men` : ''), {
      receiverPlayerId: receiver.id, ...describeBall(ball), ballLocation: location, advantage: handed,
      ...(kind ? { passKind: kind } : {}), ...(picker ? { screenerPlayerId: picker.id } : {}), ...(moved ? { screenCoverage: 'switch' as const } : {}),
    });
    passes++;
    ball = {
      handler: receiver, source: 'pass', passer: ball.handler, via: kind, posting: kind === 'post', location, held: 0, dribbles: 0,
      advantage: handed, advantagePassed: handed !== 'none', drove: false, spentDrives: 0, holds: 0, run,
      openId: help && help.left.id !== receiver.id ? help.left.id : undefined,
    };
    if (toPaint) court.goesInside(receiver, clock.gameClock);
    // A catch in the paint with a step on the defense draws help too.
    const rotates = toPaint && kind !== 'post' && rolls.help < helpChance(court, handed, run !== undefined) ? pickHelper(court.helpers(receiver), rolls.who) : undefined;
    if (rotates) {
      ball.help = { ...rotates, kind: 'help' };
      court.leavesMan(rotates.defender, clock.gameClock);
      court.goesInside(rotates.defender, clock.gameClock);
      news = `${nameOf(rotates.defender)} rotates over, leaving ${nameOf(rotates.left)}. `;
    }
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
  if (violation) Object.assign(event, labelPlay(input.playType, ball, 'away'));
  const ns = updateState(state, end, event);
  // A dead ball or a new period: nothing for the next team to run on.
  ns.previousPossessionTurnover = false;
  ns.previousPossessionLongRebound = false;
  ns.previousPossessionFreeThrowRebound = false;
  return { state: ns, switchPossession: true, isDeadBall: true };
}

/** What every event of a touch says about the ball and the second defender on it. */
function describeBall(b: Ball): Partial<PlayByPlayEvent> {
  return {
    ballLocation: b.location, secondsHeld: b.held, dribbles: b.dribbles, advantage: b.advantage, ...describeHelp(b.help),
  };
}

function describeHelp(help: Help | undefined): Partial<PlayByPlayEvent> {
  if (!help) return {};
  return {
    helpPlayerId: help.defender.id, openPlayerId: help.left.id, ...(help.kind === 'double' ? { doubleTeam: true as const } : {}),
  };
}

/** Run something that ends the call, and open its event with news the reader has not heard. */
function tellFirst(news: string, state: GameState, end: () => PossessionResult): PossessionResult {
  const next = state.playByPlay.length;
  const result = end();
  state.playByPlay[next].description = news + state.playByPlay[next].description;
  return result;
}

/**
 * Who guards whom for this call: the possession's own coverage if the same ten
 * players are still on the floor, otherwise the plan.
 */
function coverageFor(state: GameState, input: TouchInput, plan: Map<string, string>): NonNullable<GameState['coverage']> {
  const { possessionNumber } = state;
  const now = state.coverage?.possessionNumber === possessionNumber ? state.coverage : undefined;
  const onFloor = new Set(input.defPlayers.map((d) => d.id));
  const same = now !== undefined && now.men.size === input.offPlayers.length
    && input.offPlayers.every((p) => onFloor.has(now.men.get(p.id)!)) && new Set(now.men.values()).size === new Set(plan.values()).size;
  return {
    possessionNumber, men: new Map(same ? now.men : plan), doubleDecided: now?.doubleDecided ?? false,
    beganAsBreak: input.isBreak || (now?.beganAsBreak ?? false),
    inside: now?.inside ?? new Map(), helped: now?.helped ?? new Map(),
  };
}

function foulOnBall(state: GameState, input: TouchInput, ball: Ball, clock: ClockState, fouler: Player, how: string): PossessionResult {
  // Without free throws the play goes on, so there is nothing to label.
  const label = input.inPenalty ? labelPlay(input.playType, ball, 'foul') : { type: input.playType };
  return nonShootingFoul(state, {
    fouler, fouled: ball.handler, clock, playType: label.type, isHome: input.isHome, how, touch: { ...describeBall(ball), ...label },
    offense: input.offPlayers, defense: input.defPlayers, resumes: ball.location === 'backcourt' ? 'backcourt' : 'perimeter',
  });
}

/** What a receiver was doing, for the printed line. */
const CAUGHT: Record<PassKind, string> = {
  roll: ' rolling to the rim', pop: ' popping out', cut: ' cutting to the rim', post: ' in the post', handoff: '', off_screen: ' coming off a screen',
};

/** A moving screen or a shove. The screener loses the ball for the team and picks up a personal foul; the team does not. */
function illegalScreen(state: GameState, court: Court, ball: Ball, clock: ClockState, screener: Player, against: Player): PossessionResult {
  const event = createEvent(state, clock, court.input.playType, screener, 'turnover', `Illegal screen by ${nameOf(screener)} on ${nameOf(against)} (turnover)`);
  Object.assign(event, describeBall(ball), { turnoverType: 'offensive_foul', foulPlayerId: screener.id, offBall: true },
    labelPlay(court.input.playType, ball, 'away'));
  const ns = updateState(state, clock, event);
  addTurnoverStats(ns, screener.id);
  ns.previousPossessionTurnover = false;
  ns.previousPossessionLongRebound = false;
  ns.previousPossessionFreeThrowRebound = false;
  return { state: ns, switchPossession: true, isDeadBall: true };
}

/** The ball is lost: to one of the defenders who could have taken it, or out of play. `roll` is below `loss.total`. */
function loseBall(
  state: GameState, court: Court, ball: Ball, clock: ClockState, loss: LossOdds, roll: number, who: number,
  how: 'pass' | 'drive' | 'hold' | 'post', receiver?: Player, toPaint = false,
): PossessionResult {
  const onBall = court.defenderOf(ball.handler);
  const thief = roll < loss.stolen ? loss.thieves[pickByRoll(loss.thieves.map((t) => t.chance), who)].defender : undefined;
  let type: TurnoverType = 'steal';
  if (!thief) {
    const left = roll - loss.stolen;
    type = left < loss.out ? (how === 'pass' ? 'bad_pass' : 'out_of_bounds') : left < loss.out + loss.travel ? 'travel' : 'offensive_foul';
  }
  // A charge is taken by the player on the ball or by one stepping in.
  const helper = type === 'offensive_foul' && who < TOUCH_CHARGE_BY_HELPER
    ? pickHelper(court.helpers(ball.handler), who / TOUCH_CHARGE_BY_HELPER)?.defender : undefined;

  const handler = nameOf(ball.handler);
  let text: string;
  if (thief && how === 'pass') {
    const cutsIn = receiver !== undefined && thief.id !== court.defenderOf(receiver).id;
    text = `${nameOf(thief)} ${cutsIn ? 'jumps the lane and ' : ''}steals the pass from ${handler}`;
  } else if (thief) text = `${nameOf(thief)} ${thief.id !== onBall.id ? 'comes over and ' : ''}steals it from ${handler}`;
  else if (type === 'bad_pass') text = `Bad pass by ${handler} (turnover)`;
  else if (type === 'offensive_foul') text = `Offensive foul on ${handler}, running into ${nameOf(helper ?? onBall)} (turnover)`;
  else text = `${handler} turnover (${type.replaceAll('_', ' ')})`;
  if (how === 'post') text += ' in the post';

  const event = createEvent(state, clock, court.input.playType, ball.handler, 'turnover', text);
  Object.assign(event, describeBall(ball), { turnoverType: type }, labelPlay(court.input.playType, ball, 'turnover'));
  if (how === 'drive') event.duringDrive = true;
  const second = helper ?? (thief && how !== 'pass' && thief.id !== onBall.id ? thief : undefined);
  if (second) event.helpPlayerId = second.id;
  if (type === 'offensive_foul') event.foulPlayerId = ball.handler.id;
  if (thief) {
    event.stealPlayerId = thief.id;
    event.stealCause = how === 'pass' ? 'bad_pass' : 'lost_ball';
  }
  const ns = updateState(state, clock, event);
  addTurnoverStats(ns, ball.handler.id, thief?.id);
  // Only a steal leaves the ball live to run with; anything else is a whistle.
  ns.previousPossessionTurnover = thief !== undefined;
  ns.previousPossessionLongRebound = false;
  ns.previousPossessionFreeThrowRebound = false;
  if (thief) winBall(ns, thief.id, toPaint ? 'paint' : ball.location);
  return { state: ns, switchPossession: true, isDeadBall: thief === undefined };
}

function shoot(state: GameState, court: Court, ball: Ball, look: ShotLook, startedAt: number, release: ClockState, passes: number): PossessionResult {
  const { input } = court;
  const { handler } = ball;
  const { zones, weights } = court.zones(handler, look);
  const zone = state.rng.weightedChoice(zones, weights);
  const shot: Shot = {
    look, advantage: ball.advantage, passed: ball.advantagePassed, shotClock: release.shotClock, help: ball.help,
  };
  const defender = court.contester(handler, shot);
  const result = resolveShot(
    handler, court.fatigue(handler), defender, court.fatigue(defender), zone, state.rng, court.form(handler),
    court.shotContext(handler, shot));
  // Anyone still in the paint has a better chance at a miss.
  if (ball.location === 'paint') court.goesInside(handler, release.gameClock);
  if (ball.help) {
    court.leavesMan(ball.help.defender, release.gameClock);
    if (ball.help.kind === 'help') court.goesInside(ball.help.defender, release.gameClock);
  }
  // The only assist source: the last pass, if the shot came straight off it.
  const assister = ball.held <= ASSIST_WINDOW_SECONDS ? ball.passer : undefined;

  const { type: label, playRole } = look === LOOKS.putback ? { type: 'putback' as const, playRole: undefined } : labelPlay(input.playType, ball, 'shot', startedAt);

  state.diagShot?.({
    initialPlayType: input.playType,
    terminalPlayType: look.action,
    passCount: passes,
    initialDoubled: ball.help?.kind === 'double',
    advantageCashed: ball.advantage !== 'none',
    zone,
    made: result.made,
    assisted: result.made && assister !== undefined,
    emittedPlayType: label,
    shooterId: handler.id,
    zoneThreePointBias: court.threeBias,
    zoneRimDeterrence: input.rimDeterrence,
    zoneSpacing: court.spacing(handler),
  });

  return finishShot(state, {
    finisher: handler, finisherFatigue: court.fatigue(handler), finisherDefender: defender, shotZone: zone,
    shotResult: result, shotClockState: release, eventPlayType: label, assister,
    boards: court.boards, spots: court.spots(release.gameClock),
    touch: { ...describeBall(ball), shotStyle: look.style, contest: result.contestLevel, ...(playRole ? { playRole } : {}) },
  }, input.offPlayers, input.defPlayers, input.isHome);
}
