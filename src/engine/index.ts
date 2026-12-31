import { Player, Position } from '@/models/player';
import { Team } from '@/models/team';
import { Game, GameResult, BoxScore, PlayByPlayEvent, ShotZone, PlayType } from '@/models/game';
import { SeededRNG, possessionSeed } from '@/lib/rng';
import { ClockState, initClock, isEndOfPeriod, nextPeriod, isRegulationOver, resetShotClock } from './clock';
import { accumulateFatigue, recoverFatigue } from './fatigue';
import { GameState, simulatePossession } from './possession';
import { PlayTypeSelectionFactor } from './play-types';
import { SubstitutionAction, checkSubstitutions, findBestReplacement } from './substitution';
import { StatsAccumulator } from './stats-accumulator';
import { MAX_FOULS, POINTS_BY_ZONE } from './constants';

// ---------------------------------------------------------------------------
// Diagnostic observer — OPTIONAL and disabled by default. Read-only: consumes
// NO randomness, never mutates state, and adds nothing to the persisted
// play-by-play or the returned game result, so simulation output is
// byte-identical with or without it (covered by scripts/test-determinism.ts
// and the profile repeat-run byte comparison). Consumed by
// scripts/diagnose-margin.ts and scripts/diagnose-assists.ts (S1-Rb
// calibration instruments, reusable for the S2/S3 assisted-definition work).
// Never wire this into a simulation decision path.
export interface GameDiagObserver {
  /** Per-game shooting-form draws, right after assignment (playerId -> form). */
  onForms?: (forms: ReadonlyMap<string, number>) => void;
  /** After every possession: live momentum values (home, away). */
  onPossession?: (homeMomentum: number, awayMomentum: number) => void;
  /**
   * On every dead-ball substitution opportunity: quarter, game clock (sec),
   * current absolute margin, and how many substitutions this dead ball moved a
   * rotation starter to the bench (garbage-time-style pulls).
   */
  onDeadBall?: (quarter: number, gameClock: number, margin: number, starterOutSubs: number) => void;
  /** How every resolved shot came about (see GameState.diagShot). */
  onShot?: NonNullable<GameState['diagShot']>;
  /** Initial play-type decision, before the shot-clock and primary-player stages. */
  onInitialSelection?: (info: {
    initialPlayType: PlayType;
    ballHandlerId: string;
    isTransitionOpportunity: boolean;
    previousPossessionWasTurnover: boolean;
    previousPossessionWasLongRebound: boolean;
    previousPossessionWasFreeThrowRebound: boolean;
    transitionChance: number;
    breakdown: ReadonlyArray<PlayTypeSelectionFactor>;
  }) => void;
  /** Primary actor after selectPrimaryPlayer, before anyone has the ball. */
  onPrimarySelection?: (info: {
    initialPlayType: PlayType;
    primaryPlayerId: string;
    primaryPosition: Position;
  }) => void;
  /** Every half-court decision (see GameState.diagDecision). */
  onDecision?: NonNullable<GameState['diagDecision']>;
  /** The safety cap on decisions was reached: a bug. */
  onDecisionCap?: NonNullable<GameState['diagDecisionCap']>;
  /** Every emitted event in stream order, including passes and non-terminal fouls. */
  onEvent?: (event: Readonly<PlayByPlayEvent>) => void;
}

export interface SimulationResult {
  game: Game;
  result: GameResult;
  boxScore: BoxScore;
  playByPlay: PlayByPlayEvent[];
}

