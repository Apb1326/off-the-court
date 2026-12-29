import { Player } from '@/models/player';
import { Advantage, BallLocation, PlayByPlayEvent, PlayType, ShotZone } from '@/models/game';
import {
  BASE_OFFENSIVE_REBOUND_RATE, SHOT_CLOCK_PRESSURE_THRESHOLD, SHOT_CLOCK_RUSH_PENALTY, SPACING_ADVANTAGE_COEF,
  SPACING_ADVANTAGE_MAX, SPACING_ADVANTAGE_MIN, SPACING_OPENNESS_COEF, TOUCH_ADVANTAGE_SHOT_BONUS,
  TOUCH_CONTINUE_VALUE,
} from '../constants';
import { DefensivePressure } from '../defense';
import { getEffectiveRating } from '../fatigue';
import { GameState } from '../game-state';
import { explainShotZoneSelection } from '../play-types';
import { ShotContext, expectedShotPoints } from '../shot';
import { computeSpacing } from '../spacing';
import { GameContext, threePointBias } from '../tactics';

/** What the possession entry hands to the loop. */
export interface TouchInput {
  playType: PlayType;
  primaryPlayer: Player;
  offPlayers: Player[];
  defPlayers: Player[];
  isHome: boolean;
  ctx: GameContext;
  pressure: DefensivePressure;
  rimDeterrence: number;
  offMomentum: number;
  coastMod: number;
}

/** The ball and the player who has it. */
export interface Ball {
  handler: Player;
  /** How this touch began. */
  source: 'bring_up' | 'pass' | 'rebound' | 'restart';
  passer?: Player;
  location: BallLocation;
  held: number;     // seconds since the touch began
  dribbles: number;
  advantage: Advantage;
  /** The advantage came with the ball, so lineup spacing decides what it is worth. */
  advantagePassed: boolean;
  /** The ball is in the paint because this player drove it there. */
  drove: boolean;
  /** Drives this touch that were cut off or backed out. */
  spentDrives: number;
  /** Holds so far in this touch, not counting the bring-up. */
  holds: number;
}

/** How a shot from here would come about: its action, its style and the zones it can come from. */
export interface ShotLook {
  index: number;
  action: PlayType;
  style: NonNullable<PlayByPlayEvent['shotStyle']>;
  zones: readonly ShotZone[];
}

export const CATCH_ZONES: readonly ShotZone[] = ['corner_three', 'above_break_three', 'deep_three', 'long_midrange', 'short_midrange'];
export const DRIBBLE_ZONES: readonly ShotZone[] = ['above_break_three', 'deep_three', 'long_midrange', 'short_midrange'];
export const PAINT_ZONES: readonly ShotZone[] = ['rim', 'short_midrange'];

/** Every look there is. Fixed objects, so what a shot is worth can be cached by index. */
export const LOOKS = {
  catch: { index: 0, action: 'spot_up', style: 'jumper', zones: CATCH_ZONES },
  dribble: { index: 1, action: 'isolation', style: 'jumper', zones: DRIBBLE_ZONES },
  dribbleOffScreen: { index: 2, action: 'pick_and_roll', style: 'jumper', zones: DRIBBLE_ZONES },
  drive: { index: 3, action: 'isolation', style: 'paint', zones: PAINT_ZONES },
  driveOffScreen: { index: 4, action: 'pick_and_roll', style: 'paint', zones: PAINT_ZONES },
  paintCatch: { index: 5, action: 'cut', style: 'paint', zones: PAINT_ZONES },
  postUp: { index: 6, action: 'post_up', style: 'paint', zones: PAINT_ZONES },
} as const satisfies Record<string, ShotLook>;

/** The set label stays on events; only the look's action reaches the shot math. */
export function shotLook(set: PlayType, isPrimary: boolean, ball: Pick<Ball, 'location' | 'drove' | 'dribbles'>): ShotLook {
  const offScreen = set === 'pick_and_roll';
  if (ball.location === 'paint') {
    if (ball.drove) return offScreen ? LOOKS.driveOffScreen : LOOKS.drive;
    return set === 'post_up' && isPrimary ? LOOKS.postUp : LOOKS.paintCatch;
  }
  if (ball.dribbles === 0) return LOOKS.catch;
  return offScreen ? LOOKS.dribbleOffScreen : LOOKS.dribble;
}

export function lowerAdvantage(a: Advantage): Advantage {
  return a === 'beaten' ? 'half' : 'none';
}

/** The advantage a teammate gets with the ball: it survives one pass, then fades a level each time. */
export function advantageAfterPass(ball: Pick<Ball, 'advantage' | 'advantagePassed'>): Advantage {
  return ball.advantagePassed ? lowerAdvantage(ball.advantage) : ball.advantage;
}

/** Points expected from playing on with `seconds` left. */
export function continueValue(seconds: number): number {
  const t = Math.max(0, Math.min(TOUCH_CONTINUE_VALUE.length - 1, seconds));
  const low = Math.floor(t);
  const high = Math.min(low + 1, TOUCH_CONTINUE_VALUE.length - 1);
  return TOUCH_CONTINUE_VALUE[low] + (TOUCH_CONTINUE_VALUE[high] - TOUCH_CONTINUE_VALUE[low]) * (t - low);
}

