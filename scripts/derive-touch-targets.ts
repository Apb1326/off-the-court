/**
 * S4.1 touch-engine targets.
 *
 * Writes docs/TOUCH_TARGETS.md from the normalized NBA contracts and the
 * 2015-16 event summary (pipeline/summarize_event_data.py). Pure function of
 * that data: no RNG, no timestamps, every rate from summed counts.
 *
 * Tiers and floors are fixed before any engine tuning. The first version predates
 * the engine baseline (scripts/measure-touch-baseline.ts); the review changes to
 * it do not. docs/PROJECT_STATUS.md lists them.
 *
 * Run: node --import tsx scripts/derive-touch-targets.ts [--check]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  listPbpGameIds,
  loadBoxAdvanced,
  loadHustle,
  loadManifest,
  loadPassPairs,
  loadPbpGame,
  loadPlayTypes,
  loadPlayers,
  loadShotContext,
  loadShotEvents,
  loadTracking,
} from '../src/data/nba/load';
import { NBA_POSITION_FALLBACK, NBA_PRIMARY_POSITION_MAP } from '../src/data/nba/position-mapping';
import { classifyShot } from '../src/data/nba/shot-classification';
import type { PbpActionRow, ShotLine } from '../src/data/nba/types';

export const TOUCH_SEASONS = ['2023-24', '2024-25', '2025-26'] as const;
/** The one minutes filter, applied to a single season, real or simulated. */
export const MIN_SEASON_MINUTES = 1000;
export const TOP_N = 15;
export const USAGE_FIFTHS = 5;
const SPREAD_STATS = ['stl', 'blk', 'oreb', 'dreb', 'ast'] as const;
type SpreadStat = (typeof SPREAD_STATS)[number];
const POSITIONS = ['PG', 'SG', 'SF', 'PF', 'C'] as const;

/** Additive counts. Pooling seasons is adding these maps. */
export type Counts = Record<string, number>;
type Tier = 'ENFORCED' | 'VALIDATION' | 'INFORMATIONAL';
type Format = 'number' | 'share';

export interface Measure {
  key: string;
  label: string;
  section: string;
  tier: Tier;
  format: Format;
  /** Tolerance floor. Required for ENFORCED and VALIDATION. */
  floor?: number;
  value(c: Counts): number;
}

function add(c: Counts, key: string, amount: number): void {
  c[key] = (c[key] ?? 0) + amount;
}

function get(c: Counts, key: string): number {
  const v = c[key];
  if (v === undefined) throw new Error(`count ${key} was never collected`);
  return v;
}

// ---------------------------------------------------------------- spread
// Shared by the real derivation and the engine baseline, so both sides are
// measured by the same code.

export interface PlayerSeason {
  id: string;
  position: string;
  minutes: number;
  fga: number;
  /** An input known apart from this season's attempts, never the season's own rate. */
  usage: number;
  stats: Record<SpreadStat, number>;
}

/** Player totals with one team. A traded player has one line per team. */
export interface TeamLine {
  teamId: string;
  points: number;
  steals: number;
  /** Team totals in the games this player appeared in, so absences do not count. */
  teamPoints: number;
  teamSteals: number;
}

/** Add one team-game: every player who appeared shares the same denominators. */
export function addTeamGame(
  lines: Map<string, TeamLine>, teamId: string, players: Map<string, { points: number; steals: number }>,
): void {
  const box = [...players.values()];
  const points = box.reduce((s, p) => s + p.points, 0);
  const steals = box.reduce((s, p) => s + p.steals, 0);
  for (const [id, p] of players) {
    const key = `${teamId}|${id}`;
    const l = lines.get(key) ?? { teamId, points: 0, steals: 0, teamPoints: 0, teamSteals: 0 };
    l.points += p.points;
    l.steals += p.steals;
    l.teamPoints += points;
    l.teamSteals += steals;
    lines.set(key, l);
  }
}

export function spreadCounts(players: PlayerSeason[], teamLines: TeamLine[]): Counts {
  const c: Counts = {};
  const eligible = players
    .filter((p) => p.minutes >= MIN_SEASON_MINUTES)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  add(c, 'eligible', eligible.length);
  for (const stat of SPREAD_STATS) {
    const top = [...eligible]
      .sort((a, b) => b.stats[stat] / b.minutes - a.stats[stat] / a.minutes)
      .slice(0, TOP_N);
    for (const p of top) {
      add(c, `top.${stat}`, p.stats[stat]);
      add(c, `top.${stat}.min`, p.minutes);
    }
    for (const p of eligible) add(c, `pos.${p.position}.${stat}`, p.stats[stat]);
  }
  for (const p of eligible) {
    add(c, `pos.${p.position}.min`, p.minutes);
    const x = p.usage;
    const y = p.fga / p.minutes;
    add(c, 'corr.n', 1);
    add(c, 'corr.x', x);
    add(c, 'corr.y', y);
    add(c, 'corr.xx', x * x);
    add(c, 'corr.yy', y * y);
    add(c, 'corr.xy', x * y);
  }
  const byUsage = [...eligible].sort((a, b) => a.usage - b.usage);
  const cut = (k: number) => Math.floor((k * byUsage.length) / USAGE_FIFTHS);
  for (let k = 0; k < USAGE_FIFTHS; k++) {
    for (const p of byUsage.slice(cut(k), cut(k + 1))) {
      add(c, `usage.${k + 1}.fga`, p.fga);
      add(c, `usage.${k + 1}.min`, p.minutes);
    }
  }
  const teams = new Map<string, TeamLine[]>();
  for (const line of teamLines) teams.set(line.teamId, [...(teams.get(line.teamId) ?? []), line]);
  for (const id of [...teams.keys()].sort()) {
    const lines = teams.get(id)!;
    const scorer = lines.reduce((best, l) => (l.points > best.points ? l : best));
    const thief = lines.reduce((best, l) => (l.steals > best.steals ? l : best));
    add(c, 'team.points', scorer.teamPoints);
    add(c, 'team.points.leader', scorer.points);
    add(c, 'team.steals', thief.teamSteals);
    add(c, 'team.steals.leader', thief.steals);
  }
  return c;
}

function correlation(c: Counts): number {
  const n = get(c, 'corr.n');
  const x = get(c, 'corr.x');
  const y = get(c, 'corr.y');
  const cov = n * get(c, 'corr.xy') - x * y;
  return cov / Math.sqrt((n * get(c, 'corr.xx') - x * x) * (n * get(c, 'corr.yy') - y * y));
}

// -------------------------------------------------------------- measures

const DISTANCES = ['0-2ft', '2-4ft', '4-6ft', '6+ft'] as const;
const TOUCH_TIMES = ['<2s', '2-6s', '6+s'] as const;
const DRIBBLES = ['0', '1', '2', '3-6', '7+'] as const;
const CLOCKS = ['24-22', '22-18', '18-15', '15-7', '7-4', '4-0'] as const;
const FAMILIES = [
  ['defenderDistance', 'Defender distance', DISTANCES],
  ['touchTime', 'Touch time', TOUCH_TIMES],
  ['dribbles', 'Dribbles before the shot', DRIBBLES],
  ['shotClock', 'Shot clock', CLOCKS],
] as const;

const VOLUME: [key: string, label: string, source: string][] = [
  ['touches', 'Touches, whole court', 'possessions.touches'],
  ['frontCourtTouches', 'Front-court touches', 'possessions.frontCtTouches'],
  ['passes', 'Passes made, whole court', 'passing.passesMade'],
  ['drives', 'Drives', 'drives.drives'],
  ['driveFga', 'Shots on drives', 'drives.driveFga'],
  ['drivePasses', 'Passes on drives', 'drives.drivePasses'],
  ['driveTov', 'Turnovers on drives', 'drives.driveTov'],
  ['driveFouls', 'Fouls drawn on drives', 'drives.drivePf'],
  ['catchShootFga', 'Catch-and-shoot attempts', 'catchShoot.catchShootFga'],
  ['pullUpFga', 'Pull-up attempts', 'pullUpShot.pullUpFga'],
  ['paintTouches', 'Paint touches', 'possessions.paintTouches'],
  ['postTouches', 'Post touches', 'possessions.postTouches'],
  ['elbowTouches', 'Elbow touches', 'possessions.elbowTouches'],
  ['potentialAst', 'Potential assists', 'passing.potentialAst'],
  ['secondaryAst', 'Secondary assists', 'passing.secondaryAst'],
];