export function simulateGame(
  homeTeam: Team,
  awayTeam: Team,
  homePlayers: Player[],
  awayPlayers: Player[],
  gameId: string,
  seasonId: string,
  date: string,
  seed: number,
  // Optional forced mid-game exits: playerId -> elapsed game seconds at which the
  // player leaves and does not return (used for in-game injuries). Empty by
  // default, so callers that don't pass it (calibration, determinism) get the
  // exact same game as before.
  inGameExits: Map<string, number> = new Map(),
  // Optional read-only diagnostic observer — see GameDiagObserver above.
  diag?: GameDiagObserver,
): SimulationResult {
  // Setup only: form draws and the opening tip. Each possession has its own stream.
  const setupRng = new SeededRNG(seed);
  const stats = new StatsAccumulator();
  // Players removed from the game by a forced exit — never re-enter.
  const disabledPlayers = new Set<string>();

  const playerMap = new Map<string, Player>();
  for (const p of [...homePlayers, ...awayPlayers]) {
    playerMap.set(p.id, p);
  }

  // Initialize lineups
  const homeLineup = homeTeam.rotation.starters.slice() as string[];
  const awayLineup = awayTeam.rotation.starters.slice() as string[];

  const homeBench = homePlayers
    .filter((p) => !homeLineup.includes(p.id))
    .map((p) => p.id);
  const awayBench = awayPlayers
    .filter((p) => !awayLineup.includes(p.id))
    .map((p) => p.id);

  // Initialize stats
  for (const p of homePlayers) {
    stats.initPlayer(p.id, homeTeam.id, homeLineup.includes(p.id));
  }
  for (const p of awayPlayers) {
    stats.initPlayer(p.id, awayTeam.id, awayLineup.includes(p.id));
  }

  // Initialize fatigue and fouls
  const fatigue = new Map<string, number>();
  const fouls = new Map<string, number>();
  for (const p of [...homePlayers, ...awayPlayers]) {
    fatigue.set(p.id, 0);
    fouls.set(p.id, 0);
  }

  // Per-game shooting form: each player gets a "hot/cold" night drawn from a
  // normal distribution. The ~90 shot attempts per team already carry a lot of
  // binomial variance on their own, so this only needs a light touch — real NBA
  // team-scoring SD (~12 pts) is close to that shot-noise floor. Calibrated
  // against six decades of real games (see scripts/calibrate-history.ts): too
  // much form here produces unrealistic blowouts.
  // The home team gets a small constant edge (home-court advantage).
  const shootingForm = new Map<string, number>();
  const assignForm = (p: Player, homeEdge: number) => {
    const consistency = p.ratings.offensiveIQ / 80; // steadier players vary less
    const sd = 0.030 - consistency * 0.012; // ~0.018 (stars) to ~0.030 (role players)
    shootingForm.set(p.id, clampForm(setupRng.nextGaussian() * sd + homeEdge));
  };
  for (const p of homePlayers) assignForm(p, HOME_COURT_FORM_EDGE);
  for (const p of awayPlayers) assignForm(p, 0);
  diag?.onForms?.(shootingForm);

  // Record initial entry for plus/minus
  for (const id of [...homeLineup, ...awayLineup]) {
    stats.recordEntry(id, 0, 0);
  }

  // Track bench time for fatigue recovery
  const lastSubTime = new Map<string, number>();
  for (const id of [...homeBench, ...awayBench]) {
    lastSubTime.set(id, 0);
  }

  let gameState: GameState = {
    clock: initClock(),
    possessionTeamId: determineFirstPossession(homePlayers, awayPlayers, setupRng),
    homeTeamId: homeTeam.id,
    awayTeamId: awayTeam.id,
    homeLineup,
    awayLineup,
    homeScore: 0,
    awayScore: 0,
    fatigue,
    fouls,
    shootingForm,
    teamFouls: { home: [0, 0, 0, 0], away: [0, 0, 0, 0] },
    playByPlay: [],
    possessionNumber: 1,
    stepNumber: 0,
    rng: new SeededRNG(possessionSeed(seed, 1)),
    matchups: new Map(),
    previousPossessionTurnover: false,
    previousPossessionLongRebound: false,
    previousPossessionFreeThrowRebound: false,
    homeMomentum: 0,
    awayMomentum: 0,
    diagShot: diag?.onShot,
    diagInitialSelection: diag?.onInitialSelection,
    diagPrimarySelection: diag?.onPrimarySelection,
    diagDecision: diag?.onDecision,
    diagDecisionCap: diag?.onDecisionCap,
  };

  let totalGameSeconds = 0;
  let lastClockValue = gameState.clock.gameClock;

  /** Give everyone the time played since this last ran: minutes and tiredness on the floor, rest on the bench. */
  const creditTime = (state: GameState) => {
    const elapsed = lastClockValue - state.clock.gameClock;
    lastClockValue = state.clock.gameClock;
    if (elapsed <= 0) return;
    totalGameSeconds += elapsed;

    // Add minutes to on-court players
    const minutesElapsed = elapsed / 60;
    for (const id of [...state.homeLineup, ...state.awayLineup]) {
      stats.addMinutes(id, minutesElapsed);
    }

    // Recover bench fatigue
    for (const id of [...homeBench, ...awayBench]) {
      const current = state.fatigue.get(id) ?? 0;
      state.fatigue.set(id, recoverFatigue(current, minutesElapsed));
    }

    // Accumulate on-court fatigue
    for (const id of [...state.homeLineup, ...state.awayLineup]) {
      const player = playerMap.get(id);
      if (player) {
        const current = state.fatigue.get(id) ?? 0;
        state.fatigue.set(id, accumulateFatigue(current, player));
      }
    }
  };

  // A sixth foul on a missed last free throw: the ball is live, so there is no
  // dead ball to wait for. The foul itself reaches the foul map below, once, with
  // the event that carries it.
  gameState.replaceFouledOut = (state, foulerId) => {
    if ((state.fouls.get(foulerId) ?? 0) + 1 < MAX_FOULS) return undefined;
    const isHomeFouler = state.homeLineup.includes(foulerId);
    const [team, lineup, bench] = isHomeFouler ? [homeTeam, state.homeLineup, homeBench] : [awayTeam, state.awayLineup, awayBench];
    const playerIn = findBestReplacement(foulerId, bench, playerMap, state.fatigue, state.fouls, team.rotation);
    if (!playerIn) return undefined;
    creditTime(state); // the time up to the whistle was the fouler's
    swapPlayers(state, lineup, bench, { playerOut: foulerId, playerIn }, stats);
    return playerMap.get(playerIn);
  };

  // Main game loop
  while (true) {
    // Simulate one possession
    const isHome = gameState.possessionTeamId === homeTeam.id;
    const offSystem = isHome ? homeTeam.offensiveSystem : awayTeam.offensiveSystem;
    const defSystem = isHome ? awayTeam.defensiveSystem : homeTeam.defensiveSystem;

    const firstNewEvent = gameState.playByPlay.length;
    const result = simulatePossession(gameState, playerMap, offSystem, defSystem);
    gameState = result.state;

    creditTime(gameState);

    // Process every event this call added: holds, drives and passes, then the
    // terminal event. Momentum decays each time it runs, so it moves once per call, off
    // the terminal event, before any stat is recorded.
    const { playByPlay } = gameState;
    if (playByPlay.length > firstNewEvent) {
      updateMomentum(gameState, isHome, playByPlay[playByPlay.length - 1]);
    }
    for (let i = firstNewEvent; i < playByPlay.length; i++) {
      const event = playByPlay[i];
      recordEventStats(stats, event);
      diag?.onEvent?.(event);
      // Mirror the foul into the live foul map so checkSubstitutions can foul a
      // player out. Box-score fouls are still derived from the event stream in
      // recordEventStats above; this is the in-game state, not a second stats
      // system. Keyed on foulPlayerId so every foul-bearing outcome (shooting,
      // and-one, intentional, penalty, non-shooting, offensive) counts exactly once: each
      // new event is visited once, and only terminal events carry a foul.
      if (event.foulPlayerId) {
        gameState.fouls.set(event.foulPlayerId, (gameState.fouls.get(event.foulPlayerId) ?? 0) + 1);
      }
    }

    diag?.onPossession?.(gameState.homeMomentum, gameState.awayMomentum);

    // Substitutions on dead balls. A loose-ball foul still to be told has to find
    // the same ten players, so the check waits for it.
    if (result.isDeadBall && !gameState.looseBallFoul) {
      const starterOutSubs = processSubstitutions(
        gameState, homeTeam, awayTeam, playerMap,
        homeBench, awayBench, stats, totalGameSeconds,
        inGameExits, disabledPlayers,
      );
      diag?.onDeadBall?.(
        gameState.clock.quarter,
        gameState.clock.gameClock,
        Math.abs(gameState.homeScore - gameState.awayScore),
        starterOutSubs,
      );
    }

    // An offensive rebound or a non-penalty foul continues the same possession.
    if (result.switchPossession || isEndOfPeriod(gameState.clock)) {
      gameState.possessionNumber++;
      gameState.stepNumber = 0;
      gameState.rng = new SeededRNG(possessionSeed(seed, gameState.possessionNumber));
    }

    // Switch possession and reset shot clock
    if (result.switchPossession) {
      gameState.possessionTeamId =
        gameState.possessionTeamId === homeTeam.id ? awayTeam.id : homeTeam.id;
      gameState.clock = resetShotClock(gameState.clock, true);
    }

    // Check end of period
    if (isEndOfPeriod(gameState.clock)) {
      // Record exit for plus/minus for all on-court players
      for (const id of [...gameState.homeLineup, ...gameState.awayLineup]) {
        stats.recordExit(id, gameState.homeScore, gameState.awayScore, homeTeam.id);
      }

      const next = nextPeriod(gameState.clock);
      if (!next) break;

      // Check if game is over (regulation or OT)
      if (isRegulationOver(next.quarter) && gameState.homeScore !== gameState.awayScore) {
        break;
      }

      // Start new period
      gameState.clock = next;
      lastClockValue = next.gameClock;
      gameState.previousPossessionTurnover = false;
      gameState.previousPossessionLongRebound = false;
      gameState.previousPossessionFreeThrowRebound = false;
      gameState.looseBallFoul = undefined;
      gameState.touch = undefined;

      // Reset team fouls for new quarter (regular quarters)
      if (next.quarter <= 4) {
        const idx = next.quarter - 1;
        gameState.teamFouls.home[idx] = 0;
        gameState.teamFouls.away[idx] = 0;
      }

      // Alternate possession each quarter
      gameState.possessionTeamId =
        next.quarter % 2 === 0 ? gameState.possessionTeamId :
        gameState.possessionTeamId === homeTeam.id ? awayTeam.id : homeTeam.id;

      // Record re-entry for plus/minus
      for (const id of [...gameState.homeLineup, ...gameState.awayLineup]) {
        stats.recordEntry(id, gameState.homeScore, gameState.awayScore);
      }
    }
  }

  // Build final results
  const overtimePeriods = Math.max(0, gameState.clock.quarter - 4);
  const gameResult: GameResult = {
    homeScore: gameState.homeScore,
    awayScore: gameState.awayScore,
    overtimePeriods,
    winnerId: gameState.homeScore > gameState.awayScore ? homeTeam.id : awayTeam.id,
  };

  const boxScore = stats.buildBoxScore(homeTeam.id, awayTeam.id);

  return {
    game: {
      id: gameId,
      seasonId,
      homeTeamId: homeTeam.id,
      awayTeamId: awayTeam.id,
      date,
      result: gameResult,
      boxScore,
      playByPlay: gameState.playByPlay,
    },
    result: gameResult,
    boxScore,
    playByPlay: gameState.playByPlay,
  };
}

