import { Player } from '@/models/player';
import { DefensiveSystem } from '@/models/team';
import { Advantage, BallLocation, PassKind, PlayByPlayEvent, PlayType, ScreenCoverage, ShotZone } from '@/models/game';
import {
  OFFENSE_KEEPS_BALL_SHOT_CLOCK, SHOT_CLOCK_PRESSURE_THRESHOLD, SHOT_CLOCK_RUSH_PENALTY, SPACING_ADVANTAGE_COEF,
  SPACING_ADVANTAGE_MAX, SPACING_ADVANTAGE_MIN, SPACING_OPENNESS_COEF,
  TOUCH_BREAK_FADE_SECONDS, TOUCH_BRING_UP_FOCUS, TOUCH_BRING_UP_POSITION, TOUCH_CONTINUE_VALUE, TOUCH_DROP_HELPER_MULT, TOUCH_LATE_SECONDS, TOUCH_PUTBACK_FOUL_MULT, TOUCH_SCRAMBLE_SECONDS,
} from '../constants';
import { DefensivePressure } from '../defense';
import { getEffectiveRating } from '../fatigue';
import { Coverage, GameState } from '../game-state';
import { explainShotZoneSelection } from '../play-types';
import { Boards, MissKind, Spots, missKind } from '../rebound';
import { ShotContext, expectedShotPoints } from '../shot';
import { computeSpacing } from '../spacing';
import { GameContext, threePointBias } from '../tactics';
import { Help, Helper, possibleHelpers } from './help';
import { switchMen } from './matchups';
import { Contester, contestOdds, lateStage } from './openness';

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
  defensiveSystem: DefensiveSystem;
  /** The possession starts as a fast break. */
  isBreak: boolean;
  /** The next foul on the defense sends the fouled player to the line. */
  inPenalty: boolean;
}

/** A fast break still on: the defense is not set. */
export interface Run {
  /** Game clock when the ball was won, and now. */
  from: number;
  now: number;
  /** How far behind the defense started. Goes to none once it stops the ball. */
  lead: Advantage;
  /** Still a long way to go. */
  far: boolean;
  /** Nobody has acted yet. */
  fresh: boolean;
}

/** An on-ball screen the handler has used in this touch. */
export interface Screen {
  screener: Player;
  coverage: ScreenCoverage;
  /** What the screener did next. */
  then: 'roll' | 'pop';
  /** The defense is still sorting it out. Over once the handler waits. */
  live: boolean;
}

/** The ball and the player who has it. */
export interface Ball {
  handler: Player;
  /** How this touch began. */
  source: 'bring_up' | 'pass' | 'rebound' | 'restart';
  passer?: Player;
  /** What this player was doing to get the pass, if anything. */
  via?: PassKind;
  screen?: Screen;
  /** Has their back to the basket and a defender on it. */
  posting?: boolean;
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
  /** A second defender is on this player, and someone is open because of it. */
  help?: Help;
  /**
   * Set on the first decision after an offensive rebound: the defense has
   * collapsed to the rim. Holds the teammates whose own defender went there.
   */
  scramble?: ReadonlySet<string>;
  /** Set while a fast break is on. */
  run?: Run;
  /** When in this touch the last drive began, in seconds held. */
  droveAt?: number;
  /** Still open from the help before the last pass: the extra pass finds them. */
  openId?: string;
}

/** How a shot from here would come about: its action, its style and the zones it can come from. */
export interface ShotLook {
  index: number;
  action: PlayType;
  style: NonNullable<PlayByPlayEvent['shotStyle']>;
  zones: readonly ShotZone[];
  /** Comes off the dribble rather than off a catch. */
  offDribble: boolean;
}

export const CATCH_ZONES: readonly ShotZone[] = ['corner_three', 'above_break_three', 'deep_three', 'long_midrange', 'short_midrange'];
export const DRIBBLE_ZONES: readonly ShotZone[] = ['above_break_three', 'deep_three', 'long_midrange', 'short_midrange'];
export const PAINT_ZONES: readonly ShotZone[] = ['rim', 'short_midrange'];

