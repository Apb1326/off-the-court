/**
 * Where today's engine stands against docs/TOUCH_TARGETS.md: it plays the
 * profile's schedule and game seeds on the active pool and prints every measure
 * the engine can count beside its target. Read-only. The gate tables are the
 * planning checks of S4.3, S4.4 and S4.5a; their bands were fixed before any tuning.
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
import { PlayTally, SYNERGY_NAME } from './play-tally';
import { BAND_OF, CONTINUE_BUCKETS, EMITTED, MAX_PASSES, MAX_TOUCH, TouchTally } from './touch-tally';
import { loadActivationContext, printActivationContextBanner } from './s2d-activation-context';

/** S4.3 planning checks for the half court (docs/prompts/S4_3_CORE_TOUCH_LOOP_PROMPT.md, Part G). */
const GATE: [label: string, reference: string, low: number, high: number, value: (t: TouchTally, pace: number) => number][] = [
  ['Passes per half-court possession, before a rebound', '2.30', 2.10, 2.50, (t) => t.get('passesBeforeRebound') / t.get('halfCourt')],
  ['Half-court possessions with no pass, %', '12-15', 9, 18, (t) => (100 * (t.passesPerPossession.get(0) ?? 0)) / t.get('halfCourt')],
  ['Half-court passes', '171', 160, 189, (t) => t.get('halfCourtPasses') / t.get('teamGames')],
  ['Front-court touches outside transition', '199', 187, 211, (t) => t.get('halfCourtTouches') / t.get('teamGames')],
  ['Possessions (profile pace)', '101.98', 99, 105, (_, pace) => pace],
];

/** S4.4 planning checks (docs/prompts/S4_4_DEFENSE_PROMPT.md, Part J), fixed before tuning. Values are filled in below. */
const DEFENSE_GATE: [key: string, label: string, reference: string, low: number, high: number][] = [
  ['tov', 'Turnovers', '14.1', 13.1, 15.1],
  ['stl', 'Steals', '8.0', 7.4, 8.6],
  ['passShare', 'Half-court steals that come off a pass, %', '62', 55, 69],
  ['topStl', 'Steals per 36, top 15', '2.28', 1.95, 2.75],
  ['stealShare', "Team steal leader's share, %", '17.0', 0, 20],
  ['blk', 'Blocks', '5.0', 4.5, 5.5],
  ['topBlk', 'Blocks per 36, top 15', '2.55', 2.1, 3.0],
  ['blkCorr', 'Same-player block correlation', '0.90', 0.70, 1],
  ['andOne', 'And-one rate per made shot, %', '5.6', 4.6, 6.6],
  ['fta', 'Free-throw attempts', '22.3', 20.3, 24.3],
  ['openThrees', 'Open share of threes, half court, %', '49.3', 44, 55],
  ['openTwos', 'Open share of twos, half court, %', '7.2', 4, 11],
  ['lateEfg', 'Effective shooting under 4 seconds, %', '43.1', 41, 46],
];