// Home-court advantage, expressed as a small bump to the home team's shooting
// form. Tuned so the home team wins ~57-59% of games and outscores the road
// team by ~2.5-3 pts/game, matching the real 2010-2015 benchmark.
const HOME_COURT_FORM_EDGE = 0.018;

// Keep per-game form within a believable band (~±13%) so no single night turns
// a role player into an All-Star or vice versa.
function clampForm(form: number): number {
  return Math.max(-0.13, Math.min(0.13, form));
}

// Live momentum: a small, fast-decaying swing that builds when a team strings
// together scores and stops. Kept deliberately small — real team scoring is
// close to the shot-noise floor, so this adds feel without manufacturing runs.
const MOMENTUM_DECAY = 0.8;
const MOMENTUM_CAP = 0.02;

function updateMomentum(state: GameState, isHomeOffense: boolean, ev: PlayByPlayEvent): void {
  // Decay toward zero every possession.
  state.homeMomentum *= MOMENTUM_DECAY;
  state.awayMomentum *= MOMENTUM_DECAY;

  const offScored = ev.outcome === 'made_shot' || ev.outcome === 'and_one';
  const defStop = ev.outcome === 'turnover' ||
    (ev.outcome === 'missed_shot' && ev.reboundType === 'defensive');

  let offDelta = 0;
  let defDelta = 0;
  if (offScored) { offDelta = 0.006; defDelta = -0.003; }
  else if (defStop) { offDelta = -0.003; defDelta = 0.004; }

  const clamp = (v: number) => Math.max(-MOMENTUM_CAP, Math.min(MOMENTUM_CAP, v));
  if (isHomeOffense) {
    state.homeMomentum = clamp(state.homeMomentum + offDelta);
    state.awayMomentum = clamp(state.awayMomentum + defDelta);
  } else {
    state.awayMomentum = clamp(state.awayMomentum + offDelta);
    state.homeMomentum = clamp(state.homeMomentum + defDelta);
  }
}

