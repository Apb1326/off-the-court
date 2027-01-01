import { Player } from '@/models/player';
import { BallLocation, PassKind, PlayByPlayEvent, PossessionOutcome, PlayType, ShotZone } from '@/models/game';
import { SeededRNG } from '@/lib/rng';
import { ClockState } from './clock';

/**
 * Where a possession picks up after an offensive rebound or a non-penalty foul,
 * or where the next one starts after a steal or a defensive rebound. Ignored once
 * possessionNumber moves on.
 */
export interface TouchCarry {
  possessionNumber: number;
  /** Where the next touch starts. */
  start: BallLocation;
  /** Who starts with the ball; unset means choose one. */
  handlerId?: string;
  /** Set when the ball was just won live, so a break can start from there: true from deep in the paint. */
  far?: boolean;
}

export interface Coverage {
  possessionNumber: number;
  men: Map<string, string>;
  doubleDecided: boolean;
  /** The possession began as a break, whatever it has become since. */
  beganAsBreak: boolean;
  /** Game clock when each player, on either team, was last in the paint. */
  inside: Map<string, number>;
  /** Game clock when each defender last left their man to help. */
  helped: Map<string, number>;
}

export interface GameState {
  clock: ClockState;
  possessionTeamId: string;
  homeTeamId: string;
  awayTeamId: string;
  homeLineup: string[];
  awayLineup: string[];
  homeScore: number;
  awayScore: number;
  fatigue: Map<string, number>;
  fouls: Map<string, number>;
  shootingForm: Map<string, number>; // per-game hot/cold shooting modifier
  teamFouls: { home: number[]; away: number[] }; // per-quarter fouls
  playByPlay: PlayByPlayEvent[];
  possessionNumber: number; // advanced by the game loop
  stepNumber: number;       // last step written; assigned only in appendEvent
  rng: SeededRNG;           // this possession's own stream; replaced by the game loop
  touch?: TouchCarry;
  /** Player id -> the defender guarding them, both teams. Holds until one of the two leaves the floor. */
  matchups: Map<string, string>;
  /**
   * Who guards whom during this possession: the plan above, plus any switch made
   * since. Reset when the possession changes.
   */
  coverage?: Coverage;
  previousPossessionTurnover: boolean;
  previousPossessionLongRebound: boolean;
  /** The other team rebounded a missed free throw, with everyone lined up: a break is possible but rare. */
  previousPossessionFreeThrowRebound: boolean;
  /**
   * A foul called while a miss was in the air. The next call tells it before
   * anything else, with no time passing, and nobody is substituted until then.
   */
  looseBallFoul?: { fouler: Player; fouled: Player };
  /**
   * Set by the game loop, which knows the bench: if this foul was the player's
   * sixth and someone can come on, swap them now and return the replacement.
   */
  replaceFouledOut?: (state: GameState, foulerId: string) => Player | undefined;
  homeMomentum: number; // live hot/cold swing, decays each possession
  awayMomentum: number;
  /**
   * Optional diagnostic hook: how each shot came about, for each resolved shot.
   * Read-only — consumes no randomness, never persisted, never read by a
   * simulation decision path. Wired from the GameDiagObserver in index.ts.
   */
  diagShot?: (info: {
    initialPlayType: PlayType;
    terminalPlayType: PlayType;
    passCount: number;
    initialDoubled: boolean;
    advantageCashed: boolean;
    zone: ShotZone;
    made: boolean;
    assisted: boolean;
    emittedPlayType: PlayType;
    /** The exact explainShotZoneSelection inputs for this shot (shooter = finisher,
     * play type = terminalPlayType), so read-only diagnostics can reproduce
     * the zone-weight stages offline (S2c2-R decomposition). */
    shooterId: string;
    zoneThreePointBias: number;
    zoneRimDeterrence: number;
    zoneSpacing: number;
  }) => void;
  /** One call per decision: what the handler believed and did. */
  diagDecision?: (info: {
    possessionNumber: number;
    handlerId: string;
    shotClock: number;
    /** Points the handler expects from playing on, including any advantage. */
    continueValue: number;
    /** Where in the play-by-play this decision's event will go. */
    eventIndex: number;
    /** Who guards whom at this moment, attacker to defender. A copy. */
    guarding: ReadonlyMap<string, string>;
    action: 'shoot' | 'drive' | 'pass' | 'hold' | 'screen' | 'post';
    passKind?: PassKind;
  }) => void;
  /** The safety cap on decisions was reached, which is a bug. */
  diagDecisionCap?: () => void;
  diagInitialSelection?: (info: Parameters<NonNullable<import('./index').GameDiagObserver['onInitialSelection']>>[0]) => void;
  diagPrimarySelection?: (info: Parameters<NonNullable<import('./index').GameDiagObserver['onPrimarySelection']>>[0]) => void;
}

