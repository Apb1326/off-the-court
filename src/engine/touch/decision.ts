import { Player } from '@/models/player';
import { Advantage, BallLocation, PlayType } from '@/models/game';
import {
  DOUBLE_TEAM_PASS_PROB, TOUCH_AHEAD_SECONDS, OFFENSE_KEEPS_BALL_SHOT_CLOCK, TOUCH_ADVANTAGE_VALUE, TOUCH_BACK_OUT_MULT, TOUCH_BASE_WEIGHT,
  TOUCH_BREAK_PAINT_MULT, TOUCH_BREAK_TARGET_MULT, TOUCH_BREAK_WEIGHT, TOUCH_CHOICE_IQ_COEF, TOUCH_CHOICE_SHARPNESS, TOUCH_DRIVE_SECONDS,
  TOUCH_DRIVE_TENDENCY_COEF, TOUCH_DRIVE_TENDENCY_MEAN, TOUCH_EARLY_SHOT_MULT, TOUCH_FINISH_MULT, TOUCH_FLIGHT_SECONDS,
  TOUCH_HOLD_SECONDS, TOUCH_HOLD_SKILL_COEF, TOUCH_HOLD_SKILL_MIN,
  TOUCH_INITIATE_HOLD_MULT, TOUCH_OPEN_MAN_MULT, TOUCH_PAINT_CATCH_MULT, TOUCH_PAINT_TENDENCY_MEAN, TOUCH_RELEASE_SECONDS,
  TOUCH_PUSH_SECONDS, TOUCH_PUTBACK_SECONDS, TOUCH_PUTBACK_WEIGHT, TOUCH_REPEAT_DRIVE_MULT, TOUCH_REPEAT_HOLD_MULT, TOUCH_RETURN_PASS_MULT, TOUCH_RUN_TENDENCY_MEAN, TOUCH_SCRAMBLE_PASS_MULT, TOUCH_SET_DRIVE_MULT, TOUCH_SET_SHOOT_MULT, TOUCH_SET_TARGET_MULT,
  TOUCH_SHOOT_SECONDS,
} from '../constants';
import { freeThrowProbability } from '../shot';
import { openManWeight } from '../spacing';
import { dribbleLoss, driveOdds, foulChance, isLeftOpen, offBallFoulChance, passLoss } from './actions';
import { Ball, Court, LOOKS, Run, Shot, advantageAfterPass, betterAdvantage, continueValue, lowerAdvantage, runAdvantage, shotLook } from './court';
import { helpChance } from './help';
import { pickByRoll } from './matchups';

interface Valued {
  value: number;
  weight: number;
}
export type Option = Valued & (
  | { action: 'shoot' }
  | { action: 'putback' }
  | { action: 'drive' }
  | { action: 'hold' }
  | { action: 'pass'; receiver: Player; to: BallLocation } // where it is caught
);

const DRIVE_SETS: readonly PlayType[] = ['isolation', 'pick_and_roll', 'handoff'];
const SHOOT_SETS: readonly PlayType[] = ['spot_up', 'off_screen'];
const PAINT_SETS: readonly PlayType[] = ['post_up', 'cut'];