function determineFirstPossession(
  homePlayers: Player[],
  awayPlayers: Player[],
  rng: SeededRNG,
): string {
  const homeCenter = homePlayers.find((p) => p.position === 'C') ?? homePlayers[0];
  const awayCenter = awayPlayers.find((p) => p.position === 'C') ?? awayPlayers[0];

  if (!homeCenter || !awayCenter) return homePlayers[0]?.teamId ?? 'home';

  const homeJump = homeCenter.ratings.athleticism + homeCenter.ratings.strength;
  const awayJump = awayCenter.ratings.athleticism + awayCenter.ratings.strength;
  const homeChance = homeJump / (homeJump + awayJump);

  return rng.nextBool(homeChance) ? homeCenter.teamId : awayCenter.teamId;
}

/** One player off, one on: the lineup, the bench and plus-minus together. */
function swapPlayers(state: GameState, lineup: string[], bench: string[], { playerOut, playerIn }: SubstitutionAction, stats: StatsAccumulator): void {
  stats.recordExit(playerOut, state.homeScore, state.awayScore, state.homeTeamId);
  const idx = lineup.indexOf(playerOut);
  if (idx < 0) return;
  lineup[idx] = playerIn;
  bench.push(playerOut);
  const benchIdx = bench.indexOf(playerIn);
  if (benchIdx >= 0) bench.splice(benchIdx, 1);
  stats.recordEntry(playerIn, state.homeScore, state.awayScore);
}