/** S4.5a planning checks (docs/prompts/S4_5A_REBOUNDS_TRANSITION_PROMPT.md, Part F), fixed before tuning. */
const LIVE_BALL_GATE: [key: string, label: string, reference: string, low: number, high: number][] = [
  ['orb', 'Offensive rebounds', '11.0', 10, 12],
  ['drb', 'Defensive rebounds', '32.8', 31.3, 34.3],
  ['share', "Offense's share of live rebounds, missed field goals, %", '29.1', 27, 31],
  ['shareShort', '  0-3 ft, %', '37.6', 33, 42],
  ['shareThree', '  threes, %', '25.3', 23, 28],
  ['shareBlocked', '  blocked, %', '41.1', 36, 46],
  ['topOrb', 'Offensive rebounds per 36, top 15', '4.84', 4.2, 5.5],
  ['drbGuard', 'Defensive rebounds per 36, point guards', '3.77', 3.2, 4.4],
  ['drbCenter', 'Defensive rebounds per 36, centers', '8.00', 7.3, 8.8],
  ['ownShot', "Rebounder's own shot within 3 s", '4.70', 3.9, 5.5],
  ['looseBall', 'Loose-ball fouls', '1.24', 0.9, 1.6],
  ['breakPoints', 'Transition: points per play', '1.14', 1.05, 1.23],
  ['breakLost', 'Transition: plays lost to turnovers, %', '11.8', 9.5, 14.5],
  ['afterSteal', 'Shots within 4 s of a steal', '2.14', 1.5, 2.8],
  ['afterRebound', 'Shots within 7 s of a defensive rebound', '10.3', 9.0, 11.8],
  ['breakShare', 'Transition, share of plays, %', '19.7', 17, 22],
  ['touches', 'Front-court touches, whole game', '212.12', 200, 224],
];
/** S4.5b planning checks (docs/prompts/S4_5B_HALF_COURT_PLAYS_PROMPT.md, Part E), fixed before tuning. */
const PLAYS_GATE: [key: string, label: string, reference: string, low: number, high: number][] = [
  ['spotUp', 'Share of plays, %: spot-up', '25.6', 22, 29],
  ['isolation', '  isolation', '8.2', 6, 10.5],
  ['handler', '  pick-and-roll, handler', '19.1', 16, 22],
  ['rollMan', '  pick-and-roll, roll man', '6.2', 4.7, 7.7],
  ['cut', '  cut', '7.3', 5.5, 9],
  ['handoff', '  handoff', '5.5', 4, 7],
  ['postUp', '  post-up', '4.2', 3, 5.5],
  ['offScreen', '  off screen', '4.1', 3, 5.5],
  ['pullUps', 'Pull-up attempts', '22.28', 18, 26],
  ['catchShoot', 'Catch-and-shoot attempts', '27.60', 25, 30.5],
  ['drives', 'Drives', '47.76', 43, 52.5],
  ['postTouches', 'Post touches', '4.36', 3.5, 5.2],
  ['paintTouches', 'Paint touches', '21.96', 18, 26],
  ['offFouls', 'Offensive fouls', '1.47', 1.2, 1.8],
  ['charges', '  charges', '0.35', 0.2, 0.6],
];
/** Limits on the whole game, against the engine before S4.5a (121.7 points, 90.0 attempts, seed 2026). */
const LIMITS = { points: [105, 130], margin: 18, attempts: 90.0 + 4 } as const;

const STATS = ['stl', 'blk', 'oreb', 'dreb', 'ast'] as const;

/** `--games=N` plays only the start of the schedule, for a quick look while tuning. */
const gameLimit = Number(process.argv.find((a) => a.startsWith('--games='))?.slice('--games='.length) ?? Infinity);

function parseSeed(args: string[]): number {
  if (args.length > 1 || (args[0] && !args[0].startsWith('--seed='))) throw new Error(`Unknown argument: ${args.join(' ')}`);
  const seed = args[0] ? Number(args[0].slice('--seed='.length)) : 2026;
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 2_000_000_000) throw new Error('--seed must be an integer in 1..2000000000');
  return seed;
}