/** What defenders do, counted from play-by-play rows (S4.4). All INFORMATIONAL. */
const DEFENSE: [key: string, label: string][] = [
  ['foulMade', 'Shooting fouls on a make'],
  ['foulMissedTwo', 'Shooting fouls on a missed two'],
  ['foulMissedThree', 'Shooting fouls on a missed three'],
  ['foulPersonal', 'Personal fouls away from a shot'],
  ['foulLooseBall', 'Loose-ball fouls'],
  ['foulPenalty', 'Personal and loose-ball fouls that gave free throws'],
  ['foulOffensive', 'Offensive fouls, charges included'],
  ['tovBadPassOut', 'Turnovers: bad pass out of bounds'],
  ['tovBallOut', 'Turnovers: other ball or player out of bounds'],
  ['tovTravel', 'Turnovers: travel, double dribble or carry'],
  ['tovShotClock', 'Turnovers: shot clock'],
  ['blk0to3', 'Blocks, twos from 0-3 feet'],
  ['blk4to9', 'Blocks, twos from 4-9 feet'],
  ['blkLongTwo', 'Blocks, twos from 10 feet or more'],
  ['blkThree', 'Blocks, threes'],
];
const TURNOVER_KINDS: Record<string, string> = {
  'Out of Bounds - Bad Pass Turnover': 'tovBadPassOut',
  'Out of Bounds Lost Ball Turnover': 'tovBallOut', 'Step Out of Bounds Turnover': 'tovBallOut',
  Traveling: 'tovTravel', 'Double Dribble': 'tovTravel', 'Discontinue Dribble': 'tovTravel', 'Palming Turnover': 'tovTravel',
  'Shot Clock Turnover': 'tovShotClock',
};

/** Kinds of missed field goal, by the shot's listed distance. Blocked shots are their own group. */
export const MISS_KINDS = [
  ['short', '0-3 ft'], ['paint', '4-9 ft'], ['longTwo', 'longer twos'], ['three', 'threes'], ['blocked', 'blocked shots'],
] as const;
export type MissKind = (typeof MISS_KINDS)[number][0];
const SIDES = [['off', 'Offensive'], ['def', 'Defensive']] as const;

/** Shots this soon after winning the ball: event, seconds, label. */
const AFTER = [
  ['oreb', 3, "a player's offensive rebound"], ['steal', 4, 'a steal'], ['steal', 7, 'a steal'],
  ['dreb', 4, "a player's defensive rebound"], ['dreb', 7, "a player's defensive rebound"],
] as const;

/** Synergy's play types, "Misc" left out of every share. */
const SYNERGY: [key: string, label: string][] = [
  ['Spotup', 'Spot-up'], ['Transition', 'Transition'], ['PRBallHandler', 'Pick-and-roll, ball handler'], ['Isolation', 'Isolation'],
  ['Cut', 'Cut'], ['PRRollMan', 'Pick-and-roll, roll man'], ['Handoff', 'Handoff'], ['Postup', 'Post-up'], ['OffScreen', 'Off screen'],
];

const TOUCH_RESULTS = [['Fga', 'a shot'], ['Passes', 'a pass'], ['Tov', 'a turnover'], ['Fouls', 'a foul']] as const;

/** Fixed before tuning. Anything absent here is INFORMATIONAL. */
const TIERS: Record<string, { tier: 'ENFORCED' | 'VALIDATION'; floor: number }> = {
  'volume.frontCourtTouches': { tier: 'ENFORCED', floor: 8 },
  'volume.drives': { tier: 'ENFORCED', floor: 1.5 },
  'volume.catchShootFga': { tier: 'ENFORCED', floor: 1 },
  'volume.potentialAst': { tier: 'ENFORCED', floor: 1.5 },
  'steals.badPass': { tier: 'ENFORCED', floor: 0.4 },
  'open.threes': { tier: 'ENFORCED', floor: 0.03 },
  'andOneRate': { tier: 'ENFORCED', floor: 0.005 },
  'top.stl': { tier: 'ENFORCED', floor: 0.15 },
  'top.oreb': { tier: 'ENFORCED', floor: 0.3 },
  'top.blk': { tier: 'ENFORCED', floor: 0.2 },
  'top.ast': { tier: 'ENFORCED', floor: 0.4 },
  'usage.gap': { tier: 'ENFORCED', floor: 1 },
  'team.scorerShare': { tier: 'ENFORCED', floor: 0.01 },

  'volume.pullUpFga': { tier: 'VALIDATION', floor: 1.5 },
  'steals.lostBall': { tier: 'VALIDATION', floor: 0.4 },
  'open.twos': { tier: 'VALIDATION', floor: 0.015 },
  'clock.late': { tier: 'VALIDATION', floor: 0.015 },
  'volume.secondaryAst': { tier: 'VALIDATION', floor: 0.3 },
  'drive.passShare': { tier: 'VALIDATION', floor: 0.02 },
  'pass.topReceiverShare': { tier: 'VALIDATION', floor: 0.02 },
  'share.touchTime.<2s': { tier: 'VALIDATION', floor: 0.015 },
  'share.dribbles.0': { tier: 'VALIDATION', floor: 0.015 },
  'efg.defenderDistance.0-2ft': { tier: 'VALIDATION', floor: 0.015 },
  'efg.defenderDistance.6+ft': { tier: 'VALIDATION', floor: 0.015 },
  'top.dreb': { tier: 'VALIDATION', floor: 0.4 },
  'pos.PG.dreb': { tier: 'VALIDATION', floor: 0.3 },
  'team.stealShare': { tier: 'VALIDATION', floor: 0.015 },
  'usage.correlation': { tier: 'VALIDATION', floor: 0.05 },
};

