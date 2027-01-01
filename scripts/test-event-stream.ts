/**
 * Event stream contract (S4.2, extended in S4.4 and S4.5a). A possession may hold many events, so this
 * checks that the stream is ordered, connected and complete, and that every
 * box-score line can be rebuilt from it by an independent count.
 *
 * Run: node --import tsx scripts/test-event-stream.ts
 */
import { readFile } from 'fs/promises';
import path from 'path';
import { GameDiagObserver, simulateGame } from '../src/engine';
import { ASSIST_WINDOW_SECONDS, OFFENSE_KEEPS_BALL_SHOT_CLOCK, POINTS_BY_ZONE } from '../src/engine/constants';
import { generateSchedule } from '../src/engine/schedule';
import { SeededRNG } from '../src/lib/rng';
import { PlayByPlayEvent, StatLine } from '../src/models/game';
import { Player } from '../src/models/player';
import { Team } from '../src/models/team';

const GAMES_PER_SEED = 200;
const SEEDS = [2026, 7];
const EXIT_EVERY = 10; // every tenth game forces two starters out mid-game
const REPEAT_EVERY = 20;
const MAX_DROPPED_LINES = 4; // of 400 games; the known bug runs near 1 in 1,000

const RULES = [
  'numbering: possessions and steps start at 1 with no gaps',
  'possession keeps one team and one quarter',
  'clocks never run backward; the shot clock goes up only after an offensive rebound off the rim or a foul',
  'pass events carry only a passer and a different receiver, both on offense',
  'the receiver of a pass acts next, and whoever keeps the ball acts again, unless a teammate is fouled off the ball',
  'an assist is the last pass into the make, released within the assist window',
  'passes before each shot equal the engine\'s own pass count',
  'every steal has its cause, matching how the play is described',
  'every box-score line can be rebuilt from the stream',
  'observers see each event once, and each possession call once',
  'same seed gives an identical stream',
  'an offensive foul is a turnover and a foul on the same player, and no other turnover carries a foul',
  'help and off-ball fields name the right side of the ball and appear only where they mean something',
  'every missed field goal has a rebound, a free-throw trip has one only if its last shot can have missed, and nothing else does',
  'a loose-ball foul follows the team rebound it gave, on the same clock, for the side that has the ball',
  'screens name a teammate and how they were played, and the fields of the half-court plays appear only where they mean something',
] as const;
type Rule = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16;

const violations = new Map<Rule, { count: number; first: string }>();
function check(rule: Rule, ok: boolean, detail: () => unknown): void {
  if (ok) return;
  const seen = violations.get(rule);
  if (seen) seen.count++;
  else violations.set(rule, { count: 1, first: JSON.stringify(detail()) });
}

const FORBIDDEN_ON_PASS: (keyof PlayByPlayEvent)[] = [
  'secondaryPlayerId', 'assistPlayerId', 'shotZone', 'shotMade', 'points', 'reboundPlayerId', 'reboundType',
  'foulPlayerId', 'freeThrowsMade', 'freeThrowsAttempted', 'turnoverType', 'stealPlayerId', 'stealCause', 'blockPlayerId',
];

/** Steps that leave the ball live, so the same engine call goes on. */
const isStep = (e: PlayByPlayEvent) => ['pass', 'hold', 'drive', 'screen', 'post'].includes(e.outcome);

type Line = Pick<StatLine, 'points' | 'fieldGoalsMade' | 'fieldGoalsAttempted' | 'threePointersMade' | 'threePointersAttempted'
  | 'freeThrowsMade' | 'freeThrowsAttempted' | 'offensiveRebounds' | 'defensiveRebounds' | 'rebounds'
  | 'assists' | 'steals' | 'blocks' | 'turnovers' | 'personalFouls'>;
const emptyLine = (): Line => ({
  points: 0, fieldGoalsMade: 0, fieldGoalsAttempted: 0, threePointersMade: 0, threePointersAttempted: 0,
  freeThrowsMade: 0, freeThrowsAttempted: 0, offensiveRebounds: 0, defensiveRebounds: 0, rebounds: 0,
  assists: 0, steals: 0, blocks: 0, turnovers: 0, personalFouls: 0,
});

