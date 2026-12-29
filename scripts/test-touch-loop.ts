/**
 * Half-court touch loop (S4.3): the clock, the ball and the matchups have to
 * add up on every play, and each possession must own its random rolls.
 *
 * Run: node --import tsx scripts/test-touch-loop.ts
 */
import { readFile } from 'fs/promises';
import path from 'path';
import { GameDiagObserver, simulateGame } from '../src/engine';
import { PLAY_TYPE_SHOT_ZONES, TOUCH_FLIGHT_SECONDS } from '../src/engine/constants';
import { generateSchedule } from '../src/engine/schedule';
import { LOOKS } from '../src/engine/touch/court';
import { assignMatchups } from '../src/engine/touch/matchups';
import { SeededRNG, possessionSeed } from '../src/lib/rng';
import { PlayByPlayEvent } from '../src/models/game';
import { Player } from '../src/models/player';
import { Team } from '../src/models/team';

const GAMES = 150;
const MAX_BACKED_OUT = 0.12; // share of won drives the handler then backs out
const USAGE_GAMES = 60;
const USAGE_MIN_RATIO = 1.25; // shots beside low-usage teammates against high-usage ones

const failures = new Map<string, { count: number; first: string }>();
const checked = new Map<string, number>();
function check(rule: string, ok: boolean, detail: () => unknown): void {
  checked.set(rule, (checked.get(rule) ?? 0) + 1);
  if (ok) return;
  const seen = failures.get(rule);
  if (seen) seen.count++;
  else failures.set(rule, { count: 1, first: JSON.stringify(detail()) });
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.001;
const BEATS = / (?:drives past|gets a step on|is cut off by) (.+)$/;

let wonDrives = 0;
let backedOut = 0;

/** `whistles` holds the number of events written before each dead ball, the only time players can change. */
function checkGame(events: PlayByPlayEvent[], whistles: Set<number>, where: string): void {
  let guarding = new Map<string, string>(); // attacker -> defender named on their drives
  events.forEach((e, i) => {
    const prev = events[i - 1] as PlayByPlayEvent | undefined;
    const same = prev?.possessionNumber === e.possessionNumber;
    const at = () => ({ where, prev, e });

    if (whistles.has(i)) guarding = new Map();
    const defender = e.outcome === 'drive' ? BEATS.exec(e.description)?.[1] : undefined;
    if (e.outcome === 'drive') {
      check('matchups hold until play stops',
        defender !== undefined && (guarding.get(e.primaryPlayerId) ?? defender) === defender, at);
      guarding.set(e.primaryPlayerId, defender!);
    }

    if (prev && !same && e.type === 'transition') {
      check('a fast break needs a live ball', prev.quarter === e.quarter && (prev.stealPlayerId !== undefined
        || (prev.reboundType === 'defensive' && prev.reboundPlayerId !== undefined)), at);
    }
    if (e.outcome === 'foul' && e.ballLocation === undefined && e.type !== 'transition') {
      check('an early foul beats the shot clock', e.shotClock > 0 || e.gameClock === 0, at);
    }
    if (prev?.outcome === 'drive' && prev.ballLocation === 'paint') {
      wonDrives++;
      if (e.outcome === 'hold') backedOut++;
    }
    if (e.ballLocation === undefined) return; // transition, or an up-front foul
    check('the clock ends on zero or above', e.gameClock >= 0 && e.shotClock >= 0, at);
    if (e.turnoverType === 'shot_clock_violation') check('a violation means the shot clock ran out', e.shotClock === 0 && e.gameClock > 0, at);
    if (e.outcome === 'end_of_period') check('a period ends with its clock at zero', e.gameClock === 0, at);

    // Time: every second between two events belongs to the touch or to a pass in the air.
    if (same && e.secondsHeld !== undefined && e.ballLocation !== 'backcourt') {
      const keeps = prev!.outcome === 'hold' || prev!.outcome === 'drive';
      const thrown = e.outcome === 'pass' || e.stealCause === 'bad_pass' || e.turnoverType === 'bad_pass';
      const expected = e.secondsHeld - (keeps ? prev!.secondsHeld! : 0) + (thrown ? TOUCH_FLIGHT_SECONDS : 0);
      check('no second is skipped or counted twice', near(prev!.gameClock - e.gameClock, expected), at);
      check('every decision takes time', prev!.gameClock > e.gameClock, at);
      // The shot clock the play resumed on: it changes only off the rim or after a foul.
      const offRim = prev!.reboundType === 'offensive' && !prev!.blockPlayerId;
      const resumed = offRim ? 14 : prev!.outcome === 'foul' ? Math.max(prev!.shotClock, 14) : prev!.shotClock;
      check('the shot clock follows the rules', near(prev!.gameClock - e.gameClock, Math.min(resumed, prev!.gameClock) - e.shotClock), at);
    }

    if (e.outcome === 'drive' && (prev?.outcome === 'hold' || prev?.outcome === 'pass' || prev?.outcome === 'drive')) {
      check('a drive starts on the perimeter', prev.ballLocation !== 'paint', at);
    }
    if (e.shotZone) {
      const paint = e.ballLocation === 'paint';
      const allowed = paint ? ['rim', 'short_midrange'].includes(e.shotZone)
        : e.shotZone !== 'rim' && !(e.dribbles! > 0 && e.shotZone === 'corner_three');
      check('every shot is possible from where the ball is', allowed && e.shotStyle === (paint ? 'paint' : 'jumper'), at);
    }
  });
}

/** Record the starting state of each random stream, in the order the game first uses them. */
function streamStarts(run: (current: () => SeededRNG) => void): number[] {
  const starts: number[] = [];
  const seen = new WeakSet<SeededRNG>();
  let current: SeededRNG;
  const original = SeededRNG.prototype.next;
  SeededRNG.prototype.next = function (this: SeededRNG) {
    if (!seen.has(this)) {
      seen.add(this);
      starts.push((this as unknown as { state: number }).state | 0);
    }
    current = this; // eslint-disable-line @typescript-eslint/no-this-alias
    return original.call(this);
  };
  try {
    run(() => current);
  } finally {
    SeededRNG.prototype.next = original;
  }
  return starts;
}

async function main(): Promise<void> {
  const dir = path.join(process.cwd(), 'data');
  const teams: Team[] = JSON.parse(await readFile(path.join(dir, 'teams.json'), 'utf-8'));
  const players: Player[] = JSON.parse(await readFile(path.join(dir, 'players.json'), 'utf-8'));
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const roster = (id: string) => players.filter((p) => p.teamId === id);
  const rng = new SeededRNG(4303);
  const games = generateSchedule(teams, rng).slice(0, GAMES).map((g) => ({
    home: teamById.get(g.homeTeamId)!, away: teamById.get(g.awayTeamId)!, seed: rng.nextInt(1, 2_000_000_000), id: g.id,
  }));

  let capped = 0;
  games.forEach((g, n) => {
    const play = (diag?: GameDiagObserver) => simulateGame(
      g.home, g.away, roster(g.home.id), roster(g.away.id), g.id, 'touch', 'touch', g.seed, new Map(), diag);
    let written = 0;
    const whistles = new Set<number>();
    const events = play({
      onDecisionCap: () => capped++, onEvent: () => written++, onDeadBall: () => whistles.add(written),
    }).playByPlay;
    checkGame(events, whistles, g.id);

    const possessions = events[events.length - 1].possessionNumber;
    const seeds = new Set(Array.from({ length: possessions }, (_, i) => possessionSeed(g.seed, i + 1)));
    check('possession seeds differ within a game', seeds.size === possessions, () => g.id);
    if (n % 15 !== 0) return;

    check('same seed, same game', JSON.stringify(play().playByPlay) === JSON.stringify(events), () => g.id);
    // Waste rolls at the end of early possessions: later ones must start where they would have anyway.
    const starts = streamStarts((current) => play({
      onEvent: (e) => { if (e.possessionNumber <= 20) for (let i = 0; i < e.possessionNumber; i++) current().next(); },
    }));
    check('a possession\'s rolls do not depend on earlier ones',
      starts.length > 100 && starts.every((s, i) => s === ((i === 0 ? g.seed : possessionSeed(g.seed, i)) | 0)), () => g.id);
  });
  check('few won drives are backed out', wonDrives > 0 && backedOut / wonDrives < MAX_BACKED_OUT, () => ({ wonDrives, backedOut }));
  check('the decision cap is never reached', capped === 0, () => capped);

  // Every way to shoot must leave at least one zone to shoot from.
  for (const [name, look] of Object.entries(LOOKS)) {
    const table = PLAY_TYPE_SHOT_ZONES[look.action];
    check('every look has a zone', table.some(({ zone, weight }) => weight > 0 && (look.zones as readonly string[]).includes(zone)), () => name);
  }

  // Matchups: one each at full strength, kept once set, shared when short-handed.
  const home = teams[0], away = teams[1];
  const five = (t: Team) => t.rotation.starters.map((id) => players.find((p) => p.id === id)!);
  const offense = five(home), defense = five(away);
  for (let seed = 1; seed <= 200; seed++) {
    const first = assignMatchups(offense, defense, new Map(), new SeededRNG(seed));
    check('five defenders take one player each', new Set(first.values()).size === 5, () => seed);
    const again = assignMatchups(offense, defense, first, new SeededRNG(seed + 1000));
    check('set matchups are kept', offense.every((p) => again.get(p.id) === first.get(p.id)), () => seed);
    // A substitute takes over the first player's defender, then the first player returns for the second.
    const sub = { ...offense[0], id: 'sub' };
    const standing = new Map(first);
    const during = assignMatchups([sub, ...offense.slice(1)], defense, standing, new SeededRNG(seed));
    const after = assignMatchups([offense[0], sub, ...offense.slice(2)], defense, standing, new SeededRNG(seed));
    check('a returning scorer does not take a defender back', after.get('sub') === during.get('sub'), () => seed);
    const four = assignMatchups(offense, defense.slice(1), first, new SeededRNG(seed));
    check('a short-handed defense covers everyone', offense.every((p) => defense.slice(1).some((d) => d.id === four.get(p.id))), () => seed);
  }

  // Any five against any five, then a substitution on each side: a center guards a
  // guard only when every bigger player already has a center on them.
  const isGuard = (p: Player) => p.position === 'PG' || p.position === 'SG';
  for (let seed = 1; seed <= 2000; seed++) {
    const rng = new SeededRNG(seed);
    const drawn = new Set<Player>();
    while (drawn.size < 12) drawn.add(players[rng.nextInt(0, players.length - 1)]);
    const pool = [...drawn];
    const standing = new Map<string, string>();
    for (const shift of [0, 1]) {
      const attackers = pool.slice(shift, shift + 5), defenders = pool.slice(6 + shift, 11 + shift);
      const pairs = assignMatchups(attackers, defenders, standing, rng);
      const onCenter = (p: Player) => defenders.find((d) => d.id === pairs.get(p.id))!.position === 'C';
      check('centers stay off guards', !attackers.some((p) => isGuard(p) && onCenter(p))
        || attackers.every((p) => isGuard(p) || onCenter(p)), () => ({ seed, shift }));
      check('the trade keeps one defender each', new Set(pairs.values()).size === 5, () => ({ seed, shift }));
    }
  }

  // Short-handed games finish: five-man rosters that lose players for good.
  for (let seed = 1; seed <= 10; seed++) {
    const exits = new Map([[offense[0].id, 300], [offense[1].id, 900], [defense[2].id, 600]]);
    let written = 0;
    const whistles = new Set<number>();
    const sim = simulateGame(home, away, offense, defense, 'short', 'touch', 'touch', seed, exits, {
      onDecisionCap: () => capped++, onEvent: () => written++, onDeadBall: () => whistles.add(written),
    });
    checkGame(sim.playByPlay, whistles, `short-handed ${seed}`);
    check('short-handed games finish', sim.playByPlay[sim.playByPlay.length - 1].quarter >= 4 && sim.result.homeScore !== sim.result.awayScore, () => seed);
  }
  check('the decision cap is never reached', capped === 0, () => capped);

  // One ball: the same player shoots more beside low-usage teammates.
  const star = offense[0];
  const shotsBeside = (usageRate: number) => {
    const lineup = offense.map((p) => (p === star ? p : { ...p, tendencies: { ...p.tendencies, usageRate } }));
    let shots = 0;
    for (let seed = 1; seed <= USAGE_GAMES; seed++) {
      const sim = simulateGame(home, away, lineup, defense, 'usage', 'touch', 'touch', seed);
      shots += sim.boxScore.homeTeam.players.find((l) => l.playerId === star.id)!.stats.fieldGoalsAttempted;
    }
    return shots / USAGE_GAMES;
  };
  const besideLow = shotsBeside(0.12), besideHigh = shotsBeside(0.30);
  check('a player shoots more beside low-usage teammates', besideLow > besideHigh * USAGE_MIN_RATIO, () => ({ besideLow, besideHigh }));

  console.log(`${GAMES} games, plus 10 short-handed`);
  console.log(`Shots per game for one player: ${besideLow.toFixed(1)} beside low-usage teammates, ${besideHigh.toFixed(1)} beside high-usage ones\n`);
  for (const [rule, n] of checked) {
    const f = failures.get(rule);
    console.log(`${f ? 'FAIL' : '  ok'}  ${rule} (${n})${f ? `: ${f.count} failures, first: ${f.first}` : ''}`);
  }
  console.log(failures.size === 0 ? '\nTOUCH LOOP PASSED' : '\nTOUCH LOOP FAILED');
  process.exitCode = failures.size === 0 ? 0 : 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