function buildMeasures(): Measure[] {
  const out: Measure[] = [];
  const push = (
    section: string, key: string, label: string, format: Format, value: (c: Counts) => number,
  ) => {
    const t = TIERS[key];
    out.push({ key, label, section, format, value, tier: t?.tier ?? 'INFORMATIONAL', floor: t?.floor });
  };
  const ratio = (num: string, den: string, scale = 1) => (c: Counts) => (scale * get(c, num)) / get(c, den);

  for (const [key, label] of VOLUME) push('Volume per team-game', `volume.${key}`, label, 'number', ratio(key, 'teamGames'));
  push('Volume per team-game', 'steals.badPass', 'Steals off a bad pass', 'number', ratio('badPassSteals', 'teamGames'));
  push('Volume per team-game', 'steals.lostBall', 'Steals off a lost ball', 'number', ratio('lostBallSteals', 'teamGames'));
  for (const [key, label] of DEFENSE) push('Defense per team-game', `defense.${key}`, label, 'number', ratio(key, 'teamGames'));
  for (const [value, family] of [[2, 'twos'], [3, 'threes']] as const) {
    push('Defense per team-game', `foulRate.made.${value}`, `Made ${family} that drew a shooting foul`, 'share', ratio(`andOne${value}`, `made${value}`));
    push('Defense per team-game', `foulRate.missed.${value}`, `Unmade ${family} that drew a shooting foul, blocks left out`, 'share', (c) => {
      const fouled = get(c, value === 2 ? 'foulMissedTwo' : 'foulMissedThree');
      return fouled / (fouled + get(c, `openMiss${value}`));
    });
  }
  push('Per touch and per drive', 'touch.seconds', 'Seconds per touch', 'number', ratio('possessionSeconds', 'touches'));
  push('Per touch and per drive', 'touch.dribbles', 'Dribbles per touch', 'number', ratio('dribbleTotal', 'touches'));
  push('Per touch and per drive', 'drive.shotShare', 'Drives ending in a shot', 'share', ratio('driveFga', 'drives'));
  push('Per touch and per drive', 'drive.passShare', 'Drives ending in a pass', 'share', ratio('drivePasses', 'drives'));
  push('Per touch and per drive', 'drive.tovShare', 'Drives ending in a turnover', 'share', ratio('driveTov', 'drives'));

  for (const [family, familyLabel, buckets] of FAMILIES) {
    for (const b of buckets) {
      push(`Shot context: ${familyLabel.toLowerCase()}`, `share.${family}.${b}`, `${b}, share of attempts`, 'share', (c) =>
        get(c, `${family}.${b}.fga`) / buckets.reduce((s, x) => s + get(c, `${family}.${x}.fga`), 0));
    }
    for (const b of buckets) {
      push(`Shot context: ${familyLabel.toLowerCase()}`, `efg.${family}.${b}`, `${b}, eFG%`, 'share', (c) =>
        (get(c, `${family}.${b}.fgm`) + 0.5 * get(c, `${family}.${b}.fg3m`)) / get(c, `${family}.${b}.fga`));
    }
  }
  for (const [kind, label] of [['threes', 'threes'], ['twos', 'twos']] as const) {
    push('Shot context: defender distance', `open.${kind}`, `6+ft, share of ${label}`, 'share', (c) =>
      get(c, `${kind}.6+ft`) / DISTANCES.reduce((s, d) => s + get(c, `${kind}.${d}`), 0));
  }
  push('Shot context: shot clock', 'clock.late', 'Under 7 seconds, share of attempts', 'share', (c) =>
    (get(c, 'shotClock.7-4.fga') + get(c, 'shotClock.4-0.fga')) / CLOCKS.reduce((s, b) => s + get(c, `shotClock.${b}.fga`), 0));
  push('Shot context: short midrange', 'shortMid.jumperShare', 'Short-midrange attempts from 10 feet or more', 'share', ratio('shortMid.jumper', 'shortMid'));
  for (const d of DISTANCES) {
    for (const b of DRIBBLES) {
      push('Shot context: defender distance by dribbles', `share.cross.${d}.${b}`, `${d}, ${b} dribbles, share within distance`, 'share', (c) =>
        get(c, `cross.${d}.${b}.fga`) / DRIBBLES.reduce((s, x) => s + get(c, `cross.${d}.${x}.fga`), 0));
      push('Shot context: defender distance by dribbles', `efg.cross.${d}.${b}`, `${d}, ${b} dribbles, eFG%`, 'share', (c) =>
        (get(c, `cross.${d}.${b}.fgm`) + 0.5 * get(c, `cross.${d}.${b}.fg3m`)) / get(c, `cross.${d}.${b}.fga`));
    }
  }

  const names: Record<SpreadStat, string> = {
    stl: 'Steals', blk: 'Blocks', oreb: 'Offensive rebounds', dreb: 'Defensive rebounds', ast: 'Assists',
  };
  for (const s of SPREAD_STATS) {
    push('Player spread', `top.${s}`, `${names[s]} per 36, top ${TOP_N}`, 'number', ratio(`top.${s}`, `top.${s}.min`, 36));
  }
  push('Player spread', 'team.stealShare', "Team steal leader's share of team steals", 'share', ratio('team.steals.leader', 'team.steals'));
  push('Player spread', 'team.scorerShare', "Top scorer's share of team points", 'share', ratio('team.points.leader', 'team.points'));
  const usageRate = (k: number) => ratio(`usage.${k}.fga`, `usage.${k}.min`, 36);
  for (let k = 1; k <= USAGE_FIFTHS; k++) push('Player spread', `usage.${k}`, `Attempts per 36, usage fifth ${k} of ${USAGE_FIFTHS}`, 'number', usageRate(k));
  push('Player spread', 'usage.gap', 'Attempts per 36, top usage fifth minus bottom fifth', 'number', (c) => usageRate(USAGE_FIFTHS)(c) - usageRate(1)(c));
  push('Player spread', 'usage.correlation', 'Correlation of usage with attempts per minute', 'number', correlation);
  push('Player spread', 'pass.topReceiverShare', "Share of a passer's passes to their most frequent receiver", 'share', ratio('topReceiverPasses', 'pairPasses'));
  for (const s of SPREAD_STATS) {
    for (const p of POSITIONS) {
      push('Per 36 by position', `pos.${p}.${s}`, `${names[s]}, ${p}`, 'number', ratio(`pos.${p}.${s}`, `pos.${p}.min`, 36));
    }
  }

  // Rebounds, second chances, transition and play types (S4.5). All INFORMATIONAL.
  const offenseShare = (kinds: readonly string[]) => (c: Counts) => {
    const won = kinds.reduce((s, k) => s + get(c, `reb.${k}.off`), 0);
    return won / (won + kinds.reduce((s, k) => s + get(c, `reb.${k}.def`), 0));
  };
  push('Rebounds', 'rebound.share.all', "Offense's share of live rebounds, missed field goals", 'share', offenseShare(MISS_KINDS.map(([k]) => k)));
  for (const [k, label] of MISS_KINDS) push('Rebounds', `rebound.share.${k}`, `The same, ${label}`, 'share', offenseShare([k]));
  push('Rebounds', 'rebound.team.off', 'Offensive team rebounds, live ball', 'number', ratio('teamReb.off', 'teamGames'));
  push('Rebounds', 'rebound.team.def', 'Defensive team rebounds, live ball', 'number', ratio('teamReb.def', 'teamGames'));
  push('Rebounds', 'rebound.ft.def', 'Defensive rebounds of a missed last free throw', 'number', ratio('reb.ft.def', 'teamGames'));
  push('Rebounds', 'rebound.ft.off', 'Offensive rebounds of a missed last free throw', 'number', ratio('reb.ft.off', 'teamGames'));
  push('Rebounds', 'rebound.looseFoul.def', 'Loose-ball fouls on a miss, by the defense', 'number', ratio('looseFoul.def', 'teamGames'));
  push('Rebounds', 'rebound.looseFoul.off', 'Loose-ball fouls on a miss, by the offense', 'number', ratio('looseFoul.off', 'teamGames'));
  for (const [side, sideLabel] of SIDES) {
    for (const [k, label] of MISS_KINDS) {
      for (const p of POSITIONS) {
        push('Rebounds per 36 by position and kind of miss', `rebound.pos.${side}.${k}.${p}`, `${sideLabel}, ${label}, ${p}`, 'number', ratio(`reb.${k}.${side}.${p}`, `floor.${p}`, 36));
      }
    }
  }
  for (const [from, within, label] of AFTER) {
    push('Shots soon after winning the ball', `after.${from}.${within}`, `Shots within ${within} s of ${label}`, 'number', ratio(`after.${from}.${within}`, 'teamGames'));
  }
  push('Shots soon after winning the ball', 'after.oreb.own', 'Within 3 s of an offensive rebound, by the rebounder', 'number', ratio('after.oreb.3.own', 'teamGames'));
  push('Shots soon after winning the ball', 'after.oreb.fgPct', 'Within 3 s of an offensive rebound, FG%', 'share', ratio('after.oreb.3.made', 'after.oreb.3'));
  push('Shots soon after winning the ball', 'after.oreb.ownFgPct', 'Within 3 s of an offensive rebound, by the rebounder, FG%', 'share', ratio('after.oreb.3.ownMade', 'after.oreb.3.own'));
  push('Shots soon after winning the ball', 'after.oreb.threes', 'Within 3 s of an offensive rebound, share that are threes', 'share', ratio('after.oreb.3.threes', 'after.oreb.3'));
  for (const [k, label] of SYNERGY) {
    push('How plays end', `play.share.${k}`, `${label}, share of plays`, 'share', (c) => get(c, `play.${k}`) / SYNERGY.reduce((s, [x]) => s + get(c, `play.${x}`), 0));
  }
  for (const [k, label] of SYNERGY) push('How plays end', `play.points.${k}`, `${label}, points per play`, 'number', ratio(`play.${k}.points`, `play.${k}`));
  push('How plays end', 'play.turnovers.Transition', 'Transition, plays lost to turnovers', 'share', ratio('play.Transition.lost', 'play.Transition'));
  for (const [block, label] of [['postTouch', 'Post touches'], ['paintTouch', 'Paint touches']] as const) {
    for (const [k, result] of TOUCH_RESULTS) push('Post and paint touches', `${block}.${k}`, `${label} ending in ${result}`, 'share', ratio(`${block}${k}`, `${block}es`));
  }
  push('Screens and offensive fouls', 'screen.assists', 'Screen assists', 'number', ratio('screenAssists', 'teamGames'));
  push('Screens and offensive fouls', 'offFoul.charge', 'Charges', 'number', ratio('foulCharge', 'teamGames'));
  push('Screens and offensive fouls', 'offFoul.other', 'Other offensive fouls, illegal screens included', 'number', ratio('foulOffensiveOther', 'teamGames'));
  push('Made baskets with a foul', 'andOneRate', 'And-one rate per made field goal', 'share', ratio('andOnes', 'madeFg'));

  const keys = new Set(out.map((m) => m.key));
  for (const key of Object.keys(TIERS)) if (!keys.has(key)) throw new Error(`tier for unknown measure ${key}`);
  return out;
}