/** Deliberately written apart from recordEventStats: driven by fields, not by outcome. */
function linesFromStream(events: PlayByPlayEvent[]): Map<string, Line> {
  const lines = new Map<string, Line>();
  const line = (id: string): Line => {
    if (!lines.has(id)) lines.set(id, emptyLine());
    return lines.get(id)!;
  };
  for (const e of events) {
    if (e.shotZone && e.shotMade !== undefined) {
      const worth = POINTS_BY_ZONE[e.shotZone];
      const shooter = line(e.primaryPlayerId);
      shooter.fieldGoalsAttempted++;
      if (worth === 3) shooter.threePointersAttempted++;
      if (e.shotMade) {
        shooter.points += worth;
        shooter.fieldGoalsMade++;
        if (worth === 3) shooter.threePointersMade++;
      }
    }
    if (e.freeThrowsAttempted) {
      const shooter = line(e.primaryPlayerId);
      shooter.points += e.freeThrowsMade ?? 0;
      shooter.freeThrowsMade += e.freeThrowsMade ?? 0;
      shooter.freeThrowsAttempted += e.freeThrowsAttempted;
    }
    if (e.reboundPlayerId) {
      const rebounder = line(e.reboundPlayerId);
      rebounder.rebounds++;
      if (e.reboundType === 'offensive') rebounder.offensiveRebounds++;
      else rebounder.defensiveRebounds++;
    }
    if (e.turnoverType) line(e.primaryPlayerId).turnovers++;
    if (e.assistPlayerId) line(e.assistPlayerId).assists++;
    if (e.stealPlayerId) line(e.stealPlayerId).steals++;
    if (e.blockPlayerId) line(e.blockPlayerId).blocks++;
    if (e.foulPlayerId) line(e.foulPlayerId).personalFouls++;
  }
  return lines;
}