function processSubstitutions(
  state: GameState,
  homeTeam: Team,
  awayTeam: Team,
  playerMap: Map<string, Player>,
  homeBench: string[],
  awayBench: string[],
  stats: StatsAccumulator,
  gameSeconds: number,
  inGameExits: Map<string, number>,
  disabled: Set<string>,
  // Returns how many subs moved a rotation starter out (diagnostic observer).
): number {
  // Forced mid-game exits (injuries) first, so the player is gone before the
  // fatigue/foul rotation runs. Only does work when inGameExits is non-empty.
  if (inGameExits.size > 0) {
    forceExits(state, homeTeam, state.homeLineup, homeBench, playerMap, stats, gameSeconds, inGameExits, disabled);
    forceExits(state, awayTeam, state.awayLineup, awayBench, playerMap, stats, gameSeconds, inGameExits, disabled);
  }

  const margin = Math.abs(state.homeScore - state.awayScore);
  let starterOutSubs = 0; // reported to the diagnostic observer only

  // Home subs
  const homeSubs = checkSubstitutions(
    state.homeLineup, homeBench, playerMap,
    state.fatigue, state.fouls, homeTeam.rotation,
    state.clock.quarter, state.clock.gameClock, true, margin,
  );
  for (const sub of homeSubs) {
    if (homeTeam.rotation.starters.includes(sub.playerOut)) starterOutSubs++;
    swapPlayers(state, state.homeLineup, homeBench, sub, stats);
  }

  // Away subs
  const awaySubs = checkSubstitutions(
    state.awayLineup, awayBench, playerMap,
    state.fatigue, state.fouls, awayTeam.rotation,
    state.clock.quarter, state.clock.gameClock, true, margin,
  );
  for (const sub of awaySubs) {
    if (awayTeam.rotation.starters.includes(sub.playerOut)) starterOutSubs++;
    swapPlayers(state, state.awayLineup, awayBench, sub, stats);
  }

  return starterOutSubs;
}

