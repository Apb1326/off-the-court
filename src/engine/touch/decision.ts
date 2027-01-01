import { Player } from '@/models/player';
import { Advantage, BallLocation, PassKind, PlayType } from '@/models/game';
import {
  DOUBLE_TEAM_PASS_PROB, OFFENSE_KEEPS_BALL_SHOT_CLOCK, TOUCH_ADVANTAGE_VALUE, TOUCH_AHEAD_SECONDS, TOUCH_BACK_OUT_MULT, TOUCH_BASE_WEIGHT,
  TOUCH_BREAK_PAINT_MULT, TOUCH_BREAK_TARGET_MULT, TOUCH_BREAK_WEIGHT, TOUCH_CATCH_MULT, TOUCH_CHOICE_IQ_COEF, TOUCH_CHOICE_SHARPNESS, TOUCH_CUT_TENDENCY_MEAN,
  TOUCH_CUT_WHEN, TOUCH_DRIVE_SECONDS, TOUCH_DRIVE_TENDENCY_COEF, TOUCH_DRIVE_TENDENCY_MEAN, TOUCH_EARLY_SHOT_MULT, TOUCH_FINISH_MULT,
  TOUCH_FLIGHT_SECONDS, TOUCH_HANDOFF_GIVER_MEAN, TOUCH_HANDOFF_TENDENCY_MEAN, TOUCH_HOLD_SECONDS, TOUCH_HOLD_SKILL_COEF,
  TOUCH_HOLD_SKILL_MIN, TOUCH_INITIATE_HOLD_MULT, TOUCH_MOVE_WEIGHT, TOUCH_MOVING_SHOOT_MULT, TOUCH_OFF_SCREEN_TENDENCY_MEAN,
  TOUCH_OPEN_MAN_MULT, TOUCH_POST_SECONDS, TOUCH_POST_SHOOT_MULT, TOUCH_POST_TENDENCY_MEAN, TOUCH_POST_WEIGHT, TOUCH_PUSH_SECONDS,
  TOUCH_PUTBACK_SECONDS, TOUCH_PUTBACK_WEIGHT, TOUCH_RELEASE_SECONDS, TOUCH_REPEAT_DRIVE_MULT, TOUCH_REPEAT_HOLD_MULT,
  TOUCH_REPEAT_POST_MULT, TOUCH_REPEAT_SCREEN_MULT, TOUCH_RETURN_PASS_MULT, TOUCH_RUN_TENDENCY_MEAN, TOUCH_SCRAMBLE_PASS_MULT,
  TOUCH_SCREEN_DRIVE_MULT, TOUCH_SCREEN_SECONDS, TOUCH_SCREEN_SHOOT_MULT, TOUCH_SCREEN_TENDENCY_BASE, TOUCH_SCREEN_TENDENCY_MEAN,
  TOUCH_SCREEN_WEIGHT, TOUCH_SET_ACTION_MULT, TOUCH_SET_GIVEN_UP_SECONDS, TOUCH_SET_TARGET_MULT, TOUCH_SHOOT_SECONDS,
} from '../constants';
import { freeThrowProbability } from '../shot';
import { openManWeight } from '../spacing';
import { dribbleLoss, driveOdds, foulChance, isLeftOpen, offBallFoulChance, passLoss, postOdds } from './actions';
import { Ball, Court, LOOKS, Run, Shot, advantageAfterPass, betterAdvantage, continueValue, lowerAdvantage, runAdvantage, shotLook } from './court';
import { helpChance } from './help';
import { pickByRoll } from './matchups';
import { arrivalOdds, coverageOdds, illegalScreenChance, screenHalfChance, screenerWeight } from './screens';

interface Valued {
  value: number;
  weight: number;
}
export type Option = Valued & (
  | { action: 'shoot' }
  | { action: 'putback' }
  | { action: 'drive' }
  | { action: 'hold' }
  | { action: 'screen' }
  | { action: 'post' }
  | { action: 'pass'; receiver: Player; to: BallLocation; kind?: PassKind } // where it is caught, and how
);

