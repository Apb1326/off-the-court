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

function checkGame(events: PlayByPlayEvent[], where: string): void {
  let guarding = new Map<string, string>(); // attacker -> defender named on their drives
  events.forEach((e, i) => {
    const prev = events[i - 1] as PlayByPlayEvent | undefined;
    const same = prev?.possessionNumber === e.possessionNumber;
    const at = () => ({ where, prev, e });

    // A foul can bring a substitution, which may change who guards whom.
    if (!same || prev?.foulPlayerId) guarding = new Map();
    const defender = e.outcome === 'drive' ? BEATS.exec(e.description)?.[1] : undefined;
    if (e.outcome === 'drive') {
      check('matchups hold through a possession',
        defender !== undefined && (guarding.get(e.primaryPlayerId) ?? defender) === defender, at);
      guarding.set(e.primaryPlayerId, defender!);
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
      if (prev!.reboundType !== 'offensive') {
        check('both clocks run together', near(prev!.gameClock - e.gameClock, prev!.shotClock - e.shotClock), at);
      }
    }

    if (e.outcome === 'drive' && same) check('a drive starts on the perimeter', prev!.ballLocation !== 'paint', at);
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
    const events = play({ onDecisionCap: () => capped++ }).playByPlay;
    checkGame(events, g.id);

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
    const four = assignMatchups(offense, defense.slice(1), first, new SeededRNG(seed));
    check('a short-handed defense covers everyone', offense.every((p) => defense.slice(1).some((d) => d.id === four.get(p.id))), () => seed);
  }

  // Short-handed games finish: five-man rosters that lose players for good.
  for (let seed = 1; seed <= 10; seed++) {
    const exits = new Map([[offense[0].id, 300], [offense[1].id, 900], [defense[2].id, 600]]);
    const sim = simulateGame(home, away, offense, defense, 'short', 'touch', 'touch', seed, exits, { onDecisionCap: () => capped++ });
    checkGame(sim.playByPlay, `short-handed ${seed}`);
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