// Pulls any player whose forced-exit time has passed. If they're on the floor,
// the best available bench player replaces them; either way they're added to
// `disabled` and removed from the rotation so they can't return this game.
function forceExits(
  state: GameState,
  team: Team,
  lineup: string[],
  bench: string[],
  playerMap: Map<string, Player>,
  stats: StatsAccumulator,
  gameSeconds: number,
  inGameExits: Map<string, number>,
  disabled: Set<string>,
): void {
  // Snapshot, since we mutate lineup/bench below.
  for (const id of [...lineup, ...bench]) {
    const exitAt = inGameExits.get(id);
    if (exitAt === undefined || disabled.has(id) || gameSeconds < exitAt) continue;

    disabled.add(id);
    const lineupIdx = lineup.indexOf(id);
    if (lineupIdx >= 0) {
      const candidates = bench.filter((b) => !disabled.has(b));
      const replacement = findBestReplacement(id, candidates, playerMap, state.fatigue, state.fouls, team.rotation);
      if (replacement) {
        stats.recordExit(id, state.homeScore, state.awayScore, state.homeTeamId);
        lineup[lineupIdx] = replacement;
        const benchIdx = bench.indexOf(replacement);
        if (benchIdx >= 0) bench.splice(benchIdx, 1);
        stats.recordEntry(replacement, state.homeScore, state.awayScore);
      } else if (lineup.length > 1) {
        stats.recordExit(id, state.homeScore, state.awayScore, state.homeTeamId);
        lineup.splice(lineupIdx, 1); // no one available — team plays a man down (rare)
      }
      // With no replacement and only one player left, retain that final player
      // as an emergency continuity fallback. An empty lineup cannot advance a
      // possession clock and would hang the game loop; the engine has no
      // forfeit model. `disabled` prevents reprocessing or later re-entry.
    } else {
      // On the bench at exit time: just make them unavailable.
      const benchIdx = bench.indexOf(id);
      if (benchIdx >= 0) bench.splice(benchIdx, 1);
    }
  }
}

function recordEventStats(stats: StatsAccumulator, event: PlayByPlayEvent): void {
  switch (event.outcome) {
    case 'made_shot':
    case 'and_one':
      if (event.shotZone) {
        stats.recordMadeShot(event.primaryPlayerId, event.shotZone);
      }
      if (event.assistPlayerId) {
        stats.recordAssist(event.assistPlayerId);
      }
      if (event.foulPlayerId) {
        stats.recordFoul(event.foulPlayerId);
      }
      if (event.freeThrowsAttempted) {
        stats.recordFreeThrows(event.primaryPlayerId, event.freeThrowsMade ?? 0, event.freeThrowsAttempted);
      }
      break; // a rebound of the free throw is recorded below

    case 'missed_shot':
      if (event.shotZone) {
        stats.recordMissedShot(event.primaryPlayerId, event.shotZone);
      }
      if (event.blockPlayerId) {
        stats.recordBlock(event.blockPlayerId);
      }
      break;

    case 'turnover':
      stats.recordTurnover(event.primaryPlayerId);
      if (event.stealPlayerId) {
        stats.recordSteal(event.stealPlayerId);
      }
      if (event.foulPlayerId) { // an offensive foul, on the player who lost the ball
        stats.recordFoul(event.foulPlayerId);
      }
      break;

    case 'foul':
      if (event.foulPlayerId) {
        stats.recordFoul(event.foulPlayerId);
      }
      if (event.freeThrowsAttempted) {
        stats.recordFreeThrows(event.primaryPlayerId, event.freeThrowsMade ?? 0, event.freeThrowsAttempted);
      }
      break;

    // Nothing to record: assists are credited on the make, not on the pass.
    case 'pass':
    case 'hold':
    case 'drive':
    case 'screen':
    case 'post':
    case 'end_of_period':
      break;
  }

  // Off a missed shot, or off a missed last free throw on any event that holds the trip.
  if (event.reboundPlayerId && event.reboundType) {
    stats.recordRebound(event.reboundPlayerId, event.reboundType);
  }
}
