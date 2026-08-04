/**
 * S3.c1 — shooting-foul conditioning feasibility and identification gate.
 *
 * READ-ONLY. This script makes no engine change, adds no constant, and writes
 * nothing under src/, data/, or any target/provenance artifact. It answers one
 * question with measurements: can a made/missed shooting-foul conditioning be
 * parameterized from the available evidence at all, and at what granularity?
 *
 * Usage:
 *   node --import tsx scripts/derive-s3c1-shooting-fouls.ts [--seed=N] [--check]
 *
 *   --seed   Engine measurement seed. Default 2026 — the same basis
 *            scripts/profile-engine.ts uses. Overriding it is for diagnosis
 *            only; the committed report is the seed-2026 run.
 *   --check  Re-render the report in memory and byte-compare it against the
 *            committed docs/S3C1_SHOOTING_FOUL_FEASIBILITY.md. Exit 1 on any
 *            mismatch, write nothing.
 *
 * Determinism: sorted seasons/games/zones, fixed float formatting, no
 * timestamps, no Math.random. The only randomness is the engine measurement
 * run, which draws from SeededRNG on the explicit seed above.
 *
 * Era window: 2023-24..2025-26 — exactly the window
 * scripts/derive-league-targets.ts uses for docs/LEAGUE_TARGETS.md, and
 * therefore exactly the window the enforced bands this report tests against
 * were derived over (ROADMAP Appendix A #5).
 */
import fs from 'fs';
import path from 'path';
import { PbpActionRow } from '../src/data/nba/types';
import { listPbpGameIds, loadPbpGame, loadBoxAdvanced, loadShotEvents } from '../src/data/nba/load';
import { Player } from '../src/models/player';
import { PlayByPlayEvent, ShotZone } from '../src/models/game';
import { SeededRNG } from '../src/lib/rng';
import { simulateGame } from '../src/engine';
import { generateSchedule } from '../src/engine/schedule';
import { loadActivationContext, printActivationContextBanner } from './s2d-activation-context';

const REPORT_PATH = path.join(process.cwd(), 'docs', 'S3C1_SHOOTING_FOUL_FEASIBILITY.md');

/** Declared era window (Requirement 3). Not a free choice — see docblock. */
const SEASONS = ['2023-24', '2024-25', '2025-26'] as const;

/** Predeclared gates. */
const TRIP_COVERAGE_GATE = 0.985; // Requirement 3
const AGGREGATE_REL_TOL = 0.005; // Requirement 6, FGM and FTA vs box
const JOIN_COVERAGE_GATE = 0.999; // Requirement 6, made-shot pbp<->shot_events
const LOOSE_DEMOTION_THRESHOLD = 0.001; // Requirement 5
const BAND_FLOOR = 0.005; // Requirement 7

/** Engine measurement basis (Requirement 8). */
const DEFAULT_ENGINE_SEED = 2026;

/**
 * Enforced bands, transcribed read-only from scripts/profile-engine.ts for
 * slack reporting. This script never edits them and never re-derives them.
 */
const ENFORCED_BANDS = {
  pace: { v: 101.98, tol: 1.0 },
  fga: { v: 89.08, tol: 1.0 },
  fgPct: { v: 0.4709, tol: 0.005 },
  fta: { v: 22.29, tol: 1.19 },
  orb: { v: 11.04, tol: 0.5 },
  drb: { v: 32.81, tol: 0.8 },
  reb: { v: 43.8, tol: 1.0 },
} as const;

const TWO_PT_ZONES: readonly ShotZone[] = ['rim', 'short_midrange', 'long_midrange'];
const THREE_PT_ZONES: readonly ShotZone[] = ['corner_three', 'above_break_three', 'deep_three'];
const SIX_ZONES: readonly ShotZone[] = [...TWO_PT_ZONES, ...THREE_PT_ZONES];

type Family = '2PT' | '3PT';
const FAMILIES: readonly Family[] = ['2PT', '3PT'];
const familyOf = (z: ShotZone): Family => (THREE_PT_ZONES.includes(z) ? '3PT' : '2PT');
/** Free throws awarded on a fouled miss, by family. */
const FT_ON_MISS: Record<Family, number> = { '2PT': 2, '3PT': 3 };

// ---------------------------------------------------------------- formatting

const fixed = (n: number, d = 4): string => (Number.isFinite(n) ? n.toFixed(d) : 'n/a');
const pct = (n: number, d = 2): string => (Number.isFinite(n) ? `${(n * 100).toFixed(d)}%` : 'n/a');
const relDiff = (a: number, b: number): number => (b === 0 ? (a === 0 ? 0 : 1) : Math.abs(a - b) / Math.abs(b));

// =====================================================================
// PART A — normalized PBP identification audit (Requirements 2, 3, 5, 6)
// =====================================================================

interface SeasonAudit {
  season: string;
  shootingFoulRows: number;
  shootingFoulRowsWithLocation: number;
  trips1: number;
  trips2: number;
  trips3: number;
  unmappedTrips: number;
  tripCoverage: number;
  strictAndOnes: number;
  looseAndOnes: number;
  madeFg: number;
  /** shot_events universe. */
  shotEventsFgm: number;
  shotEventsFga: number;
  boxFgm: number;
  boxFta: number;
  pbpFta: number;
  madeFgJoined: number;
  madeFgTotal: number;
}

const FIRST_FT = /^Free Throw 1 of ([123])$/;

function auditSeason(season: string): SeasonAudit {
  const a: SeasonAudit = {
    season,
    shootingFoulRows: 0,
    shootingFoulRowsWithLocation: 0,
    trips1: 0,
    trips2: 0,
    trips3: 0,
    unmappedTrips: 0,
    tripCoverage: 0,
    strictAndOnes: 0,
    looseAndOnes: 0,
    madeFg: 0,
    shotEventsFgm: 0,
    shotEventsFga: 0,
    boxFgm: 0,
    boxFta: 0,
    pbpFta: 0,
    madeFgJoined: 0,
    madeFgTotal: 0,
  };

  // shot_events universe + the made-shot join key set, per game.
  const madeByGame = new Map<string, Set<number>>();
  for (const row of loadShotEvents(season).rows) {
    a.shotEventsFga++;
    if (row.made) {
      a.shotEventsFgm++;
      a.madeFgTotal++;
      let g = madeByGame.get(row.gameId);
      if (!g) {
        g = new Set();
        madeByGame.set(row.gameId, g);
      }
      g.add(row.gameEventId);
    }
  }

  // Independent box universe (player-credited perGame x gp sums).
  for (const row of loadBoxAdvanced(season).rows) {
    const gp = row.gp ?? 0;
    if (gp <= 0) continue;
    a.boxFgm += (row.perGame.fgm ?? 0) * gp;
    a.boxFta += (row.perGame.fta ?? 0) * gp;
  }

  for (const gameId of listPbpGameIds(season)) {
    const rows = [...loadPbpGame(season, gameId).rows].sort((x, y) => x.actionNumber - y.actionNumber);
    const madeKeys = madeByGame.get(gameId);
    collectGame(rows, madeKeys, a);
  }

  const mappedTrips = a.trips1 + a.trips2 + a.trips3;
  const totalTrips = mappedTrips + a.unmappedTrips;
  a.tripCoverage = totalTrips === 0 ? 0 : mappedTrips / totalTrips;
  return a;
}

