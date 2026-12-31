export interface Game {
  id: string;
  seasonId: string;
  homeTeamId: string;
  awayTeamId: string;
  date: string;

  result?: GameResult;
  boxScore?: BoxScore;
  playByPlay?: PlayByPlayEvent[];
}

export interface GameResult {
  homeScore: number;
  awayScore: number;
  overtimePeriods: number;
  winnerId: string;
}

export interface BoxScore {
  homeTeam: TeamBoxScore;
  awayTeam: TeamBoxScore;
}

export interface TeamBoxScore {
  teamId: string;
  players: PlayerBoxLine[];
  totals: StatLine;
}

export interface PlayerBoxLine {
  playerId: string;
  starter: boolean;
  minutes: number;
  stats: StatLine;
}

export interface StatLine {
  points: number;
  fieldGoalsMade: number;
  fieldGoalsAttempted: number;
  threePointersMade: number;
  threePointersAttempted: number;
  freeThrowsMade: number;
  freeThrowsAttempted: number;
  offensiveRebounds: number;
  defensiveRebounds: number;
  rebounds: number;
  assists: number;
  steals: number;
  blocks: number;
  turnovers: number;
  personalFouls: number;
  plusMinus: number;

  // Advanced (computed post-game)
  trueShootingPct?: number;
  effectiveFieldGoalPct?: number;
  usageRate?: number;
  offensiveRating?: number;
  defensiveRating?: number;
  gameScore?: number;
}

export type PlayType =
  | 'isolation'
  | 'pick_and_roll'
  | 'post_up'
  | 'spot_up'
  | 'transition'
  | 'cut'
  | 'off_screen'
  | 'handoff'
  | 'putback';

export type ShotZone =
  | 'rim'
  | 'short_midrange'
  | 'long_midrange'
  | 'corner_three'
  | 'above_break_three'
  | 'deep_three';

export type PossessionOutcome =
  | 'made_shot'
  | 'missed_shot'
  | 'turnover'
  | 'foul'
  | 'and_one'
  | 'end_of_period'
  | 'pass'   // a completed pass; never ends a possession
  | 'hold'   // the handler keeps the ball while time runs; never ends a possession
  | 'drive'  // an attack off the dribble; never ends a possession
  | 'screen' // a teammate screens for the handler; never ends a possession
  | 'post';  // backing a defender down; never ends a possession

/** How the defense plays an on-ball screen: the big drops back, the two trade men, or both go to the ball. */
export type ScreenCoverage = 'drop' | 'switch' | 'trap';

/** A pass that is more than a pass: what the receiver was doing to get it. */
export type PassKind = 'roll' | 'pop' | 'handoff' | 'off_screen' | 'cut' | 'post';

export type TurnoverType =
  | 'steal'
  | 'bad_pass'
  | 'travel'
  | 'offensive_foul'
  | 'out_of_bounds'
  | 'shot_clock_violation';

/** What took the ball: a pass picked off, or a strip of the ball handler. */
export type StealCause = 'bad_pass' | 'lost_ball';

/** Where the ball is. A coarse label, not a coordinate. */
export type BallLocation = 'backcourt' | 'perimeter' | 'paint';

/** How far the defense is behind: level, half a step late, or beaten. */
export type Advantage = 'none' | 'half' | 'beaten';

/** How close the defender is at release: 6+ feet, 4-6, 2-4 and 0-2 in NBA tracking terms. */
export type ContestLevel = 'open' | 'lightly_contested' | 'contested' | 'heavily_contested';

export interface PlayByPlayEvent {
  /**
   * Goes up when the ball changes teams or a new period starts. An offensive
   * rebound or a non-penalty foul keeps the same possession.
   */
  possessionNumber: number;
  /** 1-based order of this event within its possession. */
  stepNumber: number;

  quarter: number;
  gameClock: number; // seconds remaining in quarter
  shotClock: number;
  possessionTeamId: string;

  type: PlayType;
  primaryPlayerId: string;
  secondaryPlayerId?: string;
  assistPlayerId?: string;
  /** Pass events only: who caught it. The passer is primaryPlayerId. */
  receiverPlayerId?: string;

  outcome: PossessionOutcome;
  shotZone?: ShotZone;
  shotMade?: boolean;
  points?: number;

  /** On a missed shot, or on the event that holds free throws whose last one missed. No player on a team rebound. */
  reboundPlayerId?: string;
  reboundType?: 'offensive' | 'defensive';

  foulPlayerId?: string;
  freeThrowsMade?: number;
  freeThrowsAttempted?: number;

  turnoverType?: TurnoverType;
  stealPlayerId?: string;
  /** Set exactly when stealPlayerId is. */
  stealCause?: StealCause;
  blockPlayerId?: string;

  // Half-court touches only (S4.3). Transition events leave these unset.
  /** Where the ball is when the action ends; on a pass, where it was caught. */
  ballLocation?: BallLocation;
  /** Seconds the player had held the ball when the action ended; on a pass, at release. */
  secondsHeld?: number;
  /** Dribbles in this touch so far. */
  dribbles?: number;
  /** The advantage once the action ends; on a shot, at release. */
  advantage?: Advantage;
  /** Shots only: a jump shot, or a finish or floater in the paint. */
  shotStyle?: 'jumper' | 'paint';
  /** Turnovers only: the ball was lost while driving. */
  duringDrive?: true;
  /** Shots only: how close the defender was at release. */
  contest?: ContestLevel;
  /** The second defender in the play: helping, doubling, or stealing it from the lane. */
  helpPlayerId?: string;
  /** Whose defender left to help or double. */
  openPlayerId?: string;
  /** Two defenders are on the ball. */
  doubleTeam?: true;
  /** Away from the ball: a foul on primaryPlayerId, or an illegal screen by them. */
  offBall?: true;
  /** Screens, and passes caught off one: who set it. */
  screenerPlayerId?: string;
  /** Screens, and handoffs the defense switched: how it was played. */
  screenCoverage?: ScreenCoverage;
  /** Passes only: a roll, pop, handoff, cut, post entry, or a catch off an off-ball screen. */
  passKind?: PassKind;
  /** Pick-and-roll plays only: ended by the handler or by the screener. */
  playRole?: 'handler' | 'roll_man';
  /** Fouls only: in the scramble for the last miss. The rebound was a team rebound for this team. */
  looseBall?: true;
  /** Ends a play that belongs to no play type, so counts of play types leave it out. */
  miscPlay?: true;

  homeScore: number;
  awayScore: number;

  description: string;
}

export function emptyStatLine(): StatLine {
  return {
    points: 0,
    fieldGoalsMade: 0,
    fieldGoalsAttempted: 0,
    threePointersMade: 0,
    threePointersAttempted: 0,
    freeThrowsMade: 0,
    freeThrowsAttempted: 0,
    offensiveRebounds: 0,
    defensiveRebounds: 0,
    rebounds: 0,
    assists: 0,
    steals: 0,
    blocks: 0,
    turnovers: 0,
    personalFouls: 0,
    plusMinus: 0,
  };
}