async function main(): Promise<void> {
  const seed = parseSeed(process.argv.slice(2).filter((a) => !a.startsWith('--games=')));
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
  const tally = new TouchTally();
  const plays = new PlayTally();
  const positionOf = new Map(players.map((p) => [p.id, p.position as string]));
  const box = { stl: 0, blk: 0, pf: 0, margin: 0, fga: 0, fta: 0, tov: 0, orb: 0, drb: 0, pts: 0, ast: 0 };
  let simulating = 0;

  for (const g of generateSchedule(teams, rng)) {
    const home = teamById.get(g.homeTeamId);
    const away = teamById.get(g.awayTeamId);
    if (!home || !away) continue;
    const homePlayers = roster.get(home.id)!;
    const awayPlayers = roster.get(away.id)!;
    if (homePlayers.length < 5 || awayPlayers.length < 5) continue;
    if (engine.teamGames >= 2 * gameLimit) break;
    const gameSeed = rng.nextInt(1, 2_000_000_000);
    const began = performance.now();
    const sim = simulateGame(
      home, away, homePlayers, awayPlayers, g.id, 'profile', `day-${g.day}`, gameSeed, new Map(),
      tally.observer,
    );
    simulating += performance.now() - began;
    tally.addGame(sim.playByPlay);
    plays.addGame(sim.playByPlay, (id) => positionOf.get(id)!);
    engine.teamGames += 2;
    box.margin += Math.abs(sim.result.homeScore - sim.result.awayScore);
    for (const e of sim.playByPlay) {
      if (e.outcome === 'made_shot' || e.outcome === 'and_one') engine.madeFg++;
      if (e.outcome === 'and_one') engine.andOnes++;
      if (e.stealPlayerId) engine.steals++;
      if (e.stealCause === 'bad_pass') engine.badPassSteals++;
      if (e.stealCause === 'lost_ball') engine.lostBallSteals++;
    }
    for (const side of [sim.boxScore.homeTeam, sim.boxScore.awayTeam]) {
      box.fga += side.totals.fieldGoalsAttempted;
      box.fta += side.totals.freeThrowsAttempted;
      box.stl += side.totals.steals;
      box.blk += side.totals.blocks;
      box.pf += side.totals.personalFouls;
      box.tov += side.totals.turnovers;
      box.orb += side.totals.offensiveRebounds;
      box.drb += side.totals.defensiveRebounds;
      box.pts += side.totals.points;
      box.ast += side.totals.assists;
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
  if (gameLimit < Infinity) {
    // A short run stands for a season, so the minutes filters still find players.
    const scale = 1290 / gameLimit;
    for (const p of seasons.values()) {
      p.minutes *= scale;
      p.fga *= scale;
      for (const s of STATS) p.stats[s] *= scale;
    }
  }
  Object.assign(engine, spreadCounts([...seasons.values()], [...teamLines.values()]));
  for (const [key, value] of [...Object.entries(tally.counts), ...Object.entries(plays.counts)]) if (!(key in engine)) engine[key] = value;
  // Buckets nothing fell in still need a zero.
  const zero = (key: string) => { for (const part of ['fga', 'fgm', 'fg3m']) engine[`${key}.${part}`] ??= 0; };
  for (const b of ['<2s', '2-6s', '6+s']) zero(`touchTime.${b}`);
  for (const b of ['0', '1', '2', '3-6', '7+']) zero(`dribbles.${b}`);
  for (const b of ['24-22', '22-18', '18-15', '15-7', '7-4', '4-0']) zero(`shotClock.${b}`);
  for (const d of Object.values(BAND_OF)) {
    zero(`defenderDistance.${d}`);
    engine[`threes.${d}`] ??= 0;
    engine[`twos.${d}`] ??= 0;
    for (const b of ['0', '1', '2', '3-6', '7+']) zero(`cross.${d}.${b}`);
  }
  for (const key of ['foulMade', 'foulMissedTwo', 'foulMissedThree', 'andOne2', 'andOne3', 'foulPenalty', 'foulOffensive', 'tovBadPassOut', 'tovBallOut', 'tovTravel', 'tovShotClock', 'blkThree']) engine[key] ??= 0;
  engine.foulLooseBall ??= 0;
  engine.foulPersonal = (engine.foulNonShooting ?? 0) - engine.foulLooseBall;
  for (const [label, name] of Object.entries(SYNERGY_NAME)) {
    const p = plays.plays.get(label as keyof typeof SYNERGY_NAME) ?? { n: 0, points: 0, lost: 0 };
    Object.assign(engine, { [`play.${name}`]: p.n, [`play.${name}.points`]: p.points, [`play.${name}.lost`]: p.lost });
  }
  for (const kind of ['short', 'paint', 'longTwo', 'three', 'blocked', 'ft']) for (const side of ['off', 'def']) {
    engine[`reb.${kind}.${side}`] ??= 0;
    for (const p of ['PG', 'SG', 'SF', 'PF', 'C']) engine[`reb.${kind}.${side}.${p}`] ??= 0;
  }
  for (const key of ['teamReb.off', 'teamReb.def', 'looseFoul.off', 'looseFoul.def']) engine[key] ??= 0;
  for (const p of seasons.values()) engine[`floor.${p.position}`] = (engine[`floor.${p.position}`] ?? 0) + p.minutes;
  for (const key of ['foulCharge', 'foulOffensiveOther', 'paintTouches', 'postTouches', 'screenAssists', 'postTouchFga', 'postTouchPasses', 'postTouchTov', 'postTouchFouls', 'frontCourtTouches', 'drives', 'driveFga', 'drivePasses', 'driveTov', 'driveFouls', 'catchShootFga', 'pullUpFga', 'potentialAst', 'secondaryAst']) engine[key] ??= 0;

  const targets = collectTouchTargets();
  console.log(`Touch baseline: ${engine.teamGames / 2} games, seed ${seed}, ${engine.eligible} players past the minutes filter\n`);
  const games = engine.teamGames;
  const pace = (box.fga + 0.44 * box.fta + box.tov - box.orb) / games;
  console.log('HALF-COURT GATE (S4.3), per team-game unless noted');
  let gatePassed = true;
  for (const [label, reference, low, high, value] of GATE) {
    const v = value(tally, pace);
    const ok = v >= low && v <= high;
    gatePassed &&= ok;
    console.log('  ' + label.padEnd(54) + v.toFixed(2).padStart(9) + `   reference ${reference}`.padEnd(24) + `accept ${low}-${high}`.padEnd(20) + (ok ? 'ok' : 'MISS'));
  }
  console.log(`  ${gatePassed ? 'GATE PASSED' : 'GATE FAILED'}\n`);
  const per = (key: string) => (tally.get(key) / games).toFixed(2);
  console.log(`Possessions per team-game: ${per('possessions')} (half court ${per('halfCourt')}, transition ${per('transition')}, up-front foul ${per('upFrontFoul')}, never crossed ${per('neverCrossed')})`);
  console.log(`Per team-game: ${(box.pts / games).toFixed(1)} points, ${(box.fga / games).toFixed(1)} FGA, ${(box.tov / games).toFixed(2)} turnovers, ${(box.ast / games).toFixed(2)} assists; half court ${(tally.get('halfCourtPoints') / tally.get('halfCourt')).toFixed(3)} points per possession`);
  console.log(`Half-court turnovers: pass ${per('lost.pass')}, drive ${per('lost.drive')}, hold ${per('lost.hold')}, shot clock ${per('lost.violation')}. Drives cut off: ${per('stoppedDrives')}. Decision cap reached: ${tally.get('decisionCap')}`);
  console.log(`Ball crosses half court with ${(tally.get('crossingClock') / tally.get('windows')).toFixed(1)} s on the shot clock (2015-16: 19.5); the half court then lasts ${(tally.get('windowSeconds') / tally.get('windows')).toFixed(2)} s (2015-16: 10.6)`);
  console.error(`${(simulating / (games / 2)).toFixed(2)} ms per game`); // stderr: stdout stays reproducible

  console.log(`\nPasses before a rebound: ${Array.from({ length: MAX_PASSES + 1 }, (_, n) =>
    `${n}${n === MAX_PASSES ? '+' : ''}: ${((100 * (tally.passesPerPossession.get(n) ?? 0)) / tally.get('halfCourt')).toFixed(1)}%`).join(', ')}`);
  console.log('Touch   ends in: pass    shot  turnover  other   seconds after crossing');
  for (let k = 1; k <= MAX_TOUCH; k++) {
    const ends = tally.touchEnds.get(k) ?? new Map<string, number>();
    const total = [...ends.values()].reduce((s, v) => s + v, 0);
    const time = tally.touchSeconds.get(k);
    console.log(`  ${k}${k === MAX_TOUCH ? '+' : ' '}`.padEnd(15) + ['pass', 'shot', 'turnover', 'none'].map((x) =>
      `${((100 * (ends.get(x) ?? 0)) / total).toFixed(1)}%`.padStart(8)).join('') + (time ? (time.total / time.n).toFixed(2) : '-').padStart(10));
  }
  console.log('\nWhat handlers expect from playing on, beside what followed (decisions other than a shot):');
  console.log('  Shot clock   Expected   Scored     Gap        n');
  for (const [key] of CONTINUE_BUCKETS) {
    const b = tally.beliefs.get(key);
    if (b) console.log('  ' + key.padEnd(10) + (b.assumed / b.n).toFixed(3).padStart(11) + (b.scored / b.n).toFixed(3).padStart(9) + ((b.assumed - b.scored) / b.n).toFixed(3).padStart(8) + String(b.n).padStart(9));
  }
  console.log('');

  for (const tier of ['ENFORCED', 'VALIDATION', 'INFORMATIONAL'] as const) {
    console.log(tier);
    console.log('  ' + 'Measure'.padEnd(62) + 'Target'.padStart(9) + 'Tol'.padStart(8) + 'Engine'.padStart(13) + '  Within');
    let notEmitted = 0;
    for (const m of MEASURES.filter((x) => x.tier === tier)) {
      const has = EMITTED.test(m.key);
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
    if (notEmitted > 0) console.log(`  ${notEmitted} further measures: not emitted`);
    console.log('');
  }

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
  let blockCorrelation = NaN;
  console.log(`Same players, per-36 correlation with ${TOUCH_SEASONS[TOUCH_SEASONS.length - 1]} (${matched.length} players), and real year to year (${repeat.length}):`);
  for (const s of ['fga', ...STATS] as const) {
    const real36 = (g: NonNullable<ReturnType<typeof latest.get>>) => (g[s] ?? 0) / g.min!;
    const own = matched.map((p): [number, number] => [real36(latest.get(p.id)!), (s === 'fga' ? p.fga : p.stats[s]) / p.minutes]);
    const yearly = repeat.map((id): [number, number] => [real36(previous.get(id)!), real36(latest.get(id)!)]);
    console.log(`  ${s.padEnd(5)} engine ${correlate(own).toFixed(2)}  real ${correlate(yearly).toFixed(2)}`);
    if (s === 'blk') blockCorrelation = correlate(own);
  }
  console.log('');

  const measure = (key: string) => MEASURES.find((m) => m.key === key)!.value(engine);
  const passSteals = tally.get('half.steal.bad_pass');
  const openHalf = (kind: 'threes' | 'twos') => (100 * tally.get(`half.${kind}.6+ft`))
    / Object.values(BAND_OF).reduce((s, d) => s + tally.get(`half.${kind}.${d}`), 0);
  const found: Record<string, number> = {
    tov: box.tov / games, stl: box.stl / games, blk: box.blk / games, fta: box.fta / games, blkCorr: blockCorrelation,
    passShare: (100 * passSteals) / (passSteals + tally.get('half.steal.lost_ball')),
    topStl: measure('top.stl'), topBlk: measure('top.blk'), stealShare: 100 * measure('team.stealShare'), andOne: 100 * measure('andOneRate'),
    openThrees: openHalf('threes'), openTwos: openHalf('twos'), lateEfg: 100 * measure('efg.shotClock.4-0'),
  };
  Object.assign(found, {
    orb: box.orb / games, drb: box.drb / games, share: 100 * measure('rebound.share.all'), shareShort: 100 * measure('rebound.share.short'),
    shareThree: 100 * measure('rebound.share.three'), shareBlocked: 100 * measure('rebound.share.blocked'), topOrb: measure('top.oreb'),
    drbGuard: measure('pos.PG.dreb'), drbCenter: measure('pos.C.dreb'), ownShot: measure('after.oreb.own'), looseBall: engine.foulLooseBall / games,
    breakPoints: measure('play.points.Transition'), breakLost: 100 * measure('play.turnovers.Transition'), afterSteal: measure('after.steal.4'),
    afterRebound: measure('after.dreb.7'), breakShare: 100 * measure('play.share.Transition'), touches: measure('volume.frontCourtTouches'),
  });
  const share = (type: string) => 100 * measure(`play.share.${type}`);
  Object.assign(found, {
    spotUp: share('Spotup'), isolation: share('Isolation'), handler: share('PRBallHandler'), rollMan: share('PRRollMan'), cut: share('Cut'),
    handoff: share('Handoff'), postUp: share('Postup'), offScreen: share('OffScreen'),
    pullUps: engine.pullUpFga / games, catchShoot: engine.catchShootFga / games, drives: engine.drives / games,
    postTouches: engine.postTouches / games, paintTouches: engine.paintTouches / games, offFouls: engine.foulOffensive / games, charges: engine.foulCharge / games,
  });
  const printGate = (name: string, gate: typeof DEFENSE_GATE) => {
    console.log(`${name}, per team-game unless noted`);
    let passed = true;
    for (const [key, label, reference, low, high] of gate) {
      const ok = found[key] >= low && found[key] <= high;
      passed &&= ok;
      console.log('  ' + label.padEnd(57) + found[key].toFixed(2).padStart(6) + `   reference ${reference}`.padEnd(24) + `accept ${low}-${high}`.padEnd(20) + (ok ? 'ok' : 'MISS'));
    }
    console.log(`  ${passed ? 'GATE PASSED' : 'GATE FAILED'}\n`);
  };
  printGate('DEFENSE GATE (S4.4)', DEFENSE_GATE);
  printGate('LIVE-BALL GATE (S4.5a)', LIVE_BALL_GATE);
  printGate('PLAYS GATE (S4.5b)', PLAYS_GATE);
  const [points, attempts, margin] = [box.pts / games, box.fga / games, box.margin / (games / 2)];
  const inside = points >= LIMITS.points[0] && points <= LIMITS.points[1] && margin <= LIMITS.margin && attempts <= LIMITS.attempts;
  console.log(`Whole-game limits: ${points.toFixed(1)} points (${LIMITS.points.join('-')}), margin ${margin.toFixed(1)} (at most ${LIMITS.margin}), ${attempts.toFixed(1)} attempts (at most ${LIMITS.attempts.toFixed(1)}): ${inside ? 'inside' : 'OUTSIDE'}`);
  const each = (key: string) => (plays.get(key) / games).toFixed(2);
  console.log(`Rebounds of missed last free throws: defense ${each('reb.ft.def')}, offense ${each('reb.ft.off')}. Team rebounds: offense ${each('teamReb.off')}, defense ${each('teamReb.def')}. Loose-ball fouls in the penalty: ${each('looseBallPenalty')}`);
  console.log(`Breaks ${each('break.possessions')} per team-game, ${(plays.get('break.points') / plays.get('break.possessions')).toFixed(3)} points each against ${(plays.get('half.points') / plays.get('half.possessions')).toFixed(3)} for other possessions; ${((100 * plays.get('break.finished')) / plays.get('break.possessions')).toFixed(0)}% end before the defense is back`);
  console.log(`Shots on a break: ${((100 * plays.get('break.rim')) / plays.get('break.fga')).toFixed(0)}% at the rim, ${((100 * plays.get('break.threes')) / plays.get('break.fga')).toFixed(0)}% threes`);
  const zone = (...names: string[]) => `${((100 * names.reduce((s, n) => s + plays.get(`shots.${n}`), 0)) / plays.get('shots')).toFixed(1)}%`;
  console.log(`Shots: ${zone('rim')} at the rim, ${zone('short_midrange')} short midrange, ${zone('long_midrange')} long midrange, ${zone('corner_three', 'above_break_three', 'deep_three')} threes (NBA 28.7, 23.1, 7.3, 40.9)`);
  const screens = plays.get('screens');
  console.log(`On-ball screens: ${(screens / tally.get('halfCourt')).toFixed(2)} per half-court possession (2015-16: 1.05); dropped ${((100 * plays.get('screens.drop')) / screens).toFixed(0)}%, switched ${((100 * plays.get('screens.switch')) / screens).toFixed(0)}% (10% then), trapped ${((100 * plays.get('screens.trap')) / screens).toFixed(0)}%; help within 3 s ${((100 * plays.get('screens.helped')) / screens).toFixed(0)}% (48% then). Screen assists ${each('screenAssists')}`);
  console.log(`Caught per team-game: ${['roll', 'pop', 'handoff', 'off_screen', 'cut', 'post'].map((k) => `${k.replace('_', ' ')} ${each(`caught.${k}`)}`).join(', ')}`);
  console.log(`Post touches end in: a shot ${((100 * plays.get('postTouchFga')) / plays.get('postTouches')).toFixed(0)}%, a pass ${((100 * plays.get('postTouchPasses')) / plays.get('postTouches')).toFixed(0)}%, a turnover ${((100 * plays.get('postTouchTov')) / plays.get('postTouches')).toFixed(0)}%, a foul ${((100 * plays.get('postTouchFouls')) / plays.get('postTouches')).toFixed(0)}% (NBA 45, 36, 6, 7)`);
  console.log('Plays by label:');
  console.log('  ' + 'Label'.padEnd(25) + 'Per team-game'.padStart(14) + 'Share'.padStart(8) + 'Points per play'.padStart(17) + 'Lost'.padStart(8));
  for (const [label, p] of [...plays.plays].sort((a, b) => b[1].n - a[1].n)) {
    const share = label === 'misc' || label === 'putback' ? '-' : `${((100 * p.n) / plays.typedPlays).toFixed(1)}%`;
    console.log('  ' + label.padEnd(25) + (p.n / games).toFixed(2).padStart(14) + share.padStart(8) + (p.points / p.n).toFixed(3).padStart(17) + `${((100 * p.lost) / p.n).toFixed(1)}%`.padStart(8));
  }
  console.log('');
  console.log(`Average margin ${(box.margin / (games / 2)).toFixed(1)}, ${(box.pf / games).toFixed(1)} personal fouls per team-game`);
  console.log('Per team-game'.padEnd(44) + 'All'.padStart(7) + 'Half'.padStart(8) + 'Transition'.padStart(12));
  for (const [key, label] of [
    ['turnover', 'Turnovers'], ['steal.bad_pass', 'Steals off a pass'], ['steal.lost_ball', 'Steals off the dribble'],
    ['tovBadPassOut', 'Bad passes, not stolen'], ['tovBallOut', 'Other balls out of bounds'], ['tovTravel', 'Travels'],
    ['foulOffensive', 'Offensive fouls'], ['tovShotClock', 'Shot-clock violations'],
    ['foulMade', 'Shooting fouls on a make'], ['foulMissedTwo', 'Shooting fouls on a missed two'], ['foulMissedThree', 'Shooting fouls on a missed three'],
    ['foulNonShooting', 'Other fouls, loose balls included'], ['foulLooseBall', '  of those, loose-ball fouls'], ['foulPenalty', '  of those, in the penalty'], ['foulIntentional', 'Intentional fouls'],
    ['fta.shot', 'Free throws from shooting fouls'], ['fta.penalty', 'Free throws from the penalty'], ['fta.intentional', 'Free throws from intentional fouls'],
    ['block', 'Blocks'], ['block.rim', '  at the rim'], ['block.short_midrange', '  short midrange'], ['block.long_midrange', '  long midrange'], ['blkThree', '  threes'],
  ]) {
    console.log('  ' + label.padEnd(42) + per(key).padStart(7) + per(`half.${key}`).padStart(8) + per(`transition.${key}`).padStart(12));
  }
  const part = (a: string, b: string) => `${((100 * tally.get(a)) / tally.get(b)).toFixed(0)}%`;
  console.log(`Help came on ${part('helped.beaten', 'won.beaten')} of drives that beat the defender and ${part('helped.half', 'won.half')} of those that got half a step; helpers made ${part('block.byHelper', 'block')} of blocks`);
  const covered = Object.values(BAND_OF).reduce((s, d) => s + engine[`defenderDistance.${d}.fga`], 0);
  console.log(`Openness covers ${((100 * covered) / box.fga).toFixed(0)}% of attempts\n`);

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