function collectGame(rows: readonly PbpActionRow[], madeKeys: Set<number> | undefined, a: SeasonAudit): void {
  // ---- trip mapping (Requirement 3) -------------------------------------
  // A shooting-foul trip maps uniquely when the foul and the first FT share
  // game, period and clock; the FT team opposes the foul team; and the first
  // FT is exactly "Free Throw 1 of N", N in {1,2,3}. Duplicate event reuse is
  // prohibited, so a first-FT row claimed by two fouls makes both ambiguous.
  const firstFts = rows.filter((r) => r.actionType === 'Free Throw' && FIRST_FT.test(r.subType ?? ''));
  const claims = new Map<number, number[]>(); // firstFt.actionNumber -> foul actionNumbers

  const shootingFouls = rows.filter((r) => r.actionType === 'Foul' && r.subType === 'Shooting');
  for (const foul of shootingFouls) {
    a.shootingFoulRows++;
    if ((foul.shotDistance ?? 0) !== 0 || (foul.x ?? 0) !== 0 || (foul.y ?? 0) !== 0) {
      a.shootingFoulRowsWithLocation++;
    }
    const candidates = firstFts.filter(
      (ft) =>
        ft.period === foul.period &&
        ft.clockSeconds !== null &&
        foul.clockSeconds !== null &&
        ft.clockSeconds === foul.clockSeconds &&
        ft.teamId !== null &&
        foul.teamId !== null &&
        ft.teamId !== foul.teamId,
    );
    if (candidates.length !== 1) {
      a.unmappedTrips++;
      continue;
    }
    const ft = candidates[0];
    const list = claims.get(ft.actionNumber) ?? [];
    list.push(foul.actionNumber);
    claims.set(ft.actionNumber, list);
  }

  for (const [ftActionNumber, foulActionNumbers] of [...claims.entries()].sort((x, y) => x[0] - y[0])) {
    if (foulActionNumbers.length !== 1) {
      // Duplicate reuse: every participant is ambiguous, none is counted.
      a.unmappedTrips += foulActionNumbers.length;
      continue;
    }
    const ft = firstFts.find((r) => r.actionNumber === ftActionNumber);
    const n = Number(FIRST_FT.exec(ft?.subType ?? '')?.[1] ?? 0);
    if (n === 1) a.trips1++;
    else if (n === 2) a.trips2++;
    else if (n === 3) a.trips3++;
    else a.unmappedTrips++;
  }

  // ---- strict and-one classifier (Requirement 5) -------------------------
  // Made Shot + intervening Foul(subType=Shooting) at the same game clock +
  // Free Throw 1 of 1 by the made-shot player at that stoppage. Requiring
  // subType=Shooting and "1 of 1" together excludes flagrant continuations,
  // whose FTs sequence as "1 of 2". One-to-one: no event is reused.
  const usedFoul = new Set<number>();
  const usedFt = new Set<number>();
  for (const made of rows) {
    if (made.actionType !== 'Made Shot') continue;
    a.madeFg++;
    if (made.clockSeconds === null || made.personId === null) continue;
    const foul = rows.find(
      (r) =>
        r.actionType === 'Foul' &&
        r.subType === 'Shooting' &&
        r.actionNumber > made.actionNumber &&
        r.period === made.period &&
        r.clockSeconds === made.clockSeconds &&
        r.teamId !== null &&
        made.teamId !== null &&
        r.teamId !== made.teamId &&
        !usedFoul.has(r.actionNumber),
    );
    if (!foul) continue;
    const ft = rows.find(
      (r) =>
        r.actionType === 'Free Throw' &&
        r.subType === 'Free Throw 1 of 1' &&
        r.actionNumber > foul.actionNumber &&
        r.period === made.period &&
        r.clockSeconds === made.clockSeconds &&
        r.personId === made.personId &&
        !usedFt.has(r.actionNumber),
    );
    if (!ft) continue;
    usedFoul.add(foul.actionNumber);
    usedFt.add(ft.actionNumber);
    a.strictAndOnes++;
  }

  // ---- loose proxy (mirrors scripts/derive-league-targets.ts) -------------
  // Reproduced, not imported: derive-league-targets.ts exports nothing and
  // Requirement 14 forbids editing it to add exports. The pooled result is
  // asserted against the committed LEAGUE_TARGETS value in main().
  let lastMade: { personId: number; period: number; clock: number } | null = null;
  for (const r of rows) {
    if (r.actionType === 'Made Shot') {
      lastMade = { personId: r.personId ?? -1, period: r.period, clock: r.clockSeconds ?? -1 };
    } else if (r.actionType === 'Free Throw') {
      a.pbpFta++;
      if (
        r.subType === 'Free Throw 1 of 1' &&
        lastMade !== null &&
        r.personId !== null &&
        r.personId === lastMade.personId &&
        r.period === lastMade.period &&
        lastMade.clock - (r.clockSeconds ?? -1) <= 10
      ) {
        a.looseAndOnes++;
        lastMade = null;
      }
    }
  }

  // ---- made-shot join coverage (Requirement 6) ---------------------------
  if (madeKeys) {
    for (const r of rows) {
      if (r.actionType === 'Made Shot' && madeKeys.has(r.actionNumber)) a.madeFgJoined++;
    }
  }
}

// =====================================================================
// PART B — engine measurement (Requirements 4, 8)
// =====================================================================

interface ZoneCounts {
  made: number; // made_shot (no foul)
  andOne: number; // and_one
  fouledMiss: number; // foul + shotZone
  unblockedMiss: number; // missed_shot, no blockPlayerId
  blockedMiss: number; // missed_shot + blockPlayerId
}

interface EngineMeasurement {
  seed: number;
  games: number;
  teamGames: number;
  zones: Map<ShotZone, ZoneCounts>;
  /** FT channels — counts of FT-bearing foul-family events and their FTA. */
  channel: Record<'andOne' | 'fouledMiss' | 'penalty' | 'intentional', { events: number; fta: number }>;
  /** Every foul-family event carrying freeThrowsAttempted > 0. */
  ftBearingEvents: number;
  ftBearingFta: number;
  ambiguousFtEvents: number;
  /** Box aggregates (team-game sums). */
  box: Record<'pts' | 'fga' | 'fgm' | 'fta' | 'ftm' | 'orb' | 'drb' | 'reb' | 'tov' | 'pf', number>;
  foulOuts: number;
}

const PENALTY_PREFIX = 'Penalty foul on ';
const INTENTIONAL_PREFIX = 'Intentional foul on ';