export const MEASURES = buildMeasures();

// ------------------------------------------------------------ collection

/**
 * Fouls, turnovers and blocks. A foul's free throws share its period and clock;
 * the first one says how many it earned and whether the shot went in.
 */
function collectDefense(rows: PbpActionRow[], c: Counts): void {
  const sameTime = (a: PbpActionRow, b: PbpActionRow) => a.period === b.period && a.clockSeconds === b.clockSeconds;
  rows.forEach((r, i) => {
    if (r.actionType === 'Made Shot') add(c, `made${r.shotValue}`, 1);
    else if (r.actionType === 'Missed Shot') {
      const blocked = [rows[i - 1], rows[i + 1]].some((x) => x && sameTime(x, r) && / BLOCK \(/.test(x.description ?? ''));
      const feet = r.shotDistance ?? 0;
      if (blocked) add(c, r.shotValue === 3 ? 'blkThree' : feet <= 3 ? 'blk0to3' : feet <= 9 ? 'blk4to9' : 'blkLongTwo', 1);
      else add(c, `openMiss${r.shotValue}`, 1);
    } else if (r.actionType === 'Turnover') {
      const kind = TURNOVER_KINDS[r.subType ?? ''];
      if (kind) add(c, kind, 1);
    } else if (r.actionType === 'Foul') {
      const next: PbpActionRow[] = [];
      for (let k = i + 1; k < rows.length && sameTime(rows[k], r); k++) next.push(rows[k]);
      const first = next.find((x) => x.actionType === 'Free Throw' && / 1 of [123]$/.test(x.subType ?? '') && x.teamId !== r.teamId);
      if (r.subType === 'Shooting') {
        if (first?.subType === 'Free Throw 1 of 1') {
          add(c, 'foulMade', 1);
          const make = rows.slice(Math.max(0, i - 12), i + 12).find((x) =>
            x.actionType === 'Made Shot' && sameTime(x, r) && x.personId === first.personId);
          if (make) add(c, `andOne${make.shotValue}`, 1);
        } else if (first?.subType === 'Free Throw 1 of 2') add(c, 'foulMissedTwo', 1);
        else if (first?.subType === 'Free Throw 1 of 3') add(c, 'foulMissedThree', 1);
      } else if (r.subType === 'Personal' || r.subType === 'Loose Ball') {
        add(c, r.subType === 'Personal' ? 'foulPersonal' : 'foulLooseBall', 1);
        if (first) add(c, 'foulPenalty', 1);
      } else if (r.subType === 'Offensive' || r.subType === 'Offensive Charge') {
        add(c, 'foulOffensive', 1);
        add(c, r.subType === 'Offensive' ? 'foulOffensiveOther' : 'foulCharge', 1);
      }
    }
  });
}

const isBlockRow = (r: PbpActionRow | undefined) => / BLOCK \(/.test(r?.description ?? '');
/** A missed last free throw that leaves the ball live. Technical, flagrant and clear-path trips do not. */
const isLiveFreeThrowMiss = (r: PbpActionRow) => /^Free Throw ([123]) of \1$/.test(r.subType ?? '') && (r.description ?? '').startsWith('MISS ');

function missKind(rows: PbpActionRow[], i: number): MissKind {
  const r = rows[i];
  if ([rows[i - 1], rows[i + 1]].some((x) => isBlockRow(x) && x.clockSeconds === r.clockSeconds)) return 'blocked';
  if (r.shotValue === 3) return 'three';
  const feet = r.shotDistance ?? 0;
  return feet <= 3 ? 'short' : feet <= 9 ? 'paint' : 'longTwo';
}

/** Rebounds by kind of miss, loose-ball fouls on a miss, and the shots that soon follow a rebound or a steal. */
function collectRebounds(rows: PbpActionRow[], positions: Map<number, string>, c: Counts): void {
  let miss: { kind: MissKind | 'ft' | null; teamId: number | null } | undefined; // the last shot or free throw
  let won: { from: 'oreb' | 'dreb' | 'steal'; teamId: number; personId: number | null; period: number; clock: number } | undefined;
  rows.forEach((r, i) => {
    const clock = r.clockSeconds ?? 0;
    if (r.actionType === 'Made Shot' || r.actionType === 'Missed Shot') {
      if (won && won.teamId === r.teamId && won.period === r.period) {
        const seconds = won.clock - clock;
        for (const [from, within] of AFTER) {
          if (from !== won.from || seconds > within) continue;
          const key = `after.${from}.${within}`;
          const made = r.actionType === 'Made Shot' ? 1 : 0;
          add(c, key, 1);
          add(c, `${key}.made`, made);
          if (r.shotValue === 3) add(c, `${key}.threes`, 1);
          if (r.personId === won.personId) {
            add(c, `${key}.own`, 1);
            add(c, `${key}.ownMade`, made);
          }
        }
      }
      won = undefined;
      miss = { kind: r.actionType === 'Missed Shot' ? missKind(rows, i) : null, teamId: r.teamId };
    } else if (r.actionType === 'Free Throw') {
      miss = { kind: isLiveFreeThrowMiss(r) ? 'ft' : null, teamId: r.teamId };
    } else if (r.actionType === 'Rebound') {
      // A team rebound carries the team's id in place of the player's.
      const isTeam = r.teamId === null;
      const teamId = isTeam ? r.personId : r.teamId;
      if (!miss?.kind) return;
      const side = miss.teamId === teamId ? 'off' : 'def';
      if (isTeam && clock <= 0.5) return; // bookkeeping at the end of a period
      add(c, `reb.${miss.kind}.${side}`, 1);
      if (isTeam && miss.kind !== 'ft') add(c, `teamReb.${side}`, 1);
      if (!isTeam && miss.kind !== 'ft') {
        const position = NBA_PRIMARY_POSITION_MAP[positions.get(r.personId!) ?? ''] ?? NBA_POSITION_FALLBACK;
        add(c, `reb.${miss.kind}.${side}.${position}`, 1);
      }
      won = isTeam || (side === 'off' && miss.kind === 'ft') ? undefined
        : { from: side === 'off' ? 'oreb' : 'dreb', teamId: teamId!, personId: r.personId, period: r.period, clock };
    } else if (/ STEAL \(/.test(r.description ?? '') && r.teamId !== null) {
      won = { from: 'steal', teamId: r.teamId, personId: r.personId, period: r.period, clock };
    } else if (r.actionType === 'Foul' && r.subType === 'Loose Ball' && miss?.kind) {
      // It came on the miss when a team rebound shares its clock.
      const onMiss = rows.slice(Math.max(0, i - 6), i + 7).some((x) =>
        x.actionType === 'Rebound' && x.teamId === null && x.period === r.period && x.clockSeconds === r.clockSeconds);
      if (onMiss) add(c, `looseFoul.${miss.teamId === r.teamId ? 'off' : 'def'}`, 1);
    }
  });
}

function collectPlayByPlay(season: string, c: Counts, positions: Map<number, string>): TeamLine[] {
  const lines = new Map<string, TeamLine>();
  for (const key of ['teamGames', 'madeFg', 'andOnes', 'steals', 'badPassSteals', 'lostBallSteals',
    ...DEFENSE.map(([k]) => k), 'andOne2', 'andOne3', 'made2', 'made3', 'openMiss2', 'openMiss3']) add(c, key, 0);
  for (const gameId of listPbpGameIds(season)) {
    add(c, 'teamGames', 2);
    const rows = loadPbpGame(season, gameId).rows;
    // A player appeared if any row names them; that is also where their stats are.
    const box = new Map<number, Map<string, { points: number; steals: number }>>();
    const line = (teamId: number, personId: number) => {
      const team = box.get(teamId) ?? box.set(teamId, new Map()).get(teamId)!;
      const id = String(personId);
      return team.get(id) ?? team.set(id, { points: 0, steals: 0 }).get(id)!;
    };
    collectDefense(rows, c);
    collectRebounds(rows, positions, c);
    let lastMade: { personId: number | null; period: number; clock: number } | null = null;
    rows.forEach((r, i) => {
      const description = r.description ?? '';
      if (r.teamId !== null && r.personId) line(r.teamId, r.personId);
      if (r.actionType === 'Made Shot') {
        add(c, 'madeFg', 1);
        lastMade = { personId: r.personId, period: r.period, clock: r.clockSeconds ?? -1 };
        if (r.teamId !== null && r.personId !== null) line(r.teamId, r.personId).points += r.shotValue ?? 0;
      } else if (r.actionType === 'Free Throw') {
        if (!description.startsWith('MISS ') && r.teamId !== null && r.personId !== null) {
          line(r.teamId, r.personId).points += 1;
        }
        // Same and-one proxy as derive-league-targets.ts.
        if (r.subType === 'Free Throw 1 of 1' && lastMade !== null && r.personId !== null &&
            r.personId === lastMade.personId && r.period === lastMade.period &&
            lastMade.clock - (r.clockSeconds ?? -1) <= 10) {
          add(c, 'andOnes', 1);
          lastMade = null;
        }
      } else if (/ STEAL \(\d+ STL\)/.test(description) && r.teamId !== null && r.personId !== null) {
        line(r.teamId, r.personId).steals += 1;
        add(c, 'steals', 1);
        // The steal is its own row next to the turnover, at the same clock.
        const turnover = [rows[i - 1], rows[i + 1]].find((x) =>
          x?.actionType === 'Turnover' && x.period === r.period && x.clockSeconds === r.clockSeconds);
        if (turnover?.subType === 'Bad Pass') add(c, 'badPassSteals', 1);
        else if (turnover?.subType === 'Lost Ball') add(c, 'lostBallSteals', 1);
      }
    });
    for (const [teamId, team] of box) addTeamGame(lines, String(teamId), team);
  }
  return [...lines.values()];
}

function addShotLine(c: Counts, key: string, line: ShotLine | undefined): void {
  add(c, `${key}.fga`, line?.fga ?? 0);
  add(c, `${key}.fgm`, line?.fgm ?? 0);
  add(c, `${key}.fg3m`, line?.fg3m ?? 0);
}

/** Possession-weighted usage over every season in the window, like the engine's stored usage. */
function windowUsage(): Map<number, number> {
  const sums = new Map<number, { usage: number; poss: number }>();
  for (const season of TOUCH_SEASONS) {
    for (const row of loadBoxAdvanced(season).rows) {
      const usage = row.advanced?.usgPct;
      const poss = row.advanced?.poss;
      if (usage == null || !poss) continue;
      const s = sums.get(row.personId) ?? { usage: 0, poss: 0 };
      s.usage += usage * poss;
      s.poss += poss;
      sums.set(row.personId, s);
    }
  }
  return new Map([...sums].map(([id, s]) => [id, s.usage / s.poss]));
}

function collectSeason(season: string, usage: Map<number, number>): Counts {
  const c: Counts = {};
  const positions = new Map(loadPlayers(season).rows.map((p) => [p.personId, p.position ?? '']));
  const teamLines = collectPlayByPlay(season, c, positions);

  for (const row of loadTracking(season).rows) {
    const read = (source: string): number => {
      const [block, column] = source.split('.');
      const v = row.measures[block]?.[column];
      return typeof v === 'number' ? v : 0;
    };
    for (const [key, , source] of VOLUME) add(c, key, read(source));
    add(c, 'possessionSeconds', read('possessions.timeOfPoss') * 60);
    add(c, 'dribbleTotal', read('possessions.avgDribPerTouch') * read('possessions.touches'));
    for (const block of ['postTouch', 'paintTouch']) {
      for (const [k] of TOUCH_RESULTS) add(c, `${block}${k}`, read(`${block}.${block}${k}`));
    }
  }

  for (const row of loadHustle(season).rows) add(c, 'screenAssists', row.screenAssists ?? 0);
  for (const row of loadPlayTypes(season).rows) {
    if (row.typeGrouping !== 'offensive') continue;
    add(c, `play.${row.playType}`, row.poss ?? 0);
    add(c, `play.${row.playType}.points`, row.pts ?? 0);
    add(c, `play.${row.playType}.lost`, (row.poss ?? 0) * (row.tovPossPct ?? 0));
  }

  for (const row of loadShotContext(season).rows) {
    add(c, 'shotContextFga', row.total.fga);
    for (const [family, , buckets] of FAMILIES) {
      const lines = row[family] as Partial<Record<string, ShotLine>>;
      for (const b of buckets) addShotLine(c, `${family}.${b}`, lines[b]);
    }
    for (const d of DISTANCES) {
      add(c, `threes.${d}`, row.defenderDistance[d]?.fg3a ?? 0);
      add(c, `twos.${d}`, row.defenderDistance[d]?.fg2a ?? 0);
      for (const b of DRIBBLES) addShotLine(c, `cross.${d}.${b}`, row.byDefenderDistance[d]?.dribbles?.[b]);
    }
  }

  for (const shot of loadShotEvents(season).rows) {
    if (classifyShot(shot) !== 'short_midrange') continue;
    add(c, 'shortMid', 1);
    if ((shot.shotDistance ?? 0) >= 10) add(c, 'shortMid.jumper', 1);
  }

  const box = loadBoxAdvanced(season).rows;
  const players: PlayerSeason[] = box.map((row) => {
    const g = row.perGame;
    const total = (v: number | null) => (v ?? 0) * (g.gp ?? 0);
    add(c, 'boxFga', total(g.fga));
    return {
      id: String(row.personId),
      position: NBA_PRIMARY_POSITION_MAP[positions.get(row.personId) ?? ''] ?? NBA_POSITION_FALLBACK,
      minutes: total(g.min),
      fga: total(g.fga),
      usage: usage.get(row.personId) ?? 0,
      stats: { stl: total(g.stl), blk: total(g.blk), oreb: total(g.oreb), dreb: total(g.dreb), ast: total(g.ast) },
    };
  });
  for (const p of players) add(c, `floor.${p.position}`, p.minutes); // everyone, not only players past the filter
  for (const [key, value] of Object.entries(spreadCounts(players, teamLines))) add(c, key, value);

  // Per passer and team, so a trade does not dilute the favourite receiver.
  const eligible = new Set(players.filter((p) => p.minutes >= MIN_SEASON_MINUTES).map((p) => p.id));
  const passers = new Map<string, { total: number; top: number }>();
  for (const row of loadPassPairs(season).rows) {
    if (!eligible.has(String(row.passerId)) || row.passerId === row.receiverId) continue;
    const key = `${row.teamId}|${row.passerId}`;
    const p = passers.get(key) ?? { total: 0, top: 0 };
    p.total += row.passes;
    p.top = Math.max(p.top, row.passes);
    passers.set(key, p);
  }
  for (const p of passers.values()) {
    add(c, 'pairPasses', p.total);
    add(c, 'topReceiverPasses', p.top);
  }
  return c;
}

export interface TouchTargets {
  perSeason: { season: string; counts: Counts }[];
  pooled: Counts;
}

export function collectTouchTargets(): TouchTargets {
  const usage = windowUsage();
  const perSeason = TOUCH_SEASONS.map((season) => ({ season, counts: collectSeason(season, usage) }));
  const pooled: Counts = {};
  for (const { counts } of perSeason) for (const [k, v] of Object.entries(counts)) add(pooled, k, v);
  return { perSeason, pooled };
}

/** max(largest single-season deviation, floor). */
export function toleranceFor(m: Measure, t: TouchTargets): { tol: number; boundBy: 'season' | 'floor' } | null {
  if (m.floor === undefined) return null;
  const pooled = m.value(t.pooled);
  const dev = Math.max(...t.perSeason.map((s) => Math.abs(m.value(s.counts) - pooled)));
  return dev > m.floor ? { tol: dev, boundBy: 'season' } : { tol: m.floor, boundBy: 'floor' };
}

export function formatValue(m: Measure, v: number): string {
  return m.format === 'share' ? `${(v * 100).toFixed(1)}%` : v.toFixed(2);
}

// ------------------------------------------------------- 2015-16 summary

interface EventSummary {
  games: number;
  touches: number;
  transfers: Record<'pass' | 'handoff', number>;
  halfCourtWindows: number;
  halfCourtTransfers: number;
  halfCourtShare: { covered: number; covered_half_court: number; placed: number; placed_front_court: number };
  passesPerWindow: { passes: number; windows: number }[];
  frontCourtTouches: {
    begins: number; begins_or_carried: number; begins_in_transition: number;
    official_touches: number; official_front_court: number; players: number;
    correlation_begins: number; correlation_begins_or_carried: number;
  };
  pointsByPasses: { passes: number; possessions: number; points: number }[];
  touchEndings: { touch: number; ending: string; n: number }[];
  makes: { n: number; assisted: number; last_passer_credited: number };
  assistByGapAndDribbles: { half_seconds: number; dribbles: number | null; n: number; credited: number; right_passer: number }[];
  ballScreens: { n: number; switched: number; helped_1s: number; helped_3s: number; median_help_delay_s: number };
}

const EVENT_SUMMARY = path.join(process.cwd(), 'data', 'external', 'event_summary.json');

/** Detected passes per team-game in the 631 games over the official 2015-16 league average: 273 of 301. */
const PASS_DETECTION_RATE = 273 / 301;

/** Undo random misses: the true distribution whose thinned version was observed. */
function correctForMissedPasses(rows: EventSummary['passesPerWindow']): number[] {
  const out: number[] = [];
  const max = Math.max(...rows.map((r) => r.passes));
  for (let n = 0; n <= max; n++) {
    let v = 0;
    for (const { passes: k, windows } of rows) {
      if (k < n) continue;
      let choose = 1;
      for (let i = 0; i < n; i++) choose = (choose * (k - i)) / (i + 1);
      v += windows * choose * PASS_DETECTION_RATE ** -n * (1 - 1 / PASS_DETECTION_RATE) ** (k - n);
    }
    out.push(v);
  }
  return out;
}

function loadEventSummary(): EventSummary {
  if (!fs.existsSync(EVENT_SUMMARY)) {
    throw new Error(`${EVENT_SUMMARY} is missing; see "2015-16 event data" in pipeline/README.md`);
  }
  return JSON.parse(fs.readFileSync(EVENT_SUMMARY, 'utf-8')) as EventSummary;
}

const pct = (n: number, d: number): string => (d === 0 ? '-' : `${((100 * n) / d).toFixed(1)}%`);

function renderEventSections(e: EventSummary, pooled: Counts): string[] {
  const L: string[] = [];
  const h = e.halfCourtShare;
  const passes = get(pooled, 'passes') / get(pooled, 'teamGames');
  L.push('## Possession shape, 2015-16 (INFORMATIONAL)', '');
  L.push(`Source: ${e.games} games, ${e.touches} touches, ${e.transfers.pass} completed passes and ${e.transfers.handoff}`);
  L.push(`completed handoffs detected from player positions; ${e.halfCourtWindows} half-court possessions.`);
  L.push('A half-court possession runs from the ball crossing half court to its end, transition excluded.');
  L.push('Handoffs count as passes in this section.', '');
  L.push('### Passes per half-court possession', '');
  L.push(`The detector finds 273 of the 301 official passes per team-game. The "corrected" column assumes`);
  L.push('those misses fall at random; it covers passes, and handoffs are assumed to be missed as often. The gap between the columns is the sensitivity to missed passes.', '');
  L.push('| Passes | Detected | Corrected | Points per possession, no offensive rebound |', '|---|---|---|---|');
  const corrected = correctForMissedPasses(e.passesPerWindow);
  const mean = e.halfCourtTransfers / e.halfCourtWindows;
  for (const pts of e.pointsByPasses) {
    const inRow = (passes: number) => (pts.passes === 7 ? passes >= 7 : passes === pts.passes);
    const raw = e.passesPerWindow.filter((r) => inRow(r.passes)).reduce((s, r) => s + r.windows, 0);
    const alt = corrected.filter((_, i) => inRow(i)).reduce((s, v) => s + v, 0);
    L.push(`| ${pts.passes === 7 ? '7+' : pts.passes} | ${pct(raw, e.halfCourtWindows)} | ${pct(alt, e.halfCourtWindows)} | ${(pts.points / pts.possessions).toFixed(3)} (n=${pts.possessions}) |`);
  }
  L.push(`| Mean | ${mean.toFixed(2)} | ${(mean / PASS_DETECTION_RATE).toFixed(2)} | |`, '');
  L.push('### Half-court share of passes (assumption)', '');
  L.push('| Basis | Half-court share | Per team-game at the current ' + passes.toFixed(1) + ' passes |', '|---|---|---|');
  L.push(`| Possessions with a half-court window and no offensive rebound | ${pct(h.covered_half_court, h.covered)} | ${((passes * h.covered_half_court) / h.covered).toFixed(0)} |`);
  L.push(`| All possessions, non-transition passes after the ball first reaches the front court | ${pct(h.placed_front_court, h.placed)} | ${((passes * h.placed_front_court) / h.placed).toFixed(0)} |`, '');
  L.push('The first row is the estimate; the second is an upper bound.');
  L.push('This assumes the 2015-16 share still holds; no current source separates the two.', '');
  const f = e.frontCourtTouches;
  const official = f.official_front_court / f.official_touches;
  const target = get(pooled, 'frontCourtTouches') / get(pooled, 'teamGames');
  L.push('### What counts as a front-court touch', '');
  L.push('Two readings of the definition against the official 2015-16 numbers,');
  L.push(`with each player's detected share compared to their official one (${f.players} players with 1,000+ minutes):`, '');
  L.push('| Reading | Detected per team-game | Share of detected touches | Correlation with official shares |', '|---|---|---|---|');
  for (const [label, n, r] of [
    ['The touch begins in the front court', f.begins, f.correlation_begins],
    ['Touches carried into the front court count too', f.begins_or_carried, f.correlation_begins_or_carried],
  ] as const) L.push(`| ${label} | ${(n / e.games / 2).toFixed(1)} | ${pct(n, e.touches)} | ${r.toFixed(2)} |`);
  L.push('', `Official figure: ${(official * 100).toFixed(1)}% of touches. The first reading is the one used.`, '');
  const outside = 1 - f.begins_in_transition / f.begins;
  L.push('| Front-court touches outside transition | Value |', '|---|---|');
  L.push(`| Share, 2015-16 | ${(outside * 100).toFixed(1)}% |`);
  L.push(`| Per team-game at the current ${target.toFixed(2)} | ${(target * outside).toFixed(0)} |`, '');
  L.push('### How a half-court touch ends, by touch number', '');
  const endings = ['pass', 'handoff', 'shot', 'turnover', 'none'];
  L.push(`| Touch | n | ${endings.join(' | ')} |`, `|---|---|${endings.map(() => '---').join('|')}|`);
  for (const k of [...new Set(e.touchEndings.map((r) => r.touch))].sort((a, b) => a - b)) {
    const rows = e.touchEndings.filter((r) => r.touch === k);
    const n = rows.reduce((s, r) => s + r.n, 0);
    L.push(`| ${k === 6 ? '6+' : k} | ${n} | ${endings.map((x) => pct(rows.find((r) => r.ending === x)?.n ?? 0, n)).join(' | ')} |`);
  }
  L.push('', '"none" is a touch with no detected ending: a missed pass, a foul, a dead ball or a tracking gap.', '');
  const b = e.ballScreens;
  L.push('### Ball screens', '');
  L.push('| Measure | Value |', '|---|---|');
  L.push(`| On-ball screens | ${b.n} |`);
  L.push(`| Switched | ${pct(b.switched, b.n)} |`);
  L.push(`| Help within 1 second of contact | ${pct(b.helped_1s, b.n)} |`);
  L.push(`| Help within 3 seconds of contact | ${pct(b.helped_3s, b.n)} |`);
  L.push(`| Median delay from contact to help | ${b.median_help_delay_s.toFixed(2)} s |`, '');

  L.push('## Assist credit by time and dribbles, 2015-16 (INFORMATIONAL)', '');
  const linked = e.assistByGapAndDribbles;
  const n = linked.reduce((s, r) => s + r.n, 0);
  const credited = linked.reduce((s, r) => s + r.credited, 0);
  L.push(`${e.makes.n} made shots, ${pct(e.makes.assisted, e.makes.n)} officially assisted. On ${pct(e.makes.last_passer_credited, e.makes.assisted)} of assisted makes`);
  L.push('the last detected passer to the shooter is the credited assister. The tables use the');
  L.push(`${n} makes where the shooter caught a detected pass, ${pct(credited, n)} of them assisted.`, '');
  L.push('Share of makes credited with an assist, by seconds from catch to release and dribbles taken:', '');
  const cols = [0, 1, 2, 3, 4, 5, 6];
  L.push(`| Seconds | All | ${cols.map((d) => (d === 6 ? '6+ dribbles' : d)).join(' | ')} |`, `|---|---|${cols.map(() => '---').join('|')}|`);
  const cell = (rows: typeof linked) => {
    const m = rows.reduce((s, r) => s + r.n, 0);
    return m < 25 ? '-' : `${pct(rows.reduce((s, r) => s + r.credited, 0), m)} (${m})`;
  };
  for (let h = 0; h <= 10; h++) {
    const rows = linked.filter((r) => (h === 10 ? r.half_seconds >= 10 : r.half_seconds === h));
    L.push(`| ${h === 10 ? '5.0+' : `${(h / 2).toFixed(1)}-${((h + 1) / 2).toFixed(1)}`} | ${cell(rows)} | ${cols.map((d) => cell(rows.filter((r) => r.dribbles === d))).join(' | ')} |`);
  }
  L.push('', 'Cells under 25 makes are blank. "All" includes makes with no dribble count.', '');
  L.push('Error rates of candidate cutoffs, on makes with a detected pass to the shooter. "Missed" is credited');
  L.push('makes the rule leaves out; "false" is uncredited makes it includes. "Wrong player or no assist" also');
  L.push('counts credits where the official assister was someone other than the last detected passer:', '');
  L.push('| Released within | Dribbles at most | Makes credited by rule | Missed, share of credited | False, share of uncredited | False, share of rule credits | Wrong player or no assist, share of rule credits |', '|---|---|---|---|---|---|---|');
  for (const half of [3, 4, 5, 6, 7, 8]) {
    for (const cap of [null, 1, 2, 3]) {
      const rows = linked.filter((r) => r.half_seconds < half && (cap === null || (r.dribbles !== null && r.dribbles <= cap)));
      const m = rows.reduce((s, r) => s + r.n, 0);
      const ok = rows.reduce((s, r) => s + r.credited, 0);
      L.push(`| ${(half / 2).toFixed(1)} s | ${cap ?? 'any'} | ${pct(m, n)} | ${pct(credited - ok, credited)} | ${pct(m - ok, n - credited)} | ${pct(m - ok, m)} | ${pct(m - rows.reduce((s, r) => s + r.right_passer, 0), m)} |`);
    }
  }
  L.push('');
  return L;
}

// --------------------------------------------------------------- report

function renderReport(t: TouchTargets, e: EventSummary, versions: string[]): string {
  const L: string[] = [];
  const seasons = t.perSeason.map((s) => s.season);
  const sum = (key: string) => get(t.pooled, key);
  L.push('# Touch engine targets (S4.1)', '');
  L.push('Generated by `node --import tsx scripts/derive-touch-targets.ts` from `data/nba/normalized/`');
  L.push('and `data/external/event_summary.json`. **Do not hand-edit this file.** `--check` verifies');
  L.push('the committed copy byte for byte.', '');
  L.push(`- Seasons: ${seasons.join(', ')}; team-games: ${sum('teamGames')} (${t.perSeason.map((s) => `${s.season}: ${get(s.counts, 'teamGames')}`).join(', ')})`);
  L.push(`- nba_api versions: ${versions.join(', ')}`);
  L.push('- Pooled values are rates of counts summed over the three seasons, not averages of season rates.');
  L.push(`- Player measures use player-seasons of at least ${MIN_SEASON_MINUTES} minutes: ${t.perSeason.map((s) => `${get(s.counts, 'eligible')} in ${s.season}`).join(', ')}.`);
  L.push('- Tolerance = max(largest single-season deviation from the pooled value, floor).');
  L.push('- 2015-16 measures come from research tables and are INFORMATIONAL only.', '');

  L.push('## Definitions', '');
  L.push('NBA definitions marked (glossary) are from the NBA.com stats glossary. The others are not');
  L.push('spelled out there and are the commonly published tracking definitions.', '');
  L.push('| Measure | What the NBA counts | What the engine counts |', '|---|---|---|');
  L.push('| Touch | Each time a player touches and possesses the ball (glossary), including backcourt, rebounds and inbounds catches | One per spell of possession: a catch, rebound, steal or inbounds catch, until the player passes, shoots or loses the ball |');
  L.push('| Front-court touch | A touch made in the front court (glossary) | Any touch that begins in the front court. The touch that brings the ball up began in the backcourt, so it does not count; see the 2015-16 check below. Transition included, so this is a whole-engine measure |');
  L.push('| Pass | Every pass made (glossary), backcourt and non-advancing included | Every completed teammate transfer. A handoff counts as a pass; whether NBA.com counts handoffs is not documented |');
  L.push('| Drive | A player attacks the basket off the dribble in the half court; not counted if they start close to the basket, catch on the move or are cut off at once on the perimeter (glossary) | A half-court touch that starts on the perimeter and attacks off the dribble without being stopped at once. Whether it beat the defender is recorded separately |');
  L.push('| Catch-and-shoot | A jump shot from outside 10 feet, ball held 2 seconds or less, no dribbles | Any three, long midrange, or short midrange labelled a jumper, with the same limits on seconds held and dribbles |');
  L.push('| Pull-up | A jump shot from outside 10 feet after one or more dribbles | Same shots after one or more dribbles. Short midrange needs a label, because the 10-foot line cuts through that zone; the share beyond 10 feet is in the short midrange table |');
  L.push('| Potential assist | A pass to a teammate who shoots within 1 dribble of receiving it (glossary) | Same rule: the last pass before a shot taken with at most 1 dribble, made or missed |');
  L.push('| Secondary assist | A pass to a player who records an assist within 1 second and without dribbling (glossary) | Same rule |');
  L.push('| Defender distance | Distance to the closest defender at release | The openness state of the shot, mapped to the four distance bands. The mapping is fixed before tuning |');
  L.push('| Steal cause | Turnover type on the play-by-play row paired with the steal | `stealCause` on the steal event, `bad_pass` or `lost_ball` |');
  L.push('| Usage | Possession-weighted usage rate over the three seasons | The usage rate stored on the player |');
  L.push("| Leader's share | The season leader's total over the team's total in games the leader appeared in | Same rule |");
  L.push('| Shooting foul on a make or a miss | A "Shooting" foul row, by the first free throw at the same period and clock: "1 of 1" is a make, "1 of 2" a missed two, "1 of 3" a missed three. A fouled miss is not a field-goal attempt | `and_one`, or a `foul` event with a shot zone |');
  L.push('| Foul that gave free throws | A "Personal" or "Loose Ball" foul row with an opponent\'s free throw at the same period and clock | A `foul` event with free throws and no shot zone, intentional fouls left out |');
  L.push('| Block by distance | A missed shot with a block row next to it, by the shot\'s listed distance in feet | The shot zone. Rim and short midrange together match 0-9 feet only roughly |');
  L.push('| And-one | A made field goal followed by "Free Throw 1 of 1" by the same player within 10 seconds of game clock | The `and_one` outcome |');
  L.push('| Live rebound | A rebound row after a missed field goal or a missed last free throw. Team rebounds with 0.5 seconds or less left in a period are bookkeeping and left out. Technical, flagrant and clear-path free throws leave no live ball | A rebound on a `missed_shot` or on the event that holds the free throws, with the same clock rule for team rebounds |');
  L.push('| Kind of miss | The listed distance of the missed shot: 0-3 feet, 4-9 feet, longer twos, threes. A blocked shot is its own group and is left out of the distance groups | The shot zone: rim for 0-3 feet and any three for threes. The zones cut the other twos at 14 feet, not 10, so short and long midrange match 4-9 feet and longer twos only roughly |');
  L.push('| Team rebound | A rebound row with no player: the ball went out of bounds or a loose-ball foul was called. The rows here are after missed field goals | A rebound with a type and no player |');
  L.push('| Loose-ball foul on a miss | A "Loose Ball" foul row at the same clock as a team rebound, after a miss. The side is the fouler\'s | A `foul` event marked `looseBall` |');
  L.push('| Rebounds by position and kind of miss | Player rebounds of missed field goals per 36 minutes of every player listed at that position, with no minutes filter | Same rule |');
  L.push('| Shot after a rebound or steal | Seconds on the game clock from that row to the shooting team\'s next shot. Rebounds are by a player, off a field goal or, for the defense, a free throw too. Clocks are whole seconds until the last minute, so a one-second band is not reliable | Same rule, with clocks in tenths rounded up to whole seconds |');
  L.push('| Play | Ends at a shot, a turnover or a trip to the line; an offensive rebound starts a new play. Synergy shares leave out its miscellaneous group and, because they were not collected, putbacks | Counted the same way, not by possession. Miscellaneous plays and putbacks are left out of the shares |');
  L.push('| Post touch, paint touch | A touch that starts within 12 feet facing away from the basket, or in the paint (commonly published tracking definitions); results are the shots, passes, turnovers and fouls the NBA lists for them, which do not sum to one | A post touch begins with an entry pass or when a player starts backing their man down. A paint touch is any other catch in the paint, or an offensive rebound the player gathers; going straight back up is not one, because the league\'s shots off paint touches leave no room for putbacks beside cuts and rolls |');
  L.push('| Screen assist | A screen that leads directly to a teammate\'s made field goal (glossary) | A make straight off an on-ball screen, a drive from one, a handoff or an off-ball screen |');
  L.push('| Charge, other offensive foul | "Offensive Charge" and "Offensive" foul rows. The second group includes illegal screens, which are not listed apart | An illegal screen is its own turnover, marked `offBall`; every other offensive foul is a charge |', '');

  L.push('## Limits of the data', '');
  const coverage = t.perSeason.map((s) => `${s.season} ${pct(get(s.counts, 'shotContextFga'), get(s.counts, 'boxFga'))}`).join(', ');
  const paired = sum('badPassSteals') + sum('lostBallSteals');
  L.push(`- Shot-context attempts as a share of box-score attempts: ${coverage}. Use shares, never raw counts.`);
  L.push(`- Attempts in a bucket family as a share of all shot-context attempts: ${FAMILIES.map(([family, label, buckets]) =>
    `${label.toLowerCase()} ${pct(buckets.reduce((s, b) => s + sum(`${family}.${b}.fga`), 0), sum('shotContextFga'))}`).join(', ')}. Shares use the covered attempts.`);
  L.push('- Defender distance crossed with shot clock loses up to about 5% of attempts and is not reported.');
  L.push('- "ShotClock Off" returns no rows, so late-period shots with the clock off are in no shot-clock bucket.');
  L.push(`- ${pct(paired, sum('steals'))} of steals pair with a "Bad Pass" or "Lost Ball" turnover row; the rest are in neither count.`);
  L.push('- Per-36 and usage measures multiply per-game averages, rounded to one decimal, by games. Against exact totals the largest single-season effect is 0.05.');
  L.push('- Tracking and the shot dashboard disagree on pull-ups by about 1.3 per team-game in the last two seasons.');
  L.push('- Position labels follow the NBA listing: PG is "G", SG is "G-F", SF is "F" or "F-G", PF is "F-C" or "C-F", C is "C".');
  L.push('- The 2015-16 detector finds about 8% fewer passes and about 12% more touches than official counts.');
  L.push('  Missed passes inflate the zero-pass share and leave touches ending in "none".');
  L.push("- Help events are weak evidence: the dataset's authors confirmed 12 of 48 on video. Order and timing only.");
  L.push('- League switch rates have risen since 2015-16.', '');

  for (const tier of ['ENFORCED', 'VALIDATION'] as const) {
    L.push(`## ${tier}`, '');
    L.push(`| Measure | Target | ${seasons.join(' | ')} | Tolerance | Set by |`, `|---|---|${seasons.map(() => '---').join('|')}|---|---|`);
    for (const m of MEASURES.filter((x) => x.tier === tier)) {
      const tol = toleranceFor(m, t)!;
      L.push(`| ${m.label}${/^(share|efg|open)\./.test(m.key) ? ` (${m.section.replace('Shot context: ', '')})` : ''} | ${formatValue(m, m.value(t.pooled))} | ${t.perSeason.map((s) => formatValue(m, m.value(s.counts))).join(' | ')} | ±${m.format === 'share' ? `${(tol.tol * 100).toFixed(1)} pts` : tol.tol.toFixed(2)} | ${tol.boundBy} |`);
    }
    L.push('');
  }

  L.push('## All current-season measures', '');
  for (const section of [...new Set(MEASURES.map((m) => m.section))]) {
    L.push(`### ${section}`, '');
    L.push(`| Measure | Pooled | ${seasons.join(' | ')} | Tier |`, `|---|---|${seasons.map(() => '---').join('|')}|---|`);
    for (const m of MEASURES.filter((x) => x.section === section)) {
      L.push(`| ${m.label} | ${formatValue(m, m.value(t.pooled))} | ${t.perSeason.map((s) => formatValue(m, m.value(s.counts))).join(' | ')} | ${m.tier} |`);
    }
    L.push('');
  }
  L.push(...renderEventSections(e, t.pooled));
  return L.join('\n');
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--check')) throw new Error(`Unknown argument: ${args.join(' ')}`);
  const report = renderReport(collectTouchTargets(), loadEventSummary(), [...loadManifest().nba_api_versions].sort());
  const file = path.join(process.cwd(), 'docs', 'TOUCH_TARGETS.md');
  if (args.includes('--check')) {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf-8') === report) {
      console.log(`--check OK: ${file} is byte-identical to the derivation.`);
    } else {
      console.error(`--check FAILED: ${file} differs from the derivation. Re-run without --check and review the diff.`);
      process.exitCode = 1;
    }
    return;
  }
  fs.writeFileSync(file, report, 'utf-8');
  console.log(`Wrote ${file}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) main();