/** Every look there is. Fixed objects, so what a shot is worth can be cached by index. */
export const LOOKS = {
  catch: { index: 0, action: 'spot_up', style: 'jumper', zones: CATCH_ZONES, offDribble: false },
  dribble: { index: 1, action: 'isolation', style: 'jumper', zones: DRIBBLE_ZONES, offDribble: true },
  dribbleOffScreen: { index: 2, action: 'pick_and_roll', style: 'jumper', zones: DRIBBLE_ZONES, offDribble: true },
  drive: { index: 3, action: 'isolation', style: 'paint', zones: PAINT_ZONES, offDribble: true },
  driveOffScreen: { index: 4, action: 'pick_and_roll', style: 'paint', zones: PAINT_ZONES, offDribble: true },
  paintCatch: { index: 5, action: 'cut', style: 'paint', zones: PAINT_ZONES, offDribble: false },
  postUp: { index: 6, action: 'post_up', style: 'paint', zones: PAINT_ZONES, offDribble: false },
  /** Straight back up after an offensive rebound. */
  putback: { index: 7, action: 'putback', style: 'paint', zones: PAINT_ZONES, offDribble: false },
  // On the run.
  breakCatch: { index: 8, action: 'transition', style: 'jumper', zones: CATCH_ZONES, offDribble: false },
  breakPullUp: { index: 9, action: 'transition', style: 'jumper', zones: DRIBBLE_ZONES, offDribble: true },
  breakDrive: { index: 10, action: 'transition', style: 'paint', zones: PAINT_ZONES, offDribble: true },
  breakLayup: { index: 11, action: 'transition', style: 'paint', zones: PAINT_ZONES, offDribble: false },
  // On the move off a teammate, without the dribble and with it.
  screenCatch: { index: 12, action: 'off_screen', style: 'jumper', zones: CATCH_ZONES, offDribble: false },
  handoffCatch: { index: 13, action: 'handoff', style: 'jumper', zones: CATCH_ZONES, offDribble: false },
  handoffPullUp: { index: 14, action: 'handoff', style: 'jumper', zones: DRIBBLE_ZONES, offDribble: true },
  handoffDrive: { index: 15, action: 'handoff', style: 'paint', zones: PAINT_ZONES, offDribble: true },
} as const satisfies Record<string, ShotLook>;

/** What a shot from here would be, from what has happened in this touch. The set never enters into it. */
export function shotLook(ball: Pick<Ball, 'location' | 'drove' | 'dribbles' | 'run' | 'screen' | 'posting' | 'via'> & { source?: Ball['source'] }): ShotLook {
  if (ball.run) {
    if (ball.location === 'paint') return ball.drove ? LOOKS.breakDrive : LOOKS.breakLayup;
    return ball.dribbles === 0 ? LOOKS.breakCatch : LOOKS.breakPullUp;
  }
  if (ball.location === 'paint') {
    if (ball.drove) return ball.screen ? LOOKS.driveOffScreen : ball.via === 'handoff' ? LOOKS.handoffDrive : LOOKS.drive;
    if (ball.posting) return LOOKS.postUp;
    return ball.source === 'rebound' ? LOOKS.drive : LOOKS.paintCatch; // a rebounder who gathered it is on their own from there
  }
  if (ball.dribbles === 0) return ball.via === 'off_screen' ? LOOKS.screenCatch : ball.via === 'handoff' ? LOOKS.handoffCatch : LOOKS.catch;
  return ball.screen ? LOOKS.dribbleOffScreen : ball.via === 'handoff' ? LOOKS.handoffPullUp : LOOKS.dribble;
}

export function lowerAdvantage(a: Advantage): Advantage {
  return a === 'beaten' ? 'half' : 'none';
}

const ADVANTAGE_INDEX: Record<Advantage, number> = { none: 0, half: 1, beaten: 2 };
export const betterAdvantage = (a: Advantage, b: Advantage): Advantage => (ADVANTAGE_INDEX[a] >= ADVANTAGE_INDEX[b] ? a : b);

