/**
 * Where today's engine stands against docs/TOUCH_TARGETS.md. Read-only and
 * never a gate: it plays the profile's schedule and game seeds on the active
 * pool and prints every player-level target beside the simulated value.
 *
 * Run: node --import tsx scripts/measure-touch-baseline.ts [--seed=2026]
 */
import { simulateGame } from '../src/engine';
import { generateSchedule } from '../src/engine/schedule';
import { SeededRNG } from '../src/lib/rng';
import type { Player } from '../src/models/player';
import { loadBoxAdvanced } from '../src/data/nba/load';
import {
  addTeamGame,
  collectTouchTargets,
  Counts,
  formatValue,
  MEASURES,
  MIN_SEASON_MINUTES,
  PlayerSeason,
  spreadCounts,
  TeamLine,
  TOUCH_SEASONS,
  toleranceFor,
} from './derive-touch-targets';
import { loadActivationContext, printActivationContextBanner } from './s2d-activation-context';

const STATS = ['stl', 'blk', 'oreb', 'dreb', 'ast'] as const;

function parseSeed(args: string[]): number {
  if (args.length > 1 || (args[0] && !args[0].startsWith('--seed='))) throw new Error(`Unknown argument: ${args.join(' ')}`);
  const seed = args[0] ? Number(args[0].slice('--seed='.length)) : 2026;
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 2_000_000_000) throw new Error('--seed must be an integer in 1..2000000000');
  return seed;
}