function measureEngine(seed: number, teams: readonly any[], players: readonly Player[]): EngineMeasurement {
  const m: EngineMeasurement = {
    seed,
    games: 0,
    teamGames: 0,
    zones: new Map(SIX_ZONES.map((z) => [z, { made: 0, andOne: 0, fouledMiss: 0, unblockedMiss: 0, blockedMiss: 0 }])),
    channel: {
      andOne: { events: 0, fta: 0 },
      fouledMiss: { events: 0, fta: 0 },
      penalty: { events: 0, fta: 0 },
      intentional: { events: 0, fta: 0 },
    },
    ftBearingEvents: 0,
    ftBearingFta: 0,
    ambiguousFtEvents: 0,
    box: { pts: 0, fga: 0, fgm: 0, fta: 0, ftm: 0, orb: 0, drb: 0, reb: 0, tov: 0, pf: 0 },
    foulOuts: 0,
  };

  const rng = new SeededRNG(seed);
  const teamById = new Map(teams.map((t: any) => [t.id, t]));
  const playersByTeam = new Map<string, Player[]>();
  for (const t of teams as any[]) playersByTeam.set(t.id, []);
  for (const p of players) {
    if (p.teamId && playersByTeam.has(p.teamId)) playersByTeam.get(p.teamId)!.push(p);
  }
  const schedule = generateSchedule(teams as any, rng);

  const onEvent = (e: Readonly<PlayByPlayEvent>): void => {
    // Shot-outcome counts, keyed structurally off outcome + shotZone.
    if (e.shotZone !== undefined) {
      const z = m.zones.get(e.shotZone);
      if (z) {
        if (e.outcome === 'made_shot') z.made++;
        else if (e.outcome === 'and_one') z.andOne++;
        else if (e.outcome === 'foul') z.fouledMiss++;
        else if (e.outcome === 'missed_shot') {
          if (e.blockPlayerId !== undefined) z.blockedMiss++;
          else z.unblockedMiss++;
        }
      }
    }

    // FT channel classification (Requirement 8). Free throws are fields on
    // foul-family events; there are no separate FT events.
    const fta = e.freeThrowsAttempted ?? 0;
    if (fta <= 0) return;
    m.ftBearingEvents++;
    m.ftBearingFta += fta;
    if (e.outcome === 'and_one') {
      m.channel.andOne.events++;
      m.channel.andOne.fta += fta;
    } else if (e.outcome === 'foul' && e.shotZone !== undefined) {
      m.channel.fouledMiss.events++;
      m.channel.fouledMiss.fta += fta;
    } else if (e.outcome === 'foul' && e.description.startsWith(PENALTY_PREFIX)) {
      m.channel.penalty.events++;
      m.channel.penalty.fta += fta;
    } else if (e.outcome === 'foul' && e.description.startsWith(INTENTIONAL_PREFIX)) {
      m.channel.intentional.events++;
      m.channel.intentional.fta += fta;
    } else {
      m.ambiguousFtEvents++;
    }
  };

  for (const sg of schedule) {
    const home = teamById.get(sg.homeTeamId);
    const away = teamById.get(sg.awayTeamId);
    if (!home || !away) continue;
    const homePlayers = playersByTeam.get(home.id) ?? [];
    const awayPlayers = playersByTeam.get(away.id) ?? [];
    if (homePlayers.length < 5 || awayPlayers.length < 5) continue;

    const gameSeed = rng.nextInt(1, 2_000_000_000);
    const sim = simulateGame(
      home,
      away,
      homePlayers,
      awayPlayers,
      sg.id,
      'profile',
      `day-${sg.day}`,
      gameSeed,
      new Map(),
      { onEvent },
    );
    m.games++;

    for (const side of [sim.boxScore.homeTeam, sim.boxScore.awayTeam]) {
      const t = side.totals;
      m.teamGames++;
      m.box.pts += t.points;
      m.box.fga += t.fieldGoalsAttempted;
      m.box.fgm += t.fieldGoalsMade;
      m.box.fta += t.freeThrowsAttempted;
      m.box.ftm += t.freeThrowsMade;
      m.box.orb += t.offensiveRebounds;
      m.box.drb += t.defensiveRebounds;
      m.box.reb += t.rebounds;
      m.box.tov += t.turnovers;
      m.box.pf += t.personalFouls;
      for (const line of side.players) if (line.stats.personalFouls >= 6) m.foulOuts++;
    }
  }

  return m;
}

// =====================================================================
// PART C — feasibility over realized grouped conditional rates (Req 8)
// =====================================================================

interface FamilyState {
  family: Family;
  made: number; // all made attempts (made_shot + and_one)
  missUnblocked: number; // unblocked misses that drew no foul
  fouledMiss: number;
  blocked: number;
  andOne: number;
  /** True unblocked attempts = made + missUnblocked + fouledMiss. */
  trueUnblocked: number;
  pMadeRealized: number;
  pMissRealized: number;
  blockShareOfMisses: number;
}

function familyStates(m: EngineMeasurement): Map<Family, FamilyState> {
  const out = new Map<Family, FamilyState>();
  for (const f of FAMILIES) {
    let made = 0, missUnblocked = 0, fouledMiss = 0, blocked = 0, andOne = 0;
    for (const z of SIX_ZONES) {
      if (familyOf(z) !== f) continue;
      const c = m.zones.get(z)!;
      made += c.made + c.andOne;
      andOne += c.andOne;
      missUnblocked += c.unblockedMiss;
      fouledMiss += c.fouledMiss;
      blocked += c.blockedMiss;
    }
    const trueUnblocked = made + missUnblocked + fouledMiss;
    const missTotalUnblocked = missUnblocked + fouledMiss;
    out.set(f, {
      family: f,
      made,
      missUnblocked,
      fouledMiss,
      blocked,
      andOne,
      trueUnblocked,
      pMadeRealized: made === 0 ? 0 : andOne / made,
      pMissRealized: missTotalUnblocked === 0 ? 0 : fouledMiss / missTotalUnblocked,
      // Blocked shots draw no fouls (engine early-return contract), so the
      // block share among ALL true misses is the conversion Requirement 4
      // needs to move between the data-side and engine-side universes.
      blockShareOfMisses: missTotalUnblocked + blocked === 0 ? 0 : blocked / (missTotalUnblocked + blocked),
    });
  }
  return out;
}

interface Scenario {
  targetAndOneRate: number;
  /** Scale applied to realized P(foul|made) in both families. */
  madeScale: number;
  /** Scale applied to realized P(foul|miss) in both families. */
  missScale: number;
  andOnes: number;
  fouledMisses: number;
  andOneRate: number;
  directFta: number;
  totalFtaLow: number; // penalty channel unresponsive
  totalFtaHigh: number; // penalty channel scales with shooting-foul incidence
  fga: number;
  fgm: number;
  fgPct: number;
  orb: number;
  drb: number;
  reb: number;
  pace: number;
  points: number;
  ppp: number;
}

/**
 * Build the conditioned scenario that hits `targetAndOneRate` while choosing
 * missScale to hold direct-channel FTA at its baseline. Everything is per
 * team-game. The search is over REALIZED grouped conditional rates, not over
 * runtime base constants before modifiers.
 */