/** What is left of the head start on a break. It fades with the clock alone, so handlers can count on it. */
export function runAdvantage(run: Run, gameClock: number): Advantage {
  let left = run.lead;
  for (let t = Math.round((run.from - gameClock) * 10) / 10; t >= TOUCH_BREAK_FADE_SECONDS && left !== 'none'; t -= TOUCH_BREAK_FADE_SECONDS) left = lowerAdvantage(left);
  return left;
}

/**
 * The advantage a teammate gets with the ball. The player left open by help gets
 * all of it. Anyone else catches it a level lower, because their own defender
 * never left.
 */
export function advantageAfterPass(ball: Pick<Ball, 'advantage' | 'help' | 'openId' | 'scramble' | 'screen'>, receiver: Player): Advantage {
  if (ball.scramble) return ball.scramble.has(receiver.id) ? 'beaten' : 'half';
  if (ball.help?.left.id === receiver.id) return 'beaten';
  // The big who dropped is between two men: off a screener who pops, and only half on one who rolls.
  if (ball.screen?.live && ball.screen.coverage === 'drop' && ball.screen.screener.id === receiver.id) return ball.screen.then === 'pop' ? 'beaten' : 'half';
  if (ball.help?.kind === 'double' || ball.openId === receiver.id) return 'half';
  return lowerAdvantage(ball.advantage);
}

/** Whose job it is to bring the ball up: guards who can handle it. */
export const bringUpWeight = (p: Player) =>
  TOUCH_BRING_UP_POSITION[p.position] * (p.ratings.ballHandling * p.ratings.passing) ** TOUCH_BRING_UP_FOCUS;

/** Points expected from playing on with `seconds` left. */
export function continueValue(seconds: number): number {
  const t = Math.max(0, Math.min(TOUCH_CONTINUE_VALUE.length - 1, seconds));
  const low = Math.floor(t);
  const high = Math.min(low + 1, TOUCH_CONTINUE_VALUE.length - 1);
  return TOUCH_CONTINUE_VALUE[low] + (TOUCH_CONTINUE_VALUE[high] - TOUCH_CONTINUE_VALUE[low]) * (t - low);
}

/** A typical shot clock in each late stage, since a shot's worth is kept by stage and not by the exact second. */
const CLOCK_AFTER_BLOCK = [OFFENSE_KEEPS_BALL_SHOT_CLOCK, (TOUCH_LATE_SECONDS + SHOT_CLOCK_PRESSURE_THRESHOLD) / 2, SHOT_CLOCK_PRESSURE_THRESHOLD / 2] as const;

export interface ZoneOdds {
  zones: ShotZone[];
  weights: number[];
}

/** How a shot would be taken and who would be there. Without a helper it is the shooter's own defender. */
export interface Shot {
  look: ShotLook;
  advantage: Advantage;
  /** The advantage came with a pass. */
  passed: boolean;
  shotClock: number;
  help?: Pick<Help, 'defender' | 'kind'>;
}

/** One offensive player for this call, with the values already worked out. */
interface Seat {
  defender: Player;
  spacing: number;
  zones: (ZoneOdds | undefined)[]; // by look
  values: Map<number, number>;     // by everything in Shot; cleared when the defender changes
  helpers?: Helper[];
}

/**
 * Everything about one call that no decision changes: the ten players, who
 * guards whom, spacing around each shooter, and what shots are worth. Shot
 * values are worked out once and kept, because every decision asks for several.
 */
export class Court {
  readonly threeBias: number;
  readonly boards: Boards;
  private readonly meanUsage: number;
  /** Chance of keeping a miss, by who would be inside. Cleared when a defender changes. */
  private readonly chances = new Map<string, Partial<Record<MissKind, number>>>();
  private readonly seats: Map<string, Seat>;