export interface PossessionResult {
  state: GameState;
  switchPossession: boolean;
  isDeadBall: boolean;
}

/** The same possession goes on, starting from here. */
export function carryPossession(state: GameState, start: BallLocation, handlerId?: string): void {
  state.touch = { possessionNumber: state.possessionNumber, start, handlerId };
}

/** The other team has just won a live ball: where a break of theirs would start, and who has it. */
export function winBall(state: GameState, winnerId: string, lostAt: BallLocation): void {
  state.touch = {
    possessionNumber: state.possessionNumber + 1, handlerId: winnerId, far: lostAt === 'paint',
    // One team's backcourt is the other's front court.
    start: lostAt === 'backcourt' ? 'perimeter' : 'backcourt',
  };
}

// --- Writing events ---------------------------------------------------------

export function createEvent(
  state: GameState,
  clock: ClockState,
  playType: PlayType,
  primaryPlayer: Player,
  outcome: PossessionOutcome,
  description: string,
): PlayByPlayEvent {
  return {
    possessionNumber: state.possessionNumber,
    stepNumber: 0, // assigned by appendEvent
    quarter: clock.quarter,
    gameClock: Math.max(0, clock.gameClock),
    shotClock: Math.max(0, clock.shotClock),
    possessionTeamId: state.possessionTeamId,
    type: playType,
    primaryPlayerId: primaryPlayer.id,
    outcome,
    homeScore: state.homeScore,
    awayScore: state.awayScore,
    description,
  };
}

// The only place an event enters the stream, so every one gets a step number.
export function appendEvent(state: GameState, event: PlayByPlayEvent): void {
  event.stepNumber = ++state.stepNumber;
  state.playByPlay.push(event);
}

export function updateState(state: GameState, clock: ClockState, event: PlayByPlayEvent): GameState {
  // Fatigue is mutated in place by the main game loop, so the shared map carries
  // through unchanged — no per-event copy needed. The play-by-play is only ever
  // read forward (and discarded with its predecessor state each possession), so
  // append in place instead of rebuilding the array every event (was O(n^2) over
  // a game).
  appendEvent(state, event);
  return { ...state, clock };
}

export function addScore(state: GameState, isHome: boolean, points: number): void {
  if (isHome) {
    state.homeScore += points;
  } else {
    state.awayScore += points;
  }
  // Update the last event's scores
  const lastEvent = state.playByPlay[state.playByPlay.length - 1];
  if (lastEvent) {
    lastEvent.homeScore = state.homeScore;
    lastEvent.awayScore = state.awayScore;
  }
}

export function addTeamFoul(state: GameState, isHome: boolean, quarter: number): void {
  const idx = Math.min(quarter - 1, 3);
  if (isHome) {
    state.teamFouls.home[idx] = (state.teamFouls.home[idx] ?? 0) + 1;
  } else {
    state.teamFouls.away[idx] = (state.teamFouls.away[idx] ?? 0) + 1;
  }
}

// Stat tracking stubs - these modify the stats accumulator in the main game loop
export function addShotStats(_state: GameState, _playerId: string, _zone: ShotZone, _made: boolean, _assisted: boolean): void {}
export function addBlockStat(_state: GameState, _playerId: string): void {}
export function addReboundStat(_state: GameState, _playerId: string, _type: 'offensive' | 'defensive'): void {}
export function addTurnoverStats(_state: GameState, _playerId: string, _stealById?: string): void {}
export function addFoulStat(_state: GameState, _playerId: string): void {}
export function addFreeThrowStats(_state: GameState, _playerId: string, _made: number, _attempted: number): void {}
export function addAssistStat(_state: GameState, _playerId: string): void {}

export function describeShotZone(zone: ShotZone, style?: PlayByPlayEvent['shotStyle']): string {
  if (zone === 'short_midrange' && style === 'paint') return 'short shot in the paint';
  switch (zone) {
    case 'rim': return 'layup at the rim';
    case 'short_midrange': return 'short mid-range jumper';
    case 'long_midrange': return 'long mid-range jumper';
    case 'corner_three': return 'corner three';
    case 'above_break_three': return 'three-pointer';
    case 'deep_three': return 'deep three-pointer';
  }
}