/** Sets that start with the primary player getting the ball on the move. The rest start once they have it. */
const CATCH_SETS: Partial<Record<PlayType, PassKind>> = { post_up: 'post', cut: 'cut', off_screen: 'off_screen', handoff: 'handoff' };
/** True once the set has been run: the player it is for has decided something, or has caught the pass it was drawn up for. */
export function setIsRun(playType: PlayType, isPrimary: boolean, ball: Ball, shotClock: number): boolean {
  if (shotClock < TOUCH_SET_GIVEN_UP_SECONDS) return true;
  const wanted = CATCH_SETS[playType];
  return isPrimary && (wanted === undefined || ball.via === wanted || ball.posting === true);
}

const middle = ([low, high]: readonly [number, number]) => (low + high) / 2;
const passTime = middle(TOUCH_RELEASE_SECONDS) + TOUCH_FLIGHT_SECONDS;

/** Points expected from here if the ball stays alive: time left, plus any advantage. */
export function playOnValue(secondsLeft: number, advantage: Advantage): number {
  // An advantage cannot outlast the clock, so it is worth nothing at zero.
  const base = continueValue(secondsLeft);
  return base + TOUCH_ADVANTAGE_VALUE[advantage] * Math.min(1, base);
}

/**
 * Every option the handler has, valued in the same unit (points this possession
 * is expected to score) and weighted by value, usage and tendency.
 * `setPending` is true until the player the set is for has had the ball.
 */