  constructor(
    private readonly state: GameState,
    readonly input: TouchInput,
    /** Shared with GameState, so a switch outlives this call. */
    private readonly coverage: Coverage,
  ) {
    const { offPlayers, defPlayers } = input;
    this.threeBias = threePointBias(input.ctx);
    this.boards = new Boards(offPlayers, defPlayers, state.fatigue, coverage.men);
    this.meanUsage = offPlayers.reduce((s, p) => s + p.tendencies.usageRate, 0) / offPlayers.length;
    this.seats = new Map(offPlayers.map((p) => [p.id, {
      defender: defPlayers.find((d) => d.id === coverage.men.get(p.id))!,
      spacing: computeSpacing(offPlayers.filter((o) => o.id !== p.id)),
      zones: [],
      values: new Map(),
    }]));
  }

  defenderOf(p: Player): Player {
    return this.seats.get(p.id)!.defender;
  }

  /** Two defenders trade men. The only way a matchup changes during a possession. */
  switchMen(a: Player, b: Player): void {
    switchMen(this.coverage.men, a, b);
    for (const p of [a, b]) {
      const seat = this.seats.get(p.id)!;
      seat.defender = this.input.defPlayers.find((d) => d.id === this.coverage.men.get(p.id))!;
      seat.values.clear();
    }
    for (const seat of this.seats.values()) seat.helpers = undefined;
    this.chances.clear();
  }

  /** Someone is in the paint: the player with the ball, or a defender who came over. */
  goesInside(p: Player, gameClock: number): void {
    this.coverage.inside.set(p.id, gameClock);
  }

  /** A defender leaves their man, until they recover or trade. */
  leavesMan(d: Player, gameClock: number): void {
    this.coverage.helped.set(d.id, gameClock);
  }

  backOnMan(d: Player): void {
    this.coverage.helped.delete(d.id);
  }

  /** Where the play has left people, for a rebound now. */
  spots(gameClock: number): Spots {
    const recent = (seen: Map<string, number>) => new Set([...seen].filter(([, at]) => at - gameClock <= TOUCH_SCRAMBLE_SECONDS).map(([id]) => id));
    return { inside: recent(this.coverage.inside), offTheirMan: recent(this.coverage.helped) };
  }

  /** Teammates of the rebounder whose defenders have been drawn to the rim. */
  scramble(gameClock: number): ReadonlySet<string> {
    const { inside, offTheirMan } = this.spots(gameClock);
    return new Set(this.input.offPlayers.map((p) => p.id).filter((id) => {
      const guard = this.coverage.men.get(id)!;
      return inside.has(guard) || offTheirMan.has(guard);
    }));
  }

  /** The offense's chance of keeping this kind of miss, for a shot not taken yet. */
  private secondChance(p: Player, shot: Shot, kind: MissKind): number {
    // Only these three things matter, so shooters on the perimeter share an answer.
    const key = `${shot.look.style === 'paint' ? p.id : ''}|${shot.help?.defender.id ?? ''}|${shot.help?.kind ?? ''}`;
    let kept = this.chances.get(key);
    if (!kept) this.chances.set(key, kept = {});
    return kept[kind] ??= this.boards.offenseShare(kind, this.plannedSpots(p, shot));
  }

  /** The same for a shot not taken yet: only what the shot itself says, so its worth can be kept. */
  private plannedSpots(p: Player, shot: Shot): Spots {
    const inside = new Set<string>();
    const offTheirMan = new Set<string>();
    if (shot.look.style === 'paint') inside.add(p.id);
    if (shot.help) {
      offTheirMan.add(shot.help.defender.id);
      if (shot.help.kind === 'help') inside.add(shot.help.defender.id);
    }
    return { inside, offTheirMan };
  }

  /** Who could step in against this player. A big who dropped off a screen is already waiting there. */
  helpers(p: Player, screen?: Screen): Helper[] {
    const seat = this.seats.get(p.id)!;
    const all = seat.helpers ??= possibleHelpers(this, p);
    if (!screen?.live || screen.coverage !== 'drop') return all;
    return all.map((h) => (h.left.id === screen.screener.id ? { ...h, weight: h.weight * TOUCH_DROP_HELPER_MULT } : h));
  }

  /** The one most likely to step in, for planning. */
  likelyHelper(p: Player, screen?: Screen): Helper | undefined {
    return this.helpers(p, screen).reduce<Helper | undefined>((best, h) => (best && best.weight >= h.weight ? best : h), undefined);
  }