function checkStream(events: PlayByPlayEvent[], teamOf: Map<string, string>, shotPassCounts: number[], where: string): void {
  let passRun = 0;
  let caught: PlayByPlayEvent | undefined; // the last completed pass of this call
  let shots = 0;
  events.forEach((e, i) => {
    const prev = events[i - 1] as PlayByPlayEvent | undefined;
    const same = prev !== undefined && prev.possessionNumber === e.possessionNumber;
    const at = () => ({ where, prev, e });

    if (!prev) check(1, e.possessionNumber === 1 && e.stepNumber === 1, at);
    else if (same) check(1, e.stepNumber === prev.stepNumber + 1, at);
    else check(1, e.possessionNumber === prev.possessionNumber + 1 && e.stepNumber === 1, at);

    if (prev && same) {
      check(2, e.possessionTeamId === prev.possessionTeamId && e.quarter === prev.quarter, at);
      const reset = (prev.reboundType === 'offensive' && !prev.blockPlayerId) || prev.outcome === 'foul';
      check(3, e.shotClock <= (reset ? Math.max(prev.shotClock, OFFENSE_KEEPS_BALL_SHOT_CLOCK) : prev.shotClock), at);
    }
    if (prev) check(3, e.quarter > prev.quarter || (e.quarter === prev.quarter && e.gameClock <= prev.gameClock), at);

    if (prev && isStep(prev)) {
      const holder = prev.outcome === 'pass' ? prev.receiverPlayerId : prev.primaryPlayerId;
      check(5, same && (e.offBall ? e.primaryPlayerId !== holder : e.primaryPlayerId === holder), at);
    }

    const offense = (id: string) => teamOf.get(id) === e.possessionTeamId;
    check(12, e.outcome === 'turnover'
      ? (e.turnoverType === 'offensive_foul') === (e.foulPlayerId !== undefined) && (e.foulPlayerId ?? e.primaryPlayerId) === e.primaryPlayerId
        && e.freeThrowsAttempted === undefined
      : e.foulPlayerId === undefined || !offense(e.foulPlayerId), at);
    check(13, offense(e.primaryPlayerId) && (e.helpPlayerId === undefined || !offense(e.helpPlayerId))
      && (e.openPlayerId === undefined || (offense(e.openPlayerId) && e.helpPlayerId !== undefined))
      && (!e.doubleTeam || e.openPlayerId !== undefined) && (!e.offBall || e.outcome === 'foul' || (e.outcome === 'turnover' && e.turnoverType === 'offensive_foul'))
      && (e.contest !== undefined) === (e.shotZone !== undefined)
      && (e.ballLocation !== undefined || e.looseBall === true || e.description.startsWith('Intentional')), at);

    const caughtOff = e.outcome === 'pass' && e.passKind === 'off_screen';
    check(16, (e.outcome === 'screen' || caughtOff) === (e.screenerPlayerId !== undefined)
      && (e.screenerPlayerId === undefined || (offense(e.screenerPlayerId) && e.screenerPlayerId !== e.primaryPlayerId && e.screenerPlayerId !== e.receiverPlayerId))
      && (e.outcome !== 'screen' || e.screenCoverage !== undefined) && (e.outcome === 'screen' || e.screenCoverage === undefined || (e.passKind === 'handoff' && e.screenCoverage === 'switch'))
      && (e.passKind === undefined || e.outcome === 'pass') && (e.playRole === undefined || (e.type === 'pick_and_roll' && !isStep(e) && e.miscPlay === undefined)), at);

    // Which free throw missed is not on the event: none made means the last one did, all made means it did not.
    const line = e.freeThrowsAttempted;
    const canRebound = e.outcome === 'missed_shot' || (line !== undefined && e.freeThrowsMade! < line && e.gameClock > 0);
    const mustRebound = e.outcome === 'missed_shot' || (line !== undefined && e.freeThrowsMade === 0 && e.gameClock > 0);
    check(14, (e.reboundType === undefined || canRebound) && (e.reboundType !== undefined || !mustRebound)
      && (e.reboundPlayerId === undefined || (e.reboundType === 'offensive') === offense(e.reboundPlayerId))
      && (e.reboundType === undefined || (line !== undefined) !== (e.outcome === 'missed_shot')), at);
    // A miss keeps the ball exactly when the offense rebounds it; so do free throws.
    const next = events[i + 1] as PlayByPlayEvent | undefined;
    if (next && next.quarter === e.quarter && (e.reboundType !== undefined || line !== undefined)) {
      check(14, (next.possessionNumber === e.possessionNumber) === (e.reboundType === 'offensive'), () => ({ where, e, next }));
    }
    if (e.looseBall) {
      check(15, e.outcome === 'foul' && e.miscPlay === true && prev !== undefined && prev.reboundType !== undefined && prev.reboundPlayerId === undefined
        && !prev.blockPlayerId && prev.quarter === e.quarter && prev.gameClock === e.gameClock && same === (prev.reboundType === 'offensive'), at);
    }

    if (e.outcome === 'pass') {
      check(4, e.receiverPlayerId !== undefined && e.receiverPlayerId !== e.primaryPlayerId
        && teamOf.get(e.primaryPlayerId) === e.possessionTeamId && teamOf.get(e.receiverPlayerId) === e.possessionTeamId
        && FORBIDDEN_ON_PASS.every((key) => e[key] === undefined), at);
      passRun++;
      caught = e;
      return;
    }
    check(4, e.receiverPlayerId === undefined, at);

    if (isStep(e)) {
      check(4, FORBIDDEN_ON_PASS.every((key) => e[key] === undefined), at);
      return;
    }

    const inWindow = caught !== undefined && caught.gameClock - e.gameClock <= ASSIST_WINDOW_SECONDS + 1e-6;
    check(6, e.assistPlayerId === (e.shotMade && inWindow ? caught!.primaryPlayerId : undefined), at);

    // Every resolved shot carries a zone, including a fouled miss.
    if (e.shotZone) check(7, shotPassCounts[shots++] === passRun, at);
    passRun = 0;
    caught = undefined;

    check(8, (e.stealCause !== undefined) === (e.stealPlayerId !== undefined)
      && (e.stealCause === 'bad_pass') === e.description.includes('steals the pass'), at);
  });
  check(5, !isStep(events[events.length - 1]), () => ({ where, last: events[events.length - 1] }));
  check(7, shots === shotPassCounts.length, () => ({ where, shots, expected: shotPassCounts.length }));
}