export interface ZoneOdds {
  zones: ShotZone[];
  weights: number[];
}

const ADVANTAGE_INDEX: Record<Advantage, number> = { none: 0, half: 1, beaten: 2 };

/** One offensive player for this call, with the values already worked out. */
interface Seat {
  defender: Player;
  spacing: number;
  zones: (ZoneOdds | undefined)[]; // by look
  values: (number | undefined)[];  // by look, advantage, how it came, and rush
}

/**
 * Everything about one call that no decision changes: the ten players, who
 * guards whom, spacing around each shooter, and what shots are worth. Shot
 * values are worked out once and kept, because every decision asks for several.
 */
export class Court {
  readonly threeBias: number;
  private readonly meanUsage: number;
  private readonly seats: Map<string, Seat>;

  constructor(
    private readonly state: GameState,
    readonly input: TouchInput,
    matchups: ReadonlyMap<string, string>,
  ) {
    const { offPlayers, defPlayers } = input;
    this.threeBias = threePointBias(input.ctx);
    this.meanUsage = offPlayers.reduce((s, p) => s + p.tendencies.usageRate, 0) / offPlayers.length;
    this.seats = new Map(offPlayers.map((p) => [p.id, {
      defender: defPlayers.find((d) => d.id === matchups.get(p.id))!,
      spacing: computeSpacing(offPlayers.filter((o) => o.id !== p.id)),
      zones: [],
      values: [],
    }]));
  }

  defenderOf(p: Player): Player {
    return this.seats.get(p.id)!.defender;
  }

  fatigue(p: Player): number {
    return this.state.fatigue.get(p.id) ?? 0;
  }

  rating(p: Player, key: keyof Player['ratings']): number {
    return getEffectiveRating(p.ratings[key], this.fatigue(p));
  }

  /** Usage against the five on the floor, so five stars push each other down. */
  usageShare(p: Player): number {
    return p.tendencies.usageRate / this.meanUsage;
  }

  /** Spacing from the four players around this one. */
  spacing(p: Player): number {
    return this.seats.get(p.id)!.spacing;
  }

  form(p: Player): number {
    return this.state.shootingForm.get(p.id) ?? 0;
  }

  /** The zones this look allows, with the shooter's own tendencies. */
  zones(p: Player, look: ShotLook): ZoneOdds {
    const seat = this.seats.get(p.id)!;
    return seat.zones[look.index] ??= this.workOutZones(p, look, seat.spacing);
  }

  private workOutZones(p: Player, look: ShotLook, spacing: number): ZoneOdds {
    const all = explainShotZoneSelection(p, look.action, {
      threePointBias: this.threeBias, rimDeterrence: this.input.rimDeterrence, spacing,
    });
    const odds: ZoneOdds = { zones: [], weights: [] };
    for (let i = 0; i < all.zones.length; i++) {
      if (!look.zones.includes(all.zones[i])) continue;
      odds.zones.push(all.zones[i]);
      odds.weights.push(all.final[i]);
    }
    return odds;
  }

  shotContext(p: Player, advantage: Advantage, passed: boolean, shotClock: number): ShotContext {
    const { pressure, offMomentum, coastMod } = this.input;
    const spacing = this.spacing(p);
    // A look handed over by a pass is only clean on a spaced floor.
    const spacingFactor = passed
      ? Math.max(SPACING_ADVANTAGE_MIN, Math.min(SPACING_ADVANTAGE_MAX, 1 + SPACING_ADVANTAGE_COEF * spacing))
      : 1;
    return {
      pressureBonus: pressure.contestBonus - SPACING_OPENNESS_COEF * spacing,
      foulMult: pressure.foulMult,
      momentum: offMomentum,
      advantageBonus: TOUCH_ADVANTAGE_SHOT_BONUS[advantage] * spacingFactor,
      rushPenalty: shotClock < SHOT_CLOCK_PRESSURE_THRESHOLD ? SHOT_CLOCK_RUSH_PENALTY : 0,
      effortMod: coastMod,
    };
  }

  /** Expected points of a shot from this look, over the zones it can come from. */
  shotValue(p: Player, look: ShotLook, advantage: Advantage, passed: boolean, shotClock: number): number {
    const seat = this.seats.get(p.id)!;
    const rushed = shotClock < SHOT_CLOCK_PRESSURE_THRESHOLD;
    const key = ((look.index * 3 + ADVANTAGE_INDEX[advantage]) * 2 + (passed ? 1 : 0)) * 2 + (rushed ? 1 : 0);
    return seat.values[key] ??= this.workOutShot(p, look, seat, this.shotContext(p, advantage, passed, shotClock));
  }

  private workOutShot(p: Player, look: ShotLook, seat: Seat, context: ShotContext): number {
    const { zones, weights } = this.zones(p, look);
    const fatigue = this.fatigue(p);
    const defenderFatigue = this.fatigue(seat.defender);
    const secondChance = BASE_OFFENSIVE_REBOUND_RATE * continueValue(14);
    let total = 0;
    let value = 0;
    for (let i = 0; i < zones.length; i++) {
      total += weights[i];
      value += weights[i] * expectedShotPoints(
        p, fatigue, seat.defender, defenderFatigue, zones[i], look.action, this.form(p), context, secondChance);
    }
    return value / total;
  }
}