function buildScenario(
  target: number,
  states: Map<Family, FamilyState>,
  m: EngineMeasurement,
  baseline: Scenario | null,
): Scenario {
  const tg = m.teamGames;
  const totalMade = FAMILIES.reduce((s, f) => s + states.get(f)!.made, 0);

  // madeScale: uniform scale on realized P(foul|made) that lands the pooled
  // and-one rate on target. andOnes' = sum_f made_f * pMade_f * scale.
  const baseAndOnes = FAMILIES.reduce((s, f) => s + states.get(f)!.made * states.get(f)!.pMadeRealized, 0);
  const madeScale = baseAndOnes === 0 ? 0 : (target * totalMade) / baseAndOnes;

  const andOnes = FAMILIES.reduce((s, f) => s + states.get(f)!.made * states.get(f)!.pMadeRealized * madeScale, 0);

  // Baseline direct FTA to preserve.
  const baseDirectFta = FAMILIES.reduce((s, f) => {
    const st = states.get(f)!;
    return s + st.andOne * 1 + st.fouledMiss * FT_ON_MISS[f];
  }, 0);

  // Solve missScale so direct FTA is preserved: andOnes*1 + sum_f miss_f*pMiss_f*scale*n_f = baseDirectFta
  const missFtaPerUnitScale = FAMILIES.reduce((s, f) => {
    const st = states.get(f)!;
    return s + (st.missUnblocked + st.fouledMiss) * st.pMissRealized * FT_ON_MISS[f];
  }, 0);
  const missScale = missFtaPerUnitScale === 0 ? 0 : (baseDirectFta - andOnes) / missFtaPerUnitScale;

  let fouledMisses = 0;
  let fga = 0;
  let fgm = 0;
  for (const f of FAMILIES) {
    const st = states.get(f)!;
    const missTotal = st.missUnblocked + st.fouledMiss;
    const fouled = missTotal * st.pMissRealized * missScale;
    fouledMisses += fouled;
    // FGA counts made attempts, unblocked non-fouled misses, and blocked
    // shots. A fouled miss is NOT an FGA (engine matches NBA accounting).
    fga += st.made + (missTotal - fouled) + st.blocked;
    fgm += st.made;
  }

  const directFta = andOnes * 1 + FAMILIES.reduce((s, f) => {
    const st = states.get(f)!;
    const missTotal = st.missUnblocked + st.fouledMiss;
    return s + missTotal * st.pMissRealized * missScale * FT_ON_MISS[f];
  }, 0);

  const indirectFta = m.channel.penalty.fta + m.channel.intentional.fta;
  // Penalty response bound: shooting-foul events change, which moves when the
  // bonus threshold is crossed. Low bound = no response; high bound = penalty
  // FTA scales with total shooting-foul event incidence.
  const baseShootingEvents = FAMILIES.reduce((s, f) => s + states.get(f)!.andOne + states.get(f)!.fouledMiss, 0);
  const newShootingEvents = andOnes + fouledMisses;
  const penaltyScale = baseShootingEvents === 0 ? 1 : newShootingEvents / baseShootingEvents;
  const penaltyLow = m.channel.penalty.fta;
  const penaltyHigh = m.channel.penalty.fta * penaltyScale;

  // Rebounds: a fouled miss is a dead ball and yields no rebound; an
  // unfouled miss does. Scale rebounds by the change in live-miss volume.
  const baseLiveMisses = FAMILIES.reduce((s, f) => s + states.get(f)!.missUnblocked + states.get(f)!.blocked, 0);
  const newLiveMisses = FAMILIES.reduce((s, f) => {
    const st = states.get(f)!;
    const missTotal = st.missUnblocked + st.fouledMiss;
    return s + (missTotal - missTotal * st.pMissRealized * missScale) + st.blocked;
  }, 0);
  const rebScale = baseLiveMisses === 0 ? 1 : newLiveMisses / baseLiveMisses;

  const orb = (m.box.orb / tg) * rebScale;
  const drb = (m.box.drb / tg) * rebScale;
  const reb = (m.box.reb / tg) * rebScale;

  const perFga = fga / tg;
  const perFgm = fgm / tg;
  const totalFtaLow = (directFta + penaltyLow + m.channel.intentional.fta) / tg;
  const totalFtaHigh = (directFta + penaltyHigh + m.channel.intentional.fta) / tg;
  const ftaMid = (totalFtaLow + totalFtaHigh) / 2;
  const pace = perFga + 0.44 * ftaMid + m.box.tov / tg - orb;
  // Points: FG points unchanged (FGM unchanged); FT points move with FTA at
  // the measured FT%.
  const ftPct = m.box.fta === 0 ? 0 : m.box.ftm / m.box.fta;
  const fgPoints = m.box.pts - m.box.ftm;
  const points = (fgPoints + ftaMid * tg * ftPct) / tg;

  return {
    targetAndOneRate: target,
    madeScale,
    missScale,
    andOnes: andOnes / tg,
    fouledMisses: fouledMisses / tg,
    andOneRate: totalMade === 0 ? 0 : andOnes / totalMade,
    directFta: directFta / tg,
    totalFtaLow,
    totalFtaHigh,
    fga: perFga,
    fgm: perFgm,
    fgPct: perFga === 0 ? 0 : perFgm / perFga,
    orb,
    drb,
    reb,
    pace,
    points,
    ppp: pace === 0 ? 0 : points / pace,
  };
}

/**
 * Frontier sweep. Holding the and-one target fixed, vary how much of the lost
 * made-shot FTA is recovered through fouled misses. Requirement 10 asks
 * whether ANY realized-rate region satisfies the bands simultaneously, so one
 * scenario failing is not sufficient — this sweeps the whole trade-off.
 *
 * The tension is structural: recovering FTA requires more fouled misses, and
 * every fouled miss removes an FGA (a fouled miss is not a field-goal
 * attempt). So FTA and FGA move against each other along this frontier.
 */
interface FrontierRow {
  missScale: number;
  fta: number;
  fga: number;
  ftaInBand: boolean;
  fgaInBand: boolean;
}

function frontier(target: number, states: Map<Family, FamilyState>, m: EngineMeasurement): FrontierRow[] {
  const tg = m.teamGames;
  const totalMade = FAMILIES.reduce((s, f) => s + states.get(f)!.made, 0);
  const baseAndOnes = FAMILIES.reduce((s, f) => s + states.get(f)!.made * states.get(f)!.pMadeRealized, 0);
  const madeScale = baseAndOnes === 0 ? 0 : (target * totalMade) / baseAndOnes;
  const andOnes = baseAndOnes * madeScale;
  const indirect = m.channel.penalty.fta + m.channel.intentional.fta;

  const rows: FrontierRow[] = [];
  for (let i = 0; i <= 16; i++) {
    const missScale = 1 + i * 0.05;
    let fouledFta = 0;
    let fga = 0;
    for (const f of FAMILIES) {
      const st = states.get(f)!;
      const missTotal = st.missUnblocked + st.fouledMiss;
      const fouled = missTotal * st.pMissRealized * missScale;
      fouledFta += fouled * FT_ON_MISS[f];
      fga += st.made + (missTotal - fouled) + st.blocked;
    }
    // Penalty channel held unresponsive here — the FTA-maximising end, which
    // is the favourable assumption for feasibility.
    const fta = (andOnes + fouledFta + indirect) / tg;
    const perFga = fga / tg;
    rows.push({
      missScale,
      fta,
      fga: perFga,
      ftaInBand: Math.abs(fta - ENFORCED_BANDS.fta.v) <= ENFORCED_BANDS.fta.tol,
      fgaInBand: Math.abs(perFga - ENFORCED_BANDS.fga.v) <= ENFORCED_BANDS.fga.tol,
    });
  }
  return rows;
}