const middle = ([low, high]: readonly [number, number]) => (low + high) / 2;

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
  const { handler } = ball;
  const isPrimary = handler.id === primaryPlayer.id;
  const runsSet = isPrimary && setPending;
  const options: Option[] = [];
  const { run } = ball;
  const base = run ? TOUCH_BREAK_WEIGHT : TOUCH_BASE_WEIGHT;
  // A later shot is only worth what the clock leaves time for.
  const inTime = (left: number) => Math.max(0, Math.min(1, left / TOUCH_SHOOT_SECONDS[1]));
  // A foul away from the shot: two free throws in the penalty, otherwise the ball and more clock.
  const fouled = (p: Player) => (court.input.inPenalty
    ? 2 * freeThrowProbability(p, court.fatigue(p)) : playOnValue(Math.max(OFFENSE_KEEPS_BALL_SHOT_CLOCK, secondsLeft), 'none'));

  // Having it in the paint: help may come, from the likeliest helper, and then a pass finds the player left open.
  const insideValue = (p: Player, shot: Shot, left: number) => {
    const alone = Math.max(inTime(left) * court.shotValue(p, shot), playOnValue(left, shot.advantage));
    const h = helpChance(court, shot.advantage, run !== undefined);
    const helper = h > 0 ? court.likelyHelper(p) : undefined;
    if (!helper) return alone;
    const met = Math.max(
      inTime(left) * court.shotValue(p, { ...shot, help: { defender: helper.defender, kind: 'help' } }),
      playOnValue(left - middle(TOUCH_RELEASE_SECONDS) - TOUCH_FLIGHT_SECONDS, 'beaten'));
    return (1 - h) * alone + h * met;
  };

  if (run && ball.location === 'backcourt') return sharpen(court, ball, secondsLeft, weighRun(court, ball, run, shotClock, secondsLeft, insideValue, fouled));

  // Shoot now.
  const shootAt = shotClock - middle(TOUCH_SHOOT_SECONDS);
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
      look: shotLook(playType, isPrimary, ball), advantage: ball.advantage, passed: ball.advantagePassed, shotClock: shootAt, help: ball.help,
    }),
    weight: base.shoot * court.usageShare(handler)
      * (ball.drove ? TOUCH_FINISH_MULT : 1)
      * (!run && setPending && !isPrimary && ball.advantage === 'none' ? TOUCH_EARLY_SHOT_MULT : 1)
      * (runsSet && SHOOT_SETS.includes(playType) ? TOUCH_SET_SHOOT_MULT : 1),
  });

  // Attack. A drive that gets somewhere can be finished or played on from.
  if (ball.location === 'perimeter') {
    const spent = middle(TOUCH_DRIVE_SECONDS);
    const lost = dribbleLoss(court, ball, 'drive').total;
    const foul = foulChance(court, 'drive', court.defenderOf(handler));
    const odds = driveOdds(court, ball, lost + foul);
    const inPaint = shotLook(playType, isPrimary, { location: 'paint', drove: true, dribbles: 1, run });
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
        * (runsSet && DRIVE_SETS.includes(playType) ? TOUCH_SET_DRIVE_MULT : 1),
    });
  }

  // Keep it.
  const handling = Math.max(TOUCH_HOLD_SKILL_MIN, 1 + TOUCH_HOLD_SKILL_COEF * ((court.rating(handler, 'ballHandling') - 40) / 40));
  const holdFoul = foulChance(court, 'hold', court.defenderOf(handler));
  options.push({
    action: 'hold',
    value: (1 - dribbleLoss(court, ball, 'hold').total - holdFoul) * playOnValue(secondsLeft - middle(TOUCH_HOLD_SECONDS), lowerAdvantage(ball.advantage))
      + holdFoul * fouled(handler),
    // On the run, holding it means stopping for the others.
    weight: base.hold * handling * TOUCH_REPEAT_HOLD_MULT ** ball.holds
      * (ball.drove ? TOUCH_BACK_OUT_MULT : 1)
      * (!run && ball.source === 'bring_up' && ball.spentDrives === 0 ? TOUCH_INITIATE_HOLD_MULT : 1),
  });

  // Give it to each teammate.
  const passSpent = middle(TOUCH_RELEASE_SECONDS) + TOUCH_FLIGHT_SECONDS;
  const teammates = offPlayers.filter((p) => p.id !== handler.id);
  for (const receiver of teammates) {
    // On the run the whole defense is behind, not only the man on the ball.
    const handed = betterAdvantage(advantageAfterPass(ball, receiver), run ? runAdvantage(run, run.now - passSpent) : 'none');
    const foul = offBallFoulChance(court, ball, receiver);
    const forReceiver = receiver.id === primaryPlayer.id;
    const target = forReceiver && setPending;
    const weight = (base.pass / teammates.length) * court.usageShare(receiver)
      * (target ? run ? TOUCH_BREAK_TARGET_MULT : TOUCH_SET_TARGET_MULT : 1)
      * (isLeftOpen(ball, receiver) || ball.scramble?.has(receiver.id) ? TOUCH_OPEN_MAN_MULT : 1)
      * (ball.scramble ? TOUCH_SCRAMBLE_PASS_MULT : 1)
      * (receiver.id === ball.passer?.id ? TOUCH_RETURN_PASS_MULT : 1);
    const add = (toPaint: boolean, w: number) => {
      const look = shotLook(playType, forReceiver, { location: toPaint ? 'paint' : 'perimeter', drove: false, dribbles: 0, run });
      const shot: Shot = { look, advantage: handed, passed: handed !== 'none', shotClock: shootAt - passSpent };
      const left = secondsLeft - passSpent;
      const caught = toPaint ? insideValue(receiver, shot, left)
        : Math.max(inTime(left) * court.shotValue(receiver, shot), playOnValue(left, handed));
      options.push({
        action: 'pass', receiver, to: toPaint ? 'paint' : 'perimeter', weight: w,
        value: (1 - passLoss(court, ball, receiver, toPaint).total - foul) * caught + foul * fouled(receiver),
      });
    };
    // A post-up or cut starts with the catch inside; a stand-in until S4.5.
    add(target && PAINT_SETS.includes(playType), weight);
    if (run && ball.advantage !== 'none') {
      add(true, weight * TOUCH_BREAK_PAINT_MULT * (receiver.tendencies.transitionFreq / TOUCH_RUN_TENDENCY_MEAN)); // running to the rim
    } else if (ball.advantage === 'beaten') {
      const { cutFreq, pickAndRollScreenerFreq } = receiver.tendencies;
      add(true, weight * TOUCH_PAINT_CATCH_MULT * ((cutFreq + pickAndRollScreenerFreq) / TOUCH_PAINT_TENDENCY_MEAN));
    }
  }

  return sharpen(court, ball, secondsLeft, options);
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
  const { primaryPlayer, offPlayers, playType } = court.input;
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
        look: shotLook(playType, false, { location: to, drove: false, dribbles: 0, run }), advantage: caughtWith, passed: caughtWith !== 'none',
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