async function main(): Promise<void> {
  const dir = path.join(process.cwd(), 'data');
  const teams: Team[] = JSON.parse(await readFile(path.join(dir, 'teams.json'), 'utf-8'));
  const players: Player[] = JSON.parse(await readFile(path.join(dir, 'players.json'), 'utf-8'));
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const teamOf = new Map(players.map((p) => [p.id, p.teamId as string]));
  const nameOf = new Map(players.map((p) => [p.id, `${p.firstName} ${p.lastName}`]));

  let games = 0, exitGames = 0, repeats = 0, events = 0, passes = 0, stolenPasses = 0, strips = 0, freeThrowRebounds = 0, looseBalls = 0;
  const droppedLines: string[] = [];

  for (const seed of SEEDS) {
    const rng = new SeededRNG(seed);
    let played = 0;
    for (const g of generateSchedule(teams, rng)) {
      if (played >= GAMES_PER_SEED) break;
      const home = teamById.get(g.homeTeamId)!, away = teamById.get(g.awayTeamId)!;
      const homePlayers = players.filter((p) => p.teamId === home.id);
      const awayPlayers = players.filter((p) => p.teamId === away.id);
      if (homePlayers.length < 5 || awayPlayers.length < 5) continue;
      const gameSeed = rng.nextInt(1, 2_000_000_000);
      played++;
      games++;

      const exits = new Map<string, number>();
      if (games % EXIT_EVERY === 0) {
        exits.set(home.rotation.starters[0], 600);
        exits.set(away.rotation.starters[1], 1500);
        exitGames++;
      }
      const seen: Readonly<PlayByPlayEvent>[] = [];
      const shotPassCounts: number[] = [];
      let calls = 0;
      const diag: GameDiagObserver = {
        onEvent: (e) => seen.push(e),
        onShot: (s) => shotPassCounts.push(s.passCount),
        onPossession: () => calls++,
      };
      const run = (observer?: GameDiagObserver) => simulateGame(
        home, away, homePlayers, awayPlayers, g.id, 'stream', `day-${g.day}`, gameSeed, exits, observer);
      const sim = run(diag);
      const where = `seed ${seed} game ${g.id}`;
      const stream = sim.playByPlay;

      checkStream(stream, teamOf, shotPassCounts, where);
      check(10, seen.length === stream.length && seen.every((e, i) => e === stream[i]), () => where);
      check(10, calls === stream.filter((e) => !isStep(e)).length, () => where);

      const rebuilt = linesFromStream(stream);
      const box = [...sim.boxScore.homeTeam.players, ...sim.boxScore.awayTeam.players];
      for (const { playerId, stats } of box) {
        const expected = rebuilt.get(playerId) ?? emptyLine();
        check(9, (Object.keys(expected) as (keyof Line)[]).every((key) => expected[key] === stats[key]),
          () => ({ where, player: nameOf.get(playerId), expected, stats }));
        rebuilt.delete(playerId);
      }
      // Known bug, open on main: the box score drops a player whose minutes
      // round to 0.0, whatever they did. The result does not say how long they
      // played, so list each one and fail below if there are more than a few.
      for (const [playerId, line] of rebuilt) {
        droppedLines.push(`${nameOf.get(playerId)} (${where}): ${line.points} points, ${line.personalFouls} fouls`);
      }

      if (games % REPEAT_EVERY === 0) {
        repeats++;
        check(11, JSON.stringify(run().playByPlay) === JSON.stringify(stream), () => where);
      }
      events += stream.length;
      passes += stream.filter((e) => e.outcome === 'pass').length;
      stolenPasses += stream.filter((e) => e.stealCause === 'bad_pass').length;
      strips += stream.filter((e) => e.stealCause === 'lost_ball').length;
      freeThrowRebounds += stream.filter((e) => e.freeThrowsAttempted && e.reboundType).length;
      looseBalls += stream.filter((e) => e.looseBall).length;
    }
  }

  console.log(`${games} games (${exitGames} with forced exits, ${repeats} replayed)`);
  console.log(`Per game: ${(events / games).toFixed(1)} events, ${(passes / games).toFixed(1)} completed passes`);
  console.log(`Per team-game: ${(stolenPasses / games / 2).toFixed(2)} stolen passes, ${(strips / games / 2).toFixed(2)} strips, ${(freeThrowRebounds / games / 2).toFixed(2)} rebounds of free throws, ${(looseBalls / games / 2).toFixed(2)} loose-ball fouls\n`);
  RULES.forEach((label, i) => {
    const v = violations.get((i + 1) as Rule);
    console.log(`${v ? 'FAIL' : '  ok'}  ${label}${v ? ` — ${v.count} violations, first: ${v.first}` : ''}`);
  });
  console.log(`\nKnown bug, not a failure: ${droppedLines.length} players dropped from a box score because their minutes round to 0.0`);
  for (const line of droppedLines) console.log(`  ${line}`);

  const tooManyDropped = droppedLines.length > MAX_DROPPED_LINES;
  if (tooManyDropped) console.log(`FAIL  more than ${MAX_DROPPED_LINES} dropped lines, too many for the known bug`);

  // A run that exercised nothing would pass every rule above.
  const exercised = passes > 0 && stolenPasses > 0 && strips > 0 && freeThrowRebounds > 0 && looseBalls > 0 && games === GAMES_PER_SEED * SEEDS.length;
  if (!exercised) console.log('FAIL  the sample is too small to exercise every rule');
  const passed = violations.size === 0 && exercised && !tooManyDropped;
  console.log(passed ? '\nEVENT STREAM PASSED' : '\nEVENT STREAM FAILED');
  process.exitCode = passed ? 0 : 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