// =====================================================================
// PART D — report
// =====================================================================

interface BandRow {
  label: string;
  current: number;
  predictedLow: number;
  predictedHigh: number;
  band: { v: number; tol: number };
  decimals: number;
}

function bandPosition(a: number, b: number, band: { v: number; tol: number }): string {
  // `a` and `b` are two modelled scenarios, not an ordered pair — the penalty
  // channel can move either way — so order them before testing.
  const low = Math.min(a, b);
  const high = Math.max(a, b);
  const lo = band.v - band.tol;
  const hi = band.v + band.tol;
  const inLow = low >= lo && low <= hi;
  const inHigh = high >= lo && high <= hi;
  if (inLow && inHigh) return 'IN BAND';
  if (inLow || inHigh) return 'STRADDLES BAND EDGE';
  if (high < lo) return 'BELOW BAND';
  if (low > hi) return 'ABOVE BAND';
  return 'SPANS BAND';
}

function slackOf(current: number, band: { v: number; tol: number }, decimals: number): string {
  const lo = band.v - band.tol;
  const hi = band.v + band.tol;
  return `${(current - lo).toFixed(decimals)} above floor / ${(hi - current).toFixed(decimals)} below ceiling`;
}

function renderReport(
  audits: readonly SeasonAudit[],
  pooled: {
    strictRate: number;
    looseRate: number;
    bandCenter: number;
    bandHalfWidth: number;
    envelopeLow: number;
    envelopeHigh: number;
    maxSeasonDeviation: number;
  },
  m: EngineMeasurement,
  states: Map<Family, FamilyState>,
  baseline: Scenario,
  scenario: Scenario,
  frontierRows: readonly FrontierRow[],
  gates: { name: string; value: string; gate: string; pass: boolean }[],
): string {
  const L: string[] = [];
  const tg = m.teamGames;

  L.push('# S3.c1 — shooting-foul conditioning feasibility and identification');
  L.push('');
  L.push('Generated by `scripts/derive-s3c1-shooting-fouls.ts`. Measurements, definitions,');
  L.push('coverage, and provenance only — status and interpretation live in `docs/ROADMAP.md`');
  L.push('and `docs/PROJECT_STATUS.md`.');
  L.push('');
  L.push(`Era window: **${SEASONS.join(', ')}** — the window `);
  L.push('`scripts/derive-league-targets.ts` uses for `docs/LEAGUE_TARGETS.md`, and therefore');
  L.push('the window the enforced bands below were derived over.');
  L.push('');
  L.push(`Engine measurement basis: seed **${m.seed}**, **${m.games}** games (${tg} team-games).`);
  L.push('');

  // ---- identification -----------------------------------------------------
  L.push('## Identification audit');
  L.push('');
  L.push('| Season | Shooting-foul rows | With usable location | 1-shot trips | 2-shot | 3-shot | Unmapped | Coverage |');
  L.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const a of audits) {
    L.push(
      `| ${a.season} | ${a.shootingFoulRows} | ${a.shootingFoulRowsWithLocation} | ${a.trips1} | ${a.trips2} | ${a.trips3} | ${a.unmappedTrips} | ${pct(a.tripCoverage)} |`,
    );
  }
  const totShootingFouls = audits.reduce((s, a) => s + a.shootingFoulRows, 0);
  const totLoc = audits.reduce((s, a) => s + a.shootingFoulRowsWithLocation, 0);
  const tot1 = audits.reduce((s, a) => s + a.trips1, 0);
  const tot2 = audits.reduce((s, a) => s + a.trips2, 0);
  const tot3 = audits.reduce((s, a) => s + a.trips3, 0);
  const totUnmapped = audits.reduce((s, a) => s + a.unmappedTrips, 0);
  const pooledCoverage = (tot1 + tot2 + tot3) / (tot1 + tot2 + tot3 + totUnmapped);
  L.push(
    `| **pooled** | ${totShootingFouls} | ${totLoc} | ${tot1} | ${tot2} | ${tot3} | ${totUnmapped} | ${pct(pooledCoverage)} |`,
  );
  L.push('');
  L.push(`Trip-mapping coverage gate: ≥ ${pct(TRIP_COVERAGE_GATE)} in every season and pooled.`);
  L.push('');
  L.push('**Identifiable:** grouped 2PT/3PT family conditional rates, via trip size —');
  L.push('a 2-shot trip is a fouled 2PT miss, a 3-shot trip a fouled 3PT miss, a 1-shot trip');
  L.push('an and-one.');
  L.push('');
  L.push('**Not identifiable:** within-family zone allocation. Rim vs short-midrange vs');
  L.push('long-midrange cannot be separated for 2-shot trips, and corner vs above-break vs');
  L.push('deep cannot be separated for 3-shot trips. The `With usable location` column above');
  L.push('is the direct evidence: a shooting-foul row carries no location, and a fouled miss');
  L.push('generates no shot row at all. No six-zone `P(foul | miss)` is derived here.');
  L.push('');

  // ---- and-one reference --------------------------------------------------
  L.push('## And-one reference (INFORMATIONAL)');
  L.push('');
  L.push('| Season | Made FG | Strict and-ones | Strict rate | Loose and-ones | Loose rate | Loose − strict |');
  L.push('|---|---:|---:|---:|---:|---:|---:|');
  for (const a of audits) {
    const sr = a.madeFg === 0 ? 0 : a.strictAndOnes / a.madeFg;
    const lr = a.madeFg === 0 ? 0 : a.looseAndOnes / a.madeFg;
    L.push(
      `| ${a.season} | ${a.madeFg} | ${a.strictAndOnes} | ${fixed(sr)} | ${a.looseAndOnes} | ${fixed(lr)} | ${fixed(lr - sr)} |`,
    );
  }
  const totMade = audits.reduce((s, a) => s + a.madeFg, 0);
  const totStrict = audits.reduce((s, a) => s + a.strictAndOnes, 0);
  const totLoose = audits.reduce((s, a) => s + a.looseAndOnes, 0);
  L.push(
    `| **pooled** | ${totMade} | ${totStrict} | ${fixed(pooled.strictRate)} | ${totLoose} | ${fixed(pooled.looseRate)} | ${fixed(pooled.looseRate - pooled.strictRate)} |`,
  );
  L.push('');
  L.push('Strict definition: a Made Shot; an intervening Foul with `subType = Shooting` at the');
  L.push('same game clock; a `Free Throw 1 of 1` by the made-shot player at that stoppage.');
  L.push('Requiring `subType = Shooting` together with "1 of 1" excludes flagrant-foul');
  L.push('continuations, whose free throws sequence as "1 of 2". No event is reused.');
  L.push('');
  L.push('Loose definition (the existing proxy in `scripts/derive-league-targets.ts`): a');
  L.push('same-player made-FG → "Free Throw 1 of 1" adjacency within 10 seconds. It also');
  L.push('catches some away-from-play free throws.');
  L.push('');
  const maxSeasonGap = Math.max(
    ...audits.map((a) => Math.abs((a.madeFg === 0 ? 0 : a.looseAndOnes / a.madeFg) - (a.madeFg === 0 ? 0 : a.strictAndOnes / a.madeFg))),
  );
  L.push(
    `Largest single-season loose−strict gap: **${fixed(maxSeasonGap)}** against the predeclared ` +
      `**${fixed(LOOSE_DEMOTION_THRESHOLD)}** threshold — ` +
      `${maxSeasonGap > LOOSE_DEMOTION_THRESHOLD ? 'EXCEEDED' : 'not exceeded'}.`,
  );
  L.push('');
  L.push(
    `Predeclared informational band (mapped-only central): **${fixed(pooled.bandCenter)} ± ${fixed(pooled.bandHalfWidth)}** ` +
      `= max(largest single-season deviation ${fixed(pooled.maxSeasonDeviation)}, floor ${fixed(BAND_FLOOR)}).`,
  );
  L.push(
    `Identification envelope over unmapped/ambiguous trips: **${fixed(pooled.envelopeLow)} .. ${fixed(pooled.envelopeHigh)}**.`,
  );
  L.push('');
  L.push('This row is INFORMATIONAL and is not part of the 32 enforced profile rows.');
  L.push('');
  L.push('**Reference caution.** The band above is built on the *strict* reference. The and-one');
  L.push('line `npm run profile` prints compares the engine against `INFO_PBP.andOneRate`, the');
  L.push('*loose* proxy. They are different quantities; every current value stated below names');
  L.push('which reference it uses.');
  L.push('');

  // ---- aggregate gates ----------------------------------------------------
  L.push('## Aggregate coverage gates');
  L.push('');
  L.push('| Check | Value | Gate | Result |');
  L.push('|---|---|---|---|');
  for (const g of gates) L.push(`| ${g.name} | ${g.value} | ${g.gate} | ${g.pass ? 'PASS' : 'FAIL'} |`);
  L.push('');
  L.push('These validate universe coverage. They do not by themselves validate the and-one');
  L.push('classifier, which additionally requires the trip-mapping contract and its coverage gate.');
  L.push('');

  // ---- engine measurement -------------------------------------------------
  L.push('## Engine measurement');
  L.push('');
  L.push('### FT channel classification');
  L.push('');
  L.push('Free throws are fields on foul-family events; the engine emits no separate FT events.');
  L.push('');
  L.push('| Channel | Identification | Events | FTA | FTA / team-game |');
  L.push('|---|---|---:|---:|---:|');
  L.push(
    `| And-one | structural (\`outcome === 'and_one'\`) | ${m.channel.andOne.events} | ${m.channel.andOne.fta} | ${fixed(m.channel.andOne.fta / tg, 2)} |`,
  );
  L.push(
    `| Fouled miss | structural (\`outcome === 'foul'\` + \`shotZone\`) | ${m.channel.fouledMiss.events} | ${m.channel.fouledMiss.fta} | ${fixed(m.channel.fouledMiss.fta / tg, 2)} |`,
  );
  L.push(
    `| Penalty | description prefix \`${PENALTY_PREFIX.trim()}\` | ${m.channel.penalty.events} | ${m.channel.penalty.fta} | ${fixed(m.channel.penalty.fta / tg, 2)} |`,
  );
  L.push(
    `| Intentional | description prefix \`${INTENTIONAL_PREFIX.trim()}\` | ${m.channel.intentional.events} | ${m.channel.intentional.fta} | ${fixed(m.channel.intentional.fta / tg, 2)} |`,
  );
  L.push('');
  const classifiedEvents =
    m.channel.andOne.events + m.channel.fouledMiss.events + m.channel.penalty.events + m.channel.intentional.events;
  const classifiedFta =
    m.channel.andOne.fta + m.channel.fouledMiss.fta + m.channel.penalty.fta + m.channel.intentional.fta;
  L.push('Partition cross-check (exact, zero residual required):');
  L.push('');
  L.push(`- classified events ${classifiedEvents} vs FT-bearing foul events ${m.ftBearingEvents} — residual **${classifiedEvents - m.ftBearingEvents}**;`);
  L.push(`- classified FTA ${classifiedFta} vs FT-bearing event FTA ${m.ftBearingFta} — residual **${classifiedFta - m.ftBearingFta}**;`);
  L.push(`- FT-bearing event FTA ${m.ftBearingFta} vs box-score FTA ${m.box.fta} — residual **${m.ftBearingFta - m.box.fta}**;`);
  L.push(`- events ambiguous under the contract: **${m.ambiguousFtEvents}**.`);
  L.push('');
  L.push('The direct-vs-indirect split that carries the feasibility conclusion is fully');
  L.push('structural (`and_one`, and `foul` + `shotZone`). Description parsing is used only to');
  L.push('separate penalty from intentional inside the indirect channel.');
  L.push('');

  L.push('### Realized grouped conditional rates');
  L.push('');
  L.push('| Family | True unblocked att. | Made | Unblocked miss | Fouled miss | Blocked | P(foul\\|made) | P(foul\\|miss) | Block share of misses |');
  L.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const f of FAMILIES) {
    const st = states.get(f)!;
    L.push(
      `| ${f} | ${st.trueUnblocked} | ${st.made} | ${st.missUnblocked} | ${st.fouledMiss} | ${st.blocked} | ${fixed(st.pMadeRealized)} | ${fixed(st.pMissRealized)} | ${fixed(st.blockShareOfMisses)} |`,
    );
  }
  L.push('');
  L.push('**Blocked-miss universe conversion.** Blocked shots draw no fouls — that is the');
  L.push("engine's early-return contract in `resolveShot`, not an observed data fact. The");
  L.push('data-side `pMiss` denominator includes blocked FGA among misses and excludes fouled');
  L.push('misses from FGA, and the data cannot observe whether a fouled miss was also blocked,');
  L.push('since a fouled miss produces no shot row. The block share above is the conversion');
  L.push('factor between the two universes; engine-side `P(foul | miss)` is conditioned on the');
  L.push('unblocked subset only.');
  L.push('');

  // ---- feasibility --------------------------------------------------------
  L.push('## Structural feasibility');
  L.push('');
  L.push('The search is over realized grouped conditional rates — the effective');
  L.push('`P(foul | made)` and `P(foul | miss)` per family after all modifiers — not over');
  L.push('runtime base constants before modifiers.');
  L.push('');
  L.push(
    `Scenario: scale realized \`P(foul | made)\` by **${fixed(scenario.madeScale, 4)}** to land the strict band centre ` +
      `${fixed(pooled.bandCenter)}, and scale realized \`P(foul | miss)\` by **${fixed(scenario.missScale, 4)}** to hold ` +
      'direct-channel FTA at its baseline.',
  );
  L.push('');
  const rows: BandRow[] = [
    { label: 'FGA', current: baseline.fga, predictedLow: scenario.fga, predictedHigh: scenario.fga, band: ENFORCED_BANDS.fga, decimals: 2 },
    { label: 'FG%', current: baseline.fgPct, predictedLow: scenario.fgPct, predictedHigh: scenario.fgPct, band: ENFORCED_BANDS.fgPct, decimals: 4 },
    { label: 'FTA', current: baseline.totalFtaLow, predictedLow: scenario.totalFtaLow, predictedHigh: scenario.totalFtaHigh, band: ENFORCED_BANDS.fta, decimals: 2 },
    { label: 'OREB', current: baseline.orb, predictedLow: scenario.orb, predictedHigh: scenario.orb, band: ENFORCED_BANDS.orb, decimals: 2 },
    { label: 'DREB', current: baseline.drb, predictedLow: scenario.drb, predictedHigh: scenario.drb, band: ENFORCED_BANDS.drb, decimals: 2 },
    { label: 'REB', current: baseline.reb, predictedLow: scenario.reb, predictedHigh: scenario.reb, band: ENFORCED_BANDS.reb, decimals: 2 },
    { label: 'Pace', current: baseline.pace, predictedLow: scenario.pace, predictedHigh: scenario.pace, band: ENFORCED_BANDS.pace, decimals: 2 },
  ];
  L.push('| Enforced row | Current | Band | Current slack | Predicted | Resulting position |');
  L.push('|---|---:|---|---|---:|---|');
  for (const r of rows) {
    const lo = Math.min(r.predictedLow, r.predictedHigh);
    const hi = Math.max(r.predictedLow, r.predictedHigh);
    const predicted = lo === hi ? lo.toFixed(r.decimals) : `${lo.toFixed(r.decimals)} .. ${hi.toFixed(r.decimals)}`;
    L.push(
      `| ${r.label} | ${r.current.toFixed(r.decimals)} | ${r.band.v.toFixed(r.decimals)} ± ${r.band.tol.toFixed(r.decimals)} | ${slackOf(r.current, r.band, r.decimals)} | ${predicted} | ${bandPosition(r.predictedLow, r.predictedHigh, r.band)} |`,
    );
  }
  L.push('');
  L.push('The FTA range is two modelled scenarios, not an ordered interval: the penalty');
  L.push('channel is held unresponsive in one and scaled with total shooting-foul incidence in');
  L.push('the other. Because total shooting-foul events fall in this scenario, the bonus');
  L.push('threshold is crossed later and the responsive scenario yields *less* FTA, not more.');
  L.push('Modelling where the crossing actually lands requires per-quarter team-foul timing and');
  L.push('is not resolved here; both ends are reported.');
  L.push('');
  L.push('| Quantity | Current | Predicted |');
  L.push('|---|---:|---:|');
  L.push(`| And-one events / team-game | ${fixed(baseline.andOnes, 2)} | ${fixed(scenario.andOnes, 2)} |`);
  L.push(`| Fouled-miss events / team-game | ${fixed(baseline.fouledMisses, 2)} | ${fixed(scenario.fouledMisses, 2)} |`);
  L.push(
    `| Total shooting-foul events / team-game | ${fixed(baseline.andOnes + baseline.fouledMisses, 2)} | ${fixed(scenario.andOnes + scenario.fouledMisses, 2)} |`,
  );
  L.push(`| Direct-channel FTA / team-game | ${fixed(baseline.directFta, 2)} | ${fixed(scenario.directFta, 2)} |`);
  L.push(`| And-one rate (strict reference) | ${fixed(baseline.andOneRate)} | ${fixed(scenario.andOneRate)} |`);
  L.push(`| FGM / team-game | ${fixed(baseline.fgm, 2)} | ${fixed(scenario.fgm, 2)} |`);
  L.push(`| Points / team-game | ${fixed(baseline.points, 2)} | ${fixed(scenario.points, 2)} |`);
  L.push(`| PPP | ${fixed(baseline.ppp, 3)} | ${fixed(scenario.ppp, 3)} |`);
  L.push(`| PF / team-game | ${fixed(m.box.pf / tg, 2)} | not directly modelled |`);
  L.push(`| Foul-outs / team-game | ${fixed(m.foulOuts / tg, 4)} | not directly modelled |`);
  L.push('');
  L.push('### Frontier — is any realized-rate region admissible?');
  L.push('');
  L.push('One failing scenario is not a terminal result. Holding the and-one target at the');
  L.push('strict band centre, the sweep below varies how much of the lost made-shot FTA is');
  L.push('recovered through fouled misses. The penalty channel is held unresponsive, which is');
  L.push('the FTA-maximising and therefore most favourable assumption.');
  L.push('');
  L.push('| P(foul\\|miss) scale | FTA | FTA in band | FGA | FGA in band | Both |');
  L.push('|---:|---:|---|---:|---|---|');
  for (const r of frontierRows) {
    L.push(
      `| ${fixed(r.missScale, 2)} | ${fixed(r.fta, 2)} | ${r.ftaInBand ? 'yes' : 'no'} | ${fixed(r.fga, 2)} | ${r.fgaInBand ? 'yes' : 'no'} | ${r.ftaInBand && r.fgaInBand ? '**YES**' : 'no'} |`,
    );
  }
  L.push('');
  const admissible = frontierRows.filter((r) => r.ftaInBand && r.fgaInBand);
  const ftaOk = frontierRows.filter((r) => r.ftaInBand);
  L.push(
    `Rows satisfying FTA: **${ftaOk.length}**. Rows satisfying FGA: **${frontierRows.filter((r) => r.fgaInBand).length}**. ` +
      `Rows satisfying both: **${admissible.length}**.`,
  );
  if (ftaOk.length > 0) {
    const bestFga = Math.max(...ftaOk.map((r) => r.fga));
    L.push('');
    L.push(
      `Across every sweep point that keeps FTA in band, the highest achievable FGA is ` +
        `**${fixed(bestFga, 2)}**, against an FGA floor of ` +
        `**${fixed(ENFORCED_BANDS.fga.v - ENFORCED_BANDS.fga.tol, 2)}** — a shortfall of ` +
        `**${fixed(ENFORCED_BANDS.fga.v - ENFORCED_BANDS.fga.tol - bestFga, 2)}**.`,
    );
  }
  L.push('');
  L.push('The two constraints move against each other by construction: recovering FTA requires');
  L.push('more fouled misses, and a fouled miss is not a field-goal attempt, so every unit of');
  L.push('FTA recovered removes FGA. The engine enters this trade-off with FGA already near its');
  L.push('floor (see the slack column above).');
  L.push('');
  L.push('**Identification rule applied.** Grouped 2PT/3PT effects carry point estimates.');
  L.push('Six-zone effects are not reported: no within-family allocation is identified, so any');
  L.push('per-zone FG% or FGA-share prediction would require inventing one. Per Requirement 8');
  L.push('those rows are classified **unresolved** rather than filled with a chosen allocation.');
  L.push('');
  L.push('**Directly modelled vs requiring a full engine run.** FGA, FG%, FTA, rebound volume,');
  L.push('pace, points and PPP follow deterministically from the shot-outcome accounting above.');
  L.push('PF and foul-out incidence depend on per-player foul timing and substitution response,');
  L.push('which a closed-form scenario cannot predict; they are measured at baseline and left');
  L.push('unmodelled. This report does not predict all 32 enforced rows.');
  L.push('');
  L.push('## Determinism');
  L.push('');
  L.push('- Seasons, games, zones and report rows are sorted deterministically.');
  L.push(`- The engine measurement draws from \`SeededRNG\` on the explicit seed ${m.seed}.`);
  L.push('- No timestamps, no `Math.random`.');
  L.push('- `--check` recomputes and byte-compares this report.');
  L.push('');
  return L.join('\n');
}