  fatigue(p: Player): number {
    return this.state.fatigue.get(p.id) ?? 0;
  }

  rating(p: Player, key: keyof Player['ratings']): number {
    return getEffectiveRating(p.ratings[key], this.fatigue(p));
  }

  /** How suited this player is to bring the ball up, against the best of the five: 1 for the best. */
  bringUpFit(p: Player): number {
    return bringUpWeight(p) / Math.max(...this.input.offPlayers.map(bringUpWeight));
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

  /** Who contests this shot. */
  contester(p: Player, shot: Shot): Player {
    return shot.help?.kind === 'help' ? shot.help.defender : this.defenderOf(p);
  }

  shotContext(p: Player, shot: Shot): ShotContext & Required<Pick<ShotContext, 'contestOdds'>> {
    const { pressure, offMomentum, coastMod } = this.input;
    const spacing = this.spacing(p);
    const defender = this.contester(p, shot);
    const crowd = shot.look.action === 'putback';
    const how: Contester = crowd ? 'crowd' : shot.help === undefined ? 'own' : shot.help.kind === 'help' ? 'helper' : 'doubled';
    const pressureBonus = pressure.contestBonus - SPACING_OPENNESS_COEF * spacing;
    return {
      pressureBonus,
      foulMult: pressure.foulMult * (crowd ? TOUCH_PUTBACK_FOUL_MULT : 1),
      momentum: offMomentum,
      contestOdds: contestOdds({
        offDribble: shot.look.offDribble,
        advantage: shot.advantage,
        // A look handed over by a pass is only clean on a spaced floor.
        spacingFactor: shot.passed
          ? Math.max(SPACING_ADVANTAGE_MIN, Math.min(SPACING_ADVANTAGE_MAX, 1 + SPACING_ADVANTAGE_COEF * spacing)) : 1,
        contester: how,
        shotClock: shot.shotClock,
        skill: ((this.rating(defender, 'defensiveIQ') + this.rating(defender, 'athleticism')) / 2 - 40) / 40,
        pressureBonus,
      }),
      rushPenalty: shot.shotClock < SHOT_CLOCK_PRESSURE_THRESHOLD ? SHOT_CLOCK_RUSH_PENALTY : 0,
      effortMod: coastMod,
    };
  }

  /** Expected points of a shot, over the zones it can come from. */
  shotValue(p: Player, shot: Shot): number {
    const seat = this.seats.get(p.id)!;
    // 0 for their own defender, 1-5 for a helper by lineup place, 6 for a double.
    const who = shot.help === undefined ? 0 : shot.help.kind === 'double' ? 6 : 1 + this.input.defPlayers.indexOf(shot.help.defender);
    const key = (((shot.look.index * 3 + ADVANTAGE_INDEX[shot.advantage]) * 2 + (shot.passed ? 1 : 0)) * 3 + lateStage(shot.shotClock)) * 7 + who;
    let value = seat.values.get(key);
    if (value === undefined) seat.values.set(key, value = this.workOutShot(p, shot));
    return value;
  }

  private workOutShot(p: Player, shot: Shot): number {
    const { zones, weights } = this.zones(p, shot.look);
    const context = this.shotContext(p, shot);
    const defender = this.contester(p, shot);
    const fatigue = this.fatigue(p);
    const defenderFatigue = this.fatigue(defender);
    // The real odds of keeping the ball. Off the rim it comes with a new clock; after a block the old one runs on.
    const blocked = this.secondChance(p, shot, 'blocked') * continueValue(CLOCK_AFTER_BLOCK[lateStage(shot.shotClock)]);
    const newClock = continueValue(OFFENSE_KEEPS_BALL_SHOT_CLOCK);
    let total = 0;
    let value = 0;
    for (let i = 0; i < zones.length; i++) {
      total += weights[i];
      value += weights[i] * expectedShotPoints(
        p, fatigue, defender, defenderFatigue, zones[i], this.form(p), context,
        { miss: this.secondChance(p, shot, missKind(zones[i], false)) * newClock, block: blocked });
    }
    return value / total;
  }
}