export function weighOptions(court: Court, ball: Ball, shotClock: number, secondsLeft: number, setPending: boolean): Option[] {
  const { playType, primaryPlayer, offPlayers } = court.input;
  const { handler, run, screen } = ball;
  const isPrimary = handler.id === primaryPlayer.id;
  const options: Option[] = [];
  const justCaught = ball.source === 'pass' && ball.held === 0 && ball.location === 'perimeter' && !run;
  const base = run ? TOUCH_BREAK_WEIGHT : TOUCH_BASE_WEIGHT;
  const wanted = setPending && !run ? CATCH_SETS[playType] : undefined;
  /** The set decides which action starts the possession. */
  const called = (action: Option['action'], set: PlayType) => (isPrimary && setPending && !run && playType === set ? TOUCH_SET_ACTION_MULT : 1);
  // A later shot is only worth what the clock leaves time for.
  const inTime = (left: number) => Math.max(0, Math.min(1, left / TOUCH_SHOOT_SECONDS[1]));
  // A foul away from the shot: two free throws in the penalty, otherwise the ball and more clock.
  const fouled = (p: Player) => (court.input.inPenalty
    ? 2 * freeThrowProbability(p, court.fatigue(p)) : playOnValue(Math.max(OFFENSE_KEEPS_BALL_SHOT_CLOCK, secondsLeft), 'none'));

  // Having it in the paint: help may come, from the likeliest helper, and then a pass finds the player left open.
  const insideValue = (p: Player, shot: Shot, left: number) => {
    const alone = Math.max(inTime(left) * court.shotValue(p, shot), playOnValue(left, shot.advantage));
    const h = helpChance(court, shot.advantage, run !== undefined);
    const helper = h > 0 ? court.likelyHelper(p, p.id === handler.id ? screen : undefined) : undefined;
    if (!helper) return alone;
    const met = Math.max(
      inTime(left) * court.shotValue(p, { ...shot, help: { defender: helper.defender, kind: 'help' } }),
      playOnValue(left - middle(TOUCH_RELEASE_SECONDS) - TOUCH_FLIGHT_SECONDS, 'beaten'));
    return (1 - h) * alone + h * met;
  };

  if (run && ball.location === 'backcourt') return sharpen(court, ball, secondsLeft, weighRun(court, ball, run, shotClock, secondsLeft, insideValue, fouled));

  const shootAt = shotClock - middle(TOUCH_SHOOT_SECONDS);
  // Backing a defender down, with the odds that decide it. The same for the player who has it and one it might be thrown to.
  const backDownValue = (p: Player, from: Advantage, left: number, clock: number) => {
    const spent = middle(TOUCH_POST_SECONDS);
    const lost = dribbleLoss(court, { ...ball, handler: p, advantage: from, help: undefined }, 'post').total;
    const foul = foulChance(court, 'post', court.defenderOf(p));
    const odds = postOdds(court, p, lost + foul);
    const after = (advantage: Advantage) => insideValue(p, { look: LOOKS.postUp, advantage, passed: false, shotClock: clock - spent }, left - spent);
    return odds.beaten * after('beaten') + odds.half * after(from === 'beaten' ? 'beaten' : 'half')
      + odds.stopped * playOnValue(left - spent, lowerAdvantage(from)) + foul * fouled(p);
  };

  // Shoot now.
  if (ball.scramble) {
    // Fresh off the glass: straight back up, before anyone settles.
    options.push({
      action: 'putback',
      value: court.shotValue(handler, {
        look: LOOKS.putback, advantage: 'none', passed: false, shotClock: shotClock - middle(TOUCH_PUTBACK_SECONDS),
      }),
      weight: TOUCH_PUTBACK_WEIGHT,
    });
  } else options.push({
    action: 'shoot',
    value: court.shotValue(handler, {
      look: shotLook(ball), advantage: ball.advantage, passed: ball.advantagePassed, shotClock: shootAt, help: ball.help,
    }),
    weight: base.shoot * court.usageShare(handler)
      * (ball.drove ? TOUCH_FINISH_MULT : ball.location === 'paint' && ball.via !== undefined && !ball.posting ? TOUCH_CATCH_MULT.finish : 1)
      * (ball.posting ? TOUCH_POST_SHOOT_MULT : 1)
      * (screen?.live && ball.location === 'perimeter' ? TOUCH_SCREEN_SHOOT_MULT : 1)
      * (ball.via === 'off_screen' || ball.via === 'handoff' ? TOUCH_MOVING_SHOOT_MULT : justCaught ? TOUCH_CATCH_MULT.shoot : 1)
      * (!run && setPending && !isPrimary && ball.advantage === 'none' ? TOUCH_EARLY_SHOT_MULT : 1)
      * called('shoot', 'spot_up'),
  });

  // Attack. A drive that gets somewhere can be finished or played on from.
  if (ball.location === 'perimeter') {
    const spent = middle(TOUCH_DRIVE_SECONDS);
    const lost = dribbleLoss(court, ball, 'drive').total;
    const foul = foulChance(court, 'drive', court.defenderOf(handler));
    const odds = driveOdds(court, ball, lost + foul);
    const inPaint = shotLook({ ...ball, location: 'paint', drove: true });
    const after = (advantage: Advantage) => insideValue(
      handler, { look: inPaint, advantage, passed: false, shotClock: shootAt - spent }, secondsLeft - spent);
    const tendency = (handler.tendencies.isolationFreq + handler.tendencies.pickAndRollBallHandlerFreq) / TOUCH_DRIVE_TENDENCY_MEAN;
    options.push({
      action: 'drive',
      value: odds.beaten * after('beaten') + odds.half * after('half')
        + odds.stopped * playOnValue(secondsLeft - spent, lowerAdvantage(ball.advantage)) + foul * fouled(handler),
      weight: base.drive
        * (1 + TOUCH_DRIVE_TENDENCY_COEF * (tendency - 1))
        * TOUCH_REPEAT_DRIVE_MULT ** ball.spentDrives
        * (screen?.live ? TOUCH_SCREEN_DRIVE_MULT : justCaught ? TOUCH_CATCH_MULT.drive : 1)
        * called('drive', 'isolation'),
    });
  }

  const teammates = offPlayers.filter((p) => p.id !== handler.id);

  // Call for a screen. What it opens depends on how the defense plays it.
  if (ball.location === 'perimeter' && !run && !ball.help && !screen?.live && teammates.length > 0) {
    const spent = middle(TOUCH_SCREEN_SECONDS);
    const lost = dribbleLoss(court, ball, 'hold').total;
    const foul = foulChance(court, 'hold', court.defenderOf(handler));
    const left = secondsLeft - spent;
    const pullUp = (advantage: Advantage) => Math.max(playOnValue(left, advantage),
      inTime(left) * court.shotValue(handler, { look: LOOKS.dribbleOffScreen, advantage, passed: false, shotClock: shootAt - spent }));
    const [level, ahead] = [pullUp('none'), pullUp('half')];
    const weights = teammates.map(screenerWeight);
    const all = weights.reduce((x, y) => x + y, 0);
    let value = foul * fouled(handler);
    teammates.forEach((screener, i) => {
      const odds = coverageOdds(court, handler, screener);
      value += (weights[i] / all) * (1 - lost - foul - illegalScreenChance(court, screener))
        * (odds.drop * (screenHalfChance * ahead + (1 - screenHalfChance) * level) + odds.switch * level + odds.trap * playOnValue(left - passTime, 'half'));
    });
    options.push({
      action: 'screen', value,
      weight: TOUCH_SCREEN_WEIGHT * (TOUCH_SCREEN_TENDENCY_BASE + (1 - TOUCH_SCREEN_TENDENCY_BASE) * handler.tendencies.pickAndRollBallHandlerFreq / TOUCH_SCREEN_TENDENCY_MEAN)
        * (screen ? TOUCH_REPEAT_SCREEN_MULT : 1)
        * called('screen', 'pick_and_roll'),
    });
  }

  // Back a defender down: a player already in the post, or one who takes theirs there.
  if (!run && !ball.help && (ball.posting || (ball.location === 'perimeter' && !screen))) {
    options.push({
      action: 'post', value: backDownValue(handler, ball.advantage, secondsLeft, shootAt),
      weight: ball.posting ? TOUCH_POST_WEIGHT.backDown * TOUCH_REPEAT_POST_MULT ** ball.holds
        : TOUCH_POST_WEIGHT.take * (handler.tendencies.postUpFreq / TOUCH_POST_TENDENCY_MEAN) * TOUCH_REPEAT_POST_MULT ** ball.holds * called('post', 'post_up'),
    });
  }

  // Keep it.
  if (!ball.posting || ball.help) {
    const handling = Math.max(TOUCH_HOLD_SKILL_MIN, 1 + TOUCH_HOLD_SKILL_COEF * ((court.rating(handler, 'ballHandling') - 40) / 40));
    const holdFoul = foulChance(court, 'hold', court.defenderOf(handler));
    options.push({
      action: 'hold',
      value: (1 - dribbleLoss(court, ball, 'hold').total - holdFoul) * playOnValue(secondsLeft - middle(TOUCH_HOLD_SECONDS), lowerAdvantage(ball.advantage))
        + holdFoul * fouled(handler),
      // On the run, holding it means stopping for the others.
      weight: base.hold * handling * TOUCH_REPEAT_HOLD_MULT ** ball.holds
        * (ball.drove || screen?.live ? TOUCH_BACK_OUT_MULT : 1)
        * (!run && ball.source === 'bring_up' && ball.spentDrives === 0 && !screen ? TOUCH_INITIATE_HOLD_MULT : 1),
    });
  }

  // Give it to each teammate.
  for (const receiver of teammates) {
    // On the run the whole defense is behind, not only the man on the ball.
    const handed = betterAdvantage(advantageAfterPass(ball, receiver), run ? runAdvantage(run, run.now - passTime) : 'none');
    const foul = offBallFoulChance(court, ball, receiver);
    const forReceiver = receiver.id === primaryPlayer.id;
    const share = court.usageShare(receiver) / teammates.length;
    const open = isLeftOpen(ball, receiver) || ball.scramble?.has(receiver.id);
    const back = receiver.id === ball.passer?.id ? TOUCH_RETURN_PASS_MULT : 1;
    const { tendencies } = receiver;
    const left = secondsLeft - passTime;
    const caughtValue = (toPaint: boolean, advantage: Advantage, kind?: PassKind) => {
      const look = shotLook({ location: toPaint ? 'paint' : 'perimeter', drove: false, dribbles: 0, run, via: kind });
      const shot: Shot = { look, advantage, passed: advantage !== 'none', shotClock: shootAt - passTime };
      return toPaint ? insideValue(receiver, shot, left) : Math.max(inTime(left) * court.shotValue(receiver, shot), playOnValue(left, advantage));
    };
    const add = (toPaint: boolean, weight: number, kind?: PassKind) => {
      const odds = kind && arrivalOdds(court, ball, receiver, kind);
      const caught = kind === 'post' ? backDownValue(receiver, 'none', left, shootAt - passTime)
        : odds ? odds.reduce((v, o) => v + (o.chance > 0 ? o.chance * caughtValue(toPaint, o.advantage, kind) : 0), 0)
          : caughtValue(toPaint, handed, kind);
      const illegal = kind === 'off_screen' ? illegalScreenChance(court, offBallScreener(teammates, receiver)) : 0;
      options.push({
        action: 'pass', receiver, to: toPaint ? 'paint' : 'perimeter', kind, weight,
        value: (1 - passLoss(court, ball, receiver, toPaint, kind).total - foul - illegal) * caught + foul * fouled(receiver),
      });
    };

    const rolling = screen?.live && screen.screener.id === receiver.id;
    if (rolling) {
      add(screen.then === 'roll', TOUCH_MOVE_WEIGHT.roll * (open ? TOUCH_OPEN_MAN_MULT : 1), screen.then);
      continue;
    }
    add(false, base.pass * share * back
      * (forReceiver && setPending && !wanted ? run ? TOUCH_BREAK_TARGET_MULT : TOUCH_SET_TARGET_MULT : 1)
      * (open ? TOUCH_OPEN_MAN_MULT : 1)
      * (ball.scramble ? TOUCH_SCRAMBLE_PASS_MULT : 1));
    if (run) {
      if (ball.advantage !== 'none') add(true, base.pass * share * back * TOUCH_BREAK_PAINT_MULT * (tendencies.transitionFreq / TOUCH_RUN_TENDENCY_MEAN)); // running to the rim
      continue;
    }
    if (ball.scramble) continue;
    const forSet = (kind: PassKind) => (forReceiver && wanted === kind ? TOUCH_SET_ACTION_MULT : 1);
    add(true, TOUCH_MOVE_WEIGHT.cut * share * (tendencies.cutFreq / TOUCH_CUT_TENDENCY_MEAN) * TOUCH_CUT_WHEN[ball.advantage] * (open ? TOUCH_OPEN_MAN_MULT : 1) * forSet('cut'), 'cut');
    if (ball.location !== 'perimeter' || ball.help) continue;
    if (teammates.length > 1) add(false, TOUCH_MOVE_WEIGHT.offScreen * share * (tendencies.offScreenFreq / TOUCH_OFF_SCREEN_TENDENCY_MEAN) * forSet('off_screen'), 'off_screen');
    // Big men and other screeners are the ones who hand it off.
    add(false, TOUCH_MOVE_WEIGHT.handoff * share * (tendencies.handoffFreq / TOUCH_HANDOFF_TENDENCY_MEAN)
      * (0.3 + handler.tendencies.pickAndRollScreenerFreq / TOUCH_HANDOFF_GIVER_MEAN) * forSet('handoff'), 'handoff');
    add(true, TOUCH_MOVE_WEIGHT.post * share * (tendencies.postUpFreq / TOUCH_POST_TENDENCY_MEAN) * forSet('post'), 'post');
  }

  return sharpen(court, ball, secondsLeft, options);
}