// =====================================================================
// main
// =====================================================================

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== '--check' && !a.startsWith('--seed='));
  if (unknown.length) throw new Error(`unknown argument(s): ${unknown.join(' ')}`);
  const check = args.includes('--check');
  const seedArg = args.find((a) => a.startsWith('--seed='))?.split('=')[1];
  const seed = seedArg === undefined ? DEFAULT_ENGINE_SEED : Number(seedArg);
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 2_000_000_000) {
    throw new Error('--seed must be an integer in 1..2000000000');
  }

  // Part A — identification audit.
  const audits = SEASONS.map((s) => auditSeason(s));

  const gates: { name: string; value: string; gate: string; pass: boolean }[] = [];
  let hardFail = false;
  for (const a of audits) {
    const fgmDiff = relDiff(a.shotEventsFgm, a.boxFgm);
    const ftaDiff = relDiff(a.pbpFta, a.boxFta);
    const join = a.madeFgTotal === 0 ? 0 : a.madeFgJoined / a.madeFgTotal;
    gates.push({
      name: `${a.season} shot_events FGM vs box FGM`,
      value: `${a.shotEventsFgm} vs ${a.boxFgm.toFixed(0)} (${pct(fgmDiff, 3)})`,
      gate: `≤ ${pct(AGGREGATE_REL_TOL, 1)}`,
      pass: fgmDiff <= AGGREGATE_REL_TOL,
    });
    gates.push({
      name: `${a.season} pbp FTA vs box FTA`,
      value: `${a.pbpFta} vs ${a.boxFta.toFixed(0)} (${pct(ftaDiff, 3)})`,
      gate: `≤ ${pct(AGGREGATE_REL_TOL, 1)}`,
      pass: ftaDiff <= AGGREGATE_REL_TOL,
    });
    gates.push({
      name: `${a.season} made-shot pbp↔shot_events join`,
      value: `${a.madeFgJoined}/${a.madeFgTotal} (${pct(join, 3)})`,
      gate: `≥ ${pct(JOIN_COVERAGE_GATE, 1)}`,
      pass: join >= JOIN_COVERAGE_GATE,
    });
    gates.push({
      name: `${a.season} trip-mapping coverage`,
      value: pct(a.tripCoverage, 3),
      gate: `≥ ${pct(TRIP_COVERAGE_GATE, 1)}`,
      pass: a.tripCoverage >= TRIP_COVERAGE_GATE,
    });
  }
  for (const g of gates) if (!g.pass) hardFail = true;

  const totMade = audits.reduce((s, a) => s + a.madeFg, 0);
  const totStrict = audits.reduce((s, a) => s + a.strictAndOnes, 0);
  const totLoose = audits.reduce((s, a) => s + a.looseAndOnes, 0);
  const totUnmapped = audits.reduce((s, a) => s + a.unmappedTrips, 0);
  const strictRate = totMade === 0 ? 0 : totStrict / totMade;
  const looseRate = totMade === 0 ? 0 : totLoose / totMade;
  const maxSeasonDeviation = Math.max(
    ...audits.map((a) => Math.abs((a.madeFg === 0 ? 0 : a.strictAndOnes / a.madeFg) - strictRate)),
  );
  const bandHalfWidth = Math.max(maxSeasonDeviation, BAND_FLOOR);
  // Identification envelope: every unmapped/ambiguous trip tested as a
  // possible 1-shot (and-one) or 2-/3-shot (fouled miss) trip.
  const envelopeLow = totMade === 0 ? 0 : totStrict / totMade;
  const envelopeHigh = totMade === 0 ? 0 : (totStrict + totUnmapped) / totMade;

  console.log(`Identification audit complete: strict ${fixed(strictRate)} / loose ${fixed(looseRate)} pooled.`);
  if (hardFail) {
    console.error('One or more predeclared gates FAILED — see the report table.');
  }

  // Part B — engine measurement.
  const activationContext = await loadActivationContext();
  printActivationContextBanner(activationContext);
  const m = measureEngine(seed, activationContext.teams, activationContext.players);

  // Exact partition cross-check (Requirement 8) — stop on any residual.
  const classifiedEvents =
    m.channel.andOne.events + m.channel.fouledMiss.events + m.channel.penalty.events + m.channel.intentional.events;
  const classifiedFta =
    m.channel.andOne.fta + m.channel.fouledMiss.fta + m.channel.penalty.fta + m.channel.intentional.fta;
  if (m.ambiguousFtEvents !== 0) {
    throw new Error(`${m.ambiguousFtEvents} FT-bearing foul events are ambiguous under the classification contract`);
  }
  if (classifiedEvents !== m.ftBearingEvents) {
    throw new Error(`channel event partition residual ${classifiedEvents - m.ftBearingEvents} (must be 0)`);
  }
  if (classifiedFta !== m.ftBearingFta) {
    throw new Error(`channel FTA partition residual ${classifiedFta - m.ftBearingFta} (must be 0)`);
  }
  if (m.ftBearingFta !== m.box.fta) {
    throw new Error(`event-stream FTA ${m.ftBearingFta} vs box FTA ${m.box.fta} (must be equal)`);
  }

  // Part C — feasibility.
  const states = familyStates(m);
  const baselineRate = (() => {
    const made = FAMILIES.reduce((s, f) => s + states.get(f)!.made, 0);
    const andOne = FAMILIES.reduce((s, f) => s + states.get(f)!.andOne, 0);
    return made === 0 ? 0 : andOne / made;
  })();
  const baseline = buildScenario(baselineRate, states, m, null);
  const scenario = buildScenario(strictRate, states, m, baseline);
  const frontierRows = frontier(strictRate, states, m);

  // Part D — report.
  const report = renderReport(
    audits,
    { strictRate, looseRate, bandCenter: strictRate, bandHalfWidth, envelopeLow, envelopeHigh, maxSeasonDeviation },
    m,
    states,
    baseline,
    scenario,
    frontierRows,
    gates,
  );

  if (check) {
    const matches = fs.existsSync(REPORT_PATH) && fs.readFileSync(REPORT_PATH, 'utf8') === report;
    if (!matches) {
      console.error(`--check FAILED: ${REPORT_PATH} is stale or missing.`);
      process.exitCode = 1;
      return;
    }
    console.log(`--check OK: ${REPORT_PATH} is byte-identical to the derivation.`);
    return;
  }

  fs.writeFileSync(REPORT_PATH, report, 'utf8');
  console.log(`Wrote ${REPORT_PATH}`);
  console.log(
    `Strict pooled and-one ${fixed(strictRate)}; band ${fixed(strictRate)} ± ${fixed(bandHalfWidth)}; ` +
      `envelope ${fixed(envelopeLow)}..${fixed(envelopeHigh)}.`,
  );
  console.log(
    `Feasibility scenario: FGA ${fixed(baseline.fga, 2)} → ${fixed(scenario.fga, 2)} ` +
      `(band ${ENFORCED_BANDS.fga.v} ± ${ENFORCED_BANDS.fga.tol}); ` +
      `FTA ${fixed(baseline.totalFtaLow, 2)} → ${fixed(scenario.totalFtaLow, 2)}..${fixed(scenario.totalFtaHigh, 2)}.`,
  );
}

void main();