async function main(): Promise<void> {
  const seed = parseSeed(process.argv.slice(2));
  const context = await loadActivationContext();
  printActivationContextBanner(context);
  const { teams, players } = context;

  // Same schedule and per-game seed sequence as profile-engine.ts.
  const rng = new SeededRNG(seed);
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const roster = new Map<string, Player[]>(teams.map((t) => [t.id, []]));
  for (const p of players) if (p.teamId) roster.get(p.teamId)?.push(p);

  const seasons = new Map<string, PlayerSeason>(players.map((p) => [p.id, {
    id: p.id, position: p.position, minutes: 0, fga: 0, usage: p.tendencies.usageRate,
    stats: { stl: 0, blk: 0, oreb: 0, dreb: 0, ast: 0 },
  }]));
  const teamLines = new Map<string, TeamLine>();
  const engine: Counts = { andOnes: 0, badPassSteals: 0, lostBallSteals: 0, madeFg: 0, steals: 0, teamGames: 0 };
  const passCounts = new Map<number, number>();

  for (const g of generateSchedule(teams, rng)) {
    const home = teamById.get(g.homeTeamId);
    const away = teamById.get(g.awayTeamId);
    if (!home || !away) continue;
    const homePlayers = roster.get(home.id)!;
    const awayPlayers = roster.get(away.id)!;
    if (homePlayers.length < 5 || awayPlayers.length < 5) continue;
    const gameSeed = rng.nextInt(1, 2_000_000_000);
    const sim = simulateGame(
      home, away, homePlayers, awayPlayers, g.id, 'profile', `day-${g.day}`, gameSeed, new Map(),
      { onShot: (shot) => passCounts.set(shot.passCount, (passCounts.get(shot.passCount) ?? 0) + 1) },
    );
    engine.teamGames += 2;
    for (const e of sim.playByPlay) {
      if (e.outcome === 'made_shot' || e.outcome === 'and_one') engine.madeFg++;
      if (e.outcome === 'and_one') engine.andOnes++;
      if (e.stealPlayerId) engine.steals++;
      if (e.stealCause === 'bad_pass') engine.badPassSteals++;
      if (e.stealCause === 'lost_ball') engine.lostBallSteals++;
    }
    for (const side of [sim.boxScore.homeTeam, sim.boxScore.awayTeam]) {
      for (const line of side.players) {
        const p = seasons.get(line.playerId)!;
        p.minutes += line.minutes;
        p.fga += line.stats.fieldGoalsAttempted;
        p.stats.stl += line.stats.steals;
        p.stats.blk += line.stats.blocks;
        p.stats.oreb += line.stats.offensiveRebounds;
        p.stats.dreb += line.stats.defensiveRebounds;
        p.stats.ast += line.stats.assists;
      }
      addTeamGame(teamLines, side.teamId, new Map(side.players.filter((l) => l.minutes > 0)
        .map((l) => [l.playerId, { points: l.stats.points, steals: l.stats.steals }])));
    }
  }
  Object.assign(engine, spreadCounts([...seasons.values()], [...teamLines.values()]));

  const targets = collectTouchTargets();
  console.log(`Touch baseline: ${engine.teamGames / 2} games, seed ${seed}, ${engine.eligible} players past the minutes filter\n`);
  // Measures whose engine counts exist today; everything else needs touches.
  const emitted = (key: string) => /^(top|pos|team|usage|steals)\.|^andOneRate$/.test(key);
  for (const tier of ['ENFORCED', 'VALIDATION', 'INFORMATIONAL'] as const) {
    console.log(tier);
    console.log('  ' + 'Measure'.padEnd(62) + 'Target'.padStart(9) + 'Tol'.padStart(8) + 'Engine'.padStart(13) + '  Within');
    let notEmitted = 0;
    for (const m of MEASURES.filter((x) => x.tier === tier)) {
      const has = emitted(m.key);
      if (!has && tier === 'INFORMATIONAL') {
        notEmitted++;
        continue;
      }
      const target = m.value(targets.pooled);
      const tol = toleranceFor(m, targets)?.tol;
      const value = has ? m.value(engine) : null;
      console.log('  ' + m.label.padEnd(62) + formatValue(m, target).padStart(9) +
        (tol === undefined ? '' : formatValue(m, tol)).padStart(8) +
        (value === null ? 'not emitted' : formatValue(m, value)).padStart(13) +
        (value === null || tol === undefined ? '' : Math.abs(value - target) <= tol ? '  yes' : '  NO'));
    }
    if (notEmitted > 0) console.log(`  ${notEmitted} further volume and shot-context measures: not emitted`);
    console.log('');
  }

  const shots = [...passCounts.values()].reduce((s, v) => s + v, 0);
  const passes = [...passCounts].reduce((s, [k, v]) => s + k * v, 0);
  console.log(`Passes per shot possession: mean ${(passes / shots).toFixed(3)}; ${[...passCounts].sort((a, b) => a[0] - b[0])
    .map(([k, v]) => `${k}: ${((100 * v) / shots).toFixed(1)}%`).join(', ')}\n`);

  // Do the right players lead? Correlation of per-36 rates with the latest
  // real season, beside how well one real season predicts the next.
  const rates = (season: string) => new Map(loadBoxAdvanced(season).rows
    .filter((r) => (r.perGame.min ?? 0) * (r.perGame.gp ?? 0) >= MIN_SEASON_MINUTES)
    .map((r) => [`nba_${r.personId}`, r.perGame]));
  const [previous, latest] = TOUCH_SEASONS.slice(-2).map(rates);
  const correlate = (pairs: [number, number][]) => {
    const mean = (i: 0 | 1) => pairs.reduce((s, p) => s + p[i], 0) / pairs.length;
    const [mx, my] = [mean(0), mean(1)];
    const sum = (f: (p: [number, number]) => number) => pairs.reduce((s, p) => s + f(p), 0);
    return sum(([x, y]) => (x - mx) * (y - my)) /
      Math.sqrt(sum(([x]) => (x - mx) ** 2) * sum(([, y]) => (y - my) ** 2));
  };
  const matched = [...seasons.values()].filter((p) => p.minutes >= MIN_SEASON_MINUTES && latest.has(p.id));
  const repeat = [...latest.keys()].filter((id) => previous.has(id));
  console.log(`Same players, per-36 correlation with ${TOUCH_SEASONS[TOUCH_SEASONS.length - 1]} (${matched.length} players), and real year to year (${repeat.length}):`);
  for (const s of ['fga', ...STATS] as const) {
    const real36 = (g: NonNullable<ReturnType<typeof latest.get>>) => (g[s] ?? 0) / g.min!;
    const own = matched.map((p): [number, number] => [real36(latest.get(p.id)!), (s === 'fga' ? p.fga : p.stats[s]) / p.minutes]);
    const yearly = repeat.map((id): [number, number] => [real36(previous.get(id)!), real36(latest.get(id)!)]);
    console.log(`  ${s.padEnd(5)} engine ${correlate(own).toFixed(2)}  real ${correlate(yearly).toFixed(2)}`);
  }
  console.log('');

  // The definition behind the figures first quoted in PROJECT_STATUS: players
  // with 500 simulated and 1000 real minutes, real totals over three seasons.
  const real = new Map<string, { min: number; stats: PlayerSeason['stats'] }>();
  for (const season of TOUCH_SEASONS) {
    for (const row of loadBoxAdvanced(season).rows) {
      const id = `nba_${row.personId}`;
      const r = real.get(id) ?? { min: 0, stats: { stl: 0, blk: 0, oreb: 0, dreb: 0, ast: 0 } };
      const gp = row.perGame.gp ?? 0;
      r.min += (row.perGame.min ?? 0) * gp;
      for (const s of STATS) r.stats[s] += (row.perGame[s] ?? 0) * gp;
      real.set(id, r);
    }
  }
  const both = [...seasons.values()].filter((p) => p.minutes >= 500 && (real.get(p.id)?.min ?? 0) >= 1000);
  const top = (values: number[]) => values.sort((a, b) => b - a).slice(0, 15).reduce((s, v) => s + v, 0) / 15;
  console.log(`Earlier planning definition (${both.length} players, three-season real rates), top 15 per 36:`);
  for (const s of STATS) {
    const sim = top(both.map((p) => (36 * p.stats[s]) / p.minutes));
    const nba = top(both.map((p) => (36 * real.get(p.id)!.stats[s]) / real.get(p.id)!.min));
    console.log(`  ${s.padEnd(5)} engine ${sim.toFixed(2)}  real ${nba.toFixed(2)}`);
  }
  for (const position of ['PG', 'C']) {
    const group = both.filter((p) => p.position === position);
    const sum = (f: (p: PlayerSeason) => number) => group.reduce((t, p) => t + f(p), 0);
    console.log(`  dreb, all ${position}: engine ${((36 * sum((p) => p.stats.dreb)) / sum((p) => p.minutes)).toFixed(2)}  real ${((36 * sum((p) => real.get(p.id)!.stats.dreb)) / sum((p) => real.get(p.id)!.min)).toFixed(2)}`);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