/** Who screens away from the ball for this player: the likeliest of the others. */
export function offBallScreener(others: Player[], receiver: Player): Player {
  return others.filter((p) => p.id !== receiver.id).reduce((best, p) => (screenerWeight(p) > screenerWeight(best) ? p : best));
}

/**
 * Coming out of the backcourt on a break: push it, hand it to someone who
 * handles the ball better, or throw it ahead to a runner.
 */
function weighRun(
  court: Court, ball: Ball, run: Run, shotClock: number, secondsLeft: number,
  insideValue: (p: Player, shot: Shot, left: number) => number, fouled: (p: Player) => number,
): Option[] {
  const { handler } = ball;
  const { primaryPlayer, offPlayers } = court.input;
  const fit = court.bringUpFit(handler);
  const pushSpent = middle(TOUCH_PUSH_SECONDS[run.far ? 'far' : 'near']);
  const holdFoul = foulChance(court, 'hold', court.defenderOf(handler));
  const options: Option[] = [{
    action: 'hold',
    value: (1 - dribbleLoss(court, ball, 'hold').total - holdFoul) * playOnValue(secondsLeft - pushSpent, runAdvantage(run, run.now - pushSpent))
      + holdFoul * fouled(handler),
    // Nobody else is handling it once it has been handed over.
    weight: TOUCH_BREAK_WEIGHT.push * (ball.source === 'pass' ? 1 : fit),
  }];
  const handOff = middle(TOUCH_RELEASE_SECONDS) + TOUCH_FLIGHT_SECONDS;
  const spent = middle(TOUCH_AHEAD_SECONDS[run.far ? 'far' : 'near']) + TOUCH_FLIGHT_SECONDS;
  const left = secondsLeft - spent;
  const inTime = Math.max(0, Math.min(1, left / TOUCH_SHOOT_SECONDS[1]));
  const caughtWith = runAdvantage(run, run.now - spent);
  const teammates = offPlayers.filter((p) => p.id !== handler.id);
  for (const receiver of teammates) {
    const foul = offBallFoulChance(court, ball, receiver);
    const add = (to: BallLocation, weight: number, caught: number) => options.push({
      action: 'pass', receiver, to, weight: weight / teammates.length,
      value: (1 - passLoss(court, ball, receiver, to === 'paint').total - foul) * caught + foul * fouled(receiver),
    });
    if (ball.source !== 'pass') {
      add('backcourt', TOUCH_BREAK_WEIGHT.outlet * (1 - fit) * court.bringUpFit(receiver) * teammates.length, playOnValue(secondsLeft - handOff - pushSpent, runAdvantage(run, run.now - handOff - pushSpent)));
    }
    const runs = TOUCH_BREAK_WEIGHT.ahead * court.usageShare(receiver) * (receiver.tendencies.transitionFreq / TOUCH_RUN_TENDENCY_MEAN)
      * (receiver.id === primaryPlayer.id ? TOUCH_BREAK_TARGET_MULT : 1);
    for (const to of ['perimeter', 'paint'] as const) {
      if (to === 'paint' && caughtWith === 'none') continue; // nobody is behind the defense
      const shot: Shot = {
        look: shotLook({ location: to, drove: false, dribbles: 0, run }), advantage: caughtWith, passed: caughtWith !== 'none',
        shotClock: shotClock - spent - middle(TOUCH_SHOOT_SECONDS),
      };
      add(to, runs * (to === 'paint' ? TOUCH_BREAK_PAINT_MULT : 1), to === 'paint' ? insideValue(receiver, shot, left)
        : Math.max(inTime * court.shotValue(receiver, shot), playOnValue(left, caughtWith)));
    }
  }
  return options;
}

