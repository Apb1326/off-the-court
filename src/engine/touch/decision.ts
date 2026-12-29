import { Player } from '@/models/player';
import { Advantage, PlayType } from '@/models/game';
import {
  TOUCH_ADVANTAGE_VALUE, TOUCH_BASE_WEIGHT, TOUCH_CHOICE_IQ_COEF, TOUCH_CHOICE_SHARPNESS, TOUCH_DRIVE_SECONDS,
  TOUCH_DRIVE_TENDENCY_COEF, TOUCH_DRIVE_TENDENCY_MEAN, TOUCH_EARLY_SHOT_MULT, TOUCH_FINISH_MULT, TOUCH_FLIGHT_SECONDS,
  TOUCH_HOLD_SECONDS, TOUCH_HOLD_SKILL_COEF, TOUCH_HOLD_SKILL_MIN,
  TOUCH_INITIATE_HOLD_MULT, TOUCH_PAINT_CATCH_MULT, TOUCH_PAINT_TENDENCY_MEAN, TOUCH_RELEASE_SECONDS,
  TOUCH_REPEAT_DRIVE_MULT, TOUCH_REPEAT_HOLD_MULT, TOUCH_RETURN_PASS_MULT, TOUCH_SET_DRIVE_MULT, TOUCH_SET_SHOOT_MULT, TOUCH_SET_TARGET_MULT,
  TOUCH_SHOOT_SECONDS,
} from '../constants';
import { driveOdds, lossChance } from './actions';
import { Ball, Court, advantageAfterPass, continueValue, lowerAdvantage, shotLook } from './court';

interface Valued {
  value: number;
  weight: number;
}
export type Option = Valued & (
  | { action: 'shoot' }
  | { action: 'drive' }
  | { action: 'hold' }
  | { action: 'pass'; receiver: Player; toPaint: boolean }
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
  // A later shot is only worth what the clock leaves time for.
  const inTime = (left: number) => Math.max(0, Math.min(1, left / TOUCH_SHOOT_SECONDS[1]));

  // Shoot now.
  const shootAt = shotClock - middle(TOUCH_SHOOT_SECONDS);
  options.push({
    action: 'shoot',
    value: court.shotValue(handler, shotLook(playType, isPrimary, ball), ball.advantage, ball.advantagePassed, shootAt),
    weight: TOUCH_BASE_WEIGHT.shoot * court.usageShare(handler)
      * (ball.drove ? TOUCH_FINISH_MULT : 1)
      * (setPending && !isPrimary && ball.advantage === 'none' ? TOUCH_EARLY_SHOT_MULT : 1)
      * (runsSet && SHOOT_SETS.includes(playType) ? TOUCH_SET_SHOOT_MULT : 1),
  });

  // Attack. A drive that gets somewhere can be finished or played on from.
  if (ball.location === 'perimeter') {
    const spent = middle(TOUCH_DRIVE_SECONDS);
    const odds = driveOdds(court, ball);
    const inPaint = shotLook(playType, isPrimary, { location: 'paint', drove: true, dribbles: 1 });
    const after = (advantage: Advantage) => Math.max(
      inTime(secondsLeft - spent) * court.shotValue(handler, inPaint, advantage, false, shootAt - spent),
      playOnValue(secondsLeft - spent, advantage));
    const tendency = (handler.tendencies.isolationFreq + handler.tendencies.pickAndRollBallHandlerFreq) / TOUCH_DRIVE_TENDENCY_MEAN;
    options.push({
      action: 'drive',
      value: odds.beaten * after('beaten') + odds.half * after('half')
        + odds.stopped * playOnValue(secondsLeft - spent, lowerAdvantage(ball.advantage)),
      weight: TOUCH_BASE_WEIGHT.drive
        * (1 + TOUCH_DRIVE_TENDENCY_COEF * (tendency - 1))
        * TOUCH_REPEAT_DRIVE_MULT ** ball.stoppedDrives
        * (runsSet && DRIVE_SETS.includes(playType) ? TOUCH_SET_DRIVE_MULT : 1),
    });
  }

  // Keep it.
  const handling = Math.max(TOUCH_HOLD_SKILL_MIN, 1 + TOUCH_HOLD_SKILL_COEF * ((court.rating(handler, 'ballHandling') - 40) / 40));
  options.push({
    action: 'hold',
    value: playOnValue(secondsLeft - middle(TOUCH_HOLD_SECONDS), lowerAdvantage(ball.advantage)),
    weight: TOUCH_BASE_WEIGHT.hold * handling * TOUCH_REPEAT_HOLD_MULT ** ball.holds
      * (ball.source === 'bring_up' && ball.stoppedDrives === 0 ? TOUCH_INITIATE_HOLD_MULT : 1),
  });

  // Give it to each teammate.
  const passSpent = middle(TOUCH_RELEASE_SECONDS) + TOUCH_FLIGHT_SECONDS;
  const handed = advantageAfterPass(ball);
  const teammates = offPlayers.filter((p) => p.id !== handler.id);
  for (const receiver of teammates) {
    const forReceiver = receiver.id === primaryPlayer.id;
    const target = forReceiver && setPending;
    const weight = (TOUCH_BASE_WEIGHT.pass / teammates.length) * court.usageShare(receiver)
      * (target ? TOUCH_SET_TARGET_MULT : 1)
      * (receiver.id === ball.passer?.id ? TOUCH_RETURN_PASS_MULT : 1);
    const add = (toPaint: boolean, w: number) => {
      const look = shotLook(playType, forReceiver, { location: toPaint ? 'paint' : 'perimeter', drove: false, dribbles: 0 });
      const caught = Math.max(
        inTime(secondsLeft - passSpent) * court.shotValue(receiver, look, handed, handed !== 'none', shootAt - passSpent),
        playOnValue(secondsLeft - passSpent, handed));
      options.push({
        action: 'pass', receiver, toPaint, weight: w,
        value: (1 - lossChance(court, 'pass', handler, court.defenderOf(receiver))) * caught,
      });
    };
    // A post-up or cut starts with the catch inside; a stand-in until S4.5.
    add(target && PAINT_SETS.includes(playType), weight);
    if (ball.advantage === 'beaten') {
      const { cutFreq, pickAndRollScreenerFreq } = receiver.tendencies;
      add(true, weight * TOUCH_PAINT_CATCH_MULT * ((cutFreq + pickAndRollScreenerFreq) / TOUCH_PAINT_TENDENCY_MEAN));
    }
  }

  // Value moves the weight; a smart player follows it more closely.
  const iq = court.rating(handler, 'offensiveIQ');
  const sharpness = TOUCH_CHOICE_SHARPNESS * (1 + TOUCH_CHOICE_IQ_COEF * ((iq - 40) / 40));
  const reference = playOnValue(secondsLeft, ball.advantage);
  for (const o of options) o.weight = Math.max(0, o.weight) * Math.exp(sharpness * (o.value - reference));
  return options;
}

/** Pick by weight with a roll already drawn. */
export function chooseOption(options: Option[], roll: number): Option {
  let left = roll * options.reduce((s, o) => s + o.weight, 0);
  for (const o of options) {
    left -= o.weight;
    if (left <= 0) return o;
  }
  return options[options.length - 1];
}