function sharpen(court: Court, ball: Ball, secondsLeft: number, options: Option[]): Option[] {
  const { handler } = ball;
  // Value moves the weight; a smart player follows it more closely.
  const iq = court.rating(handler, 'offensiveIQ');
  const sharpness = TOUCH_CHOICE_SHARPNESS * (1 + TOUCH_CHOICE_IQ_COEF * ((iq - 40) / 40));
  const reference = playOnValue(secondsLeft, ball.advantage);
  for (const o of options) o.weight = Math.max(0, o.weight) * Math.exp(sharpness * (o.value - reference));

  // Two defenders on the ball force it out, toward whoever is most worth finding.
  if (ball.help?.kind === 'double') {
    let kept = 0, passed = 0;
    for (const o of options) {
      if (o.action === 'pass') passed += o.weight *= openManWeight(o.receiver);
      else kept += o.weight;
    }
    const scale = (kept / passed) * (DOUBLE_TEAM_PASS_PROB / (1 - DOUBLE_TEAM_PASS_PROB));
    for (const o of options) if (o.action === 'pass') o.weight *= scale;
  }
  return options;
}

/** Pick by weight with a roll already drawn. */
export function chooseOption(options: Option[], roll: number): Option {
  return options[pickByRoll(options.map((o) => o.weight), roll)];
}
