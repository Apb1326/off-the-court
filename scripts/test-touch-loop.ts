/**
 * The touch loop (S4.3), its defense (S4.4), and rebounds, second chances and
 * fast breaks (S4.5a): the clock, the ball and the matchups have to add up on
 * every play, each possession must own its random rolls, and every steal, block,
 * foul and rebound must come from a player in a position to make it.
 *
 * Its parts do not depend on each other, so each runs in a process of its own.
 *
 * Run: node --import tsx scripts/test-touch-loop.ts
 */
import { fork } from 'child_process';
import { readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { GameDiagObserver, simulateGame } from '../src/engine';
import { PLAY_TYPE_SHOT_ZONES, POINTS_BY_ZONE, TEAM_FOUL_BONUS_THRESHOLD, TOUCH_FLIGHT_SECONDS } from '../src/engine/constants';
import { generateSchedule } from '../src/engine/schedule';
import { ROLLS_PER_DECISION } from '../src/engine/touch/actions';
import { LOOKS } from '../src/engine/touch/court';
import { assignMatchups, isBig } from '../src/engine/touch/matchups';
import { contestOdds } from '../src/engine/touch/openness';
import { SeededRNG, possessionSeed } from '../src/lib/rng';
import { PlayByPlayEvent } from '../src/models/game';
import { Player } from '../src/models/player';
import { DefensiveSystem, Team } from '../src/models/team';
import { LiveBallChecks, checkReboundMechanics, foulTroubleGames, sixthFouls } from './live-ball-checks';

const GAMES = 150;
const MAX_BACKED_OUT = 0.12; // share of won drives the handler then backs out
const MAX_SLOT_SHARE = 0.35; // of penalty free throws; the first player in the lineup used to take nearly all
const AB_GAMES = 60;
const USAGE_GAMES = 60;
const FOUL_GAMES = 160;
const MIN_LIVE_SIXTH_FOULS = 20;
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
const BEATS = ['drives past', 'gets a step on', 'is cut off by'];

type Decision = Parameters<NonNullable<GameDiagObserver['onDecision']>>[0];
/** A decision and the number of rolls drawn before it. */
type Seen = Decision & { rolls: number };
const openness = { open: { n: 0, beaten: 0, wide: 0 }, other: { n: 0, beaten: 0, wide: 0 } };
const fouls = { 2: { made: 0, onMade: 0, missed: 0, onMissed: 0 }, 3: { made: 0, onMade: 0, missed: 0, onMissed: 0 } };
const slots = new Map<number, number>();
let switches = 0;
let scrambles = 0;
let screenSwitches = 0;
let illegalScreens = 0;
let breakDecisions = 0;

const rosters = new Map<string, Player[]>();
const nameOf = new Map<string, string>();
const report: string[] = [];
const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

let wonDrives = 0;
let backedOut = 0;

function checkClock(events: PlayByPlayEvent[], where: string): void {
  events.forEach((e, i) => {
    const prev = events[i - 1] as PlayByPlayEvent | undefined;
    const same = prev?.possessionNumber === e.possessionNumber;
    const at = () => ({ where, prev, e });

    if (prev && !same && e.type === 'transition') {
      check('a fast break needs a live ball', prev.quarter === e.quarter && (prev.stealPlayerId !== undefined
        || (prev.reboundType === 'defensive' && prev.reboundPlayerId !== undefined)), at);
    }
    if (e.outcome === 'foul' && e.ballLocation === undefined) {
      check('an early foul beats the shot clock', e.shotClock > 0 || e.gameClock === 0, at);
    }
    if (prev?.outcome === 'drive' && prev.ballLocation === 'paint') {
      wonDrives++;
      if (e.outcome === 'hold') backedOut++;
    }
    if (e.ballLocation === undefined) return; // an intentional or loose-ball foul
    check('the clock ends on zero or above', e.gameClock >= 0 && e.shotClock >= 0, at);
    if (e.turnoverType === 'shot_clock_violation') check('a violation means the shot clock ran out', e.shotClock === 0 && e.gameClock > 0, at);
    if (e.outcome === 'end_of_period') check('a period ends with its clock at zero', e.gameClock === 0, at);

    // Time: every second between two events belongs to the touch or to a pass in the air.
    if (same && e.secondsHeld !== undefined) {
      const keeps = prev!.outcome !== 'pass' && isStep(prev!);
      const thrown = e.outcome === 'pass' || e.stealCause === 'bad_pass' || e.turnoverType === 'bad_pass';
      const expected = e.secondsHeld - (keeps ? prev!.secondsHeld! : 0) + (thrown ? TOUCH_FLIGHT_SECONDS : 0);
      check('no second is skipped or counted twice', near(prev!.gameClock - e.gameClock, expected), at);
      check('every decision takes time', prev!.gameClock > e.gameClock, at);
      // The shot clock the play resumed on: it changes only off the rim or after a foul.
      const offRim = prev!.reboundType === 'offensive' && !prev!.blockPlayerId;
      const resumed = offRim ? 14 : prev!.outcome === 'foul' ? Math.max(prev!.shotClock, 14) : prev!.shotClock;
      check('the shot clock follows the rules', near(prev!.gameClock - e.gameClock, Math.min(resumed, prev!.gameClock) - e.shotClock), at);
    }

    if (e.outcome === 'drive' && prev && isStep(prev)) {
      // A step in the backcourt is the one that brings it over, unless it was a pass to someone still there.
      check('a drive starts on the perimeter', prev.ballLocation !== 'paint' && !(prev.outcome === 'pass' && prev.ballLocation === 'backcourt'), at);
    }
    if (e.shotZone) {
      const paint = e.ballLocation === 'paint';
      const allowed = paint ? ['rim', 'short_midrange'].includes(e.shotZone)
        : e.shotZone !== 'rim' && !(e.dribbles! > 0 && e.shotZone === 'corner_three');
      check('every shot is possible from where the ball is', allowed && e.ballLocation !== 'backcourt' && e.shotStyle === (paint ? 'paint' : 'jumper'), at);
    }
  });
}

let rollCount = 0;
/** Counts every roll any stream draws while `run` plays. */
function countingRolls<T>(run: () => T): T {
  const original = SeededRNG.prototype.next;
  SeededRNG.prototype.next = function (this: SeededRNG) {
    rollCount++;
    return original.call(this);
  };
  try {
    return run();
  } finally {
    SeededRNG.prototype.next = original;
  }
}

function watch(onDecisionCap: () => void) {
  let written = 0;
  const decisions: Seen[] = [];
  const whistles = new Set<number>(); // events written before each dead ball, the only time players can change
  const selections: Parameters<LiveBallChecks['addGame']>[0]['selections'] = [];
  const observer: GameDiagObserver = {
    onInitialSelection: (info) => selections.push({ at: written, info }),
    onDecisionCap, onEvent: () => written++, onDeadBall: () => whistles.add(written),
    onDecision: (d) => decisions.push({ ...d, rolls: rollCount }),
  };
  return { decisions, whistles, selections, observer };
}

const isStep = (e: PlayByPlayEvent) => ['pass', 'hold', 'drive', 'screen', 'post'].includes(e.outcome);

/** Each decision knows who guards whom; the event it led to must fit. */
function checkDefense(events: PlayByPlayEvent[], decisions: Seen[], whistles: Set<number>, starters: string[], where: string): void {
  const starts = new Map<string, { at: number; men: ReadonlyMap<string, string> }>(); // each offense's last possession start
  const sixth = [...sixthFouls(events)];
  decisions.forEach((d, i) => {
    const e = events[d.eventIndex];
    const before = decisions[i - 1] as Seen | undefined;
    const last = events[d.eventIndex - 1] as PlayByPlayEvent | undefined;
    const at = () => ({ where, last, e, guarding: [...d.guarding] });
    const guard = d.guarding.get(d.handlerId)!;
    const same = before?.possessionNumber === d.possessionNumber;

    // Changes of assignment.
    const changed = same ? [...d.guarding].filter(([p, g]) => before!.guarding.get(p) !== g) : [];
    if (same && d.eventIndex === before!.eventIndex + 1 && isStep(events[before!.eventIndex])) {
      const by = events[before!.eventIndex];
      const trade = / trade men$/.test(by.description);
      if (by.type === 'transition') breakDecisions++;
      // On a screen or a handoff the defenders of the two players in it may switch.
      const other = by.outcome === 'screen' ? by.screenerPlayerId : by.passKind === 'handoff' ? by.receiverPlayerId : undefined;
      const swap = by.screenCoverage === 'switch' && other !== undefined;
      if (swap) {
        screenSwitches++;
        const [mine, theirs] = [before!.guarding.get(by.primaryPlayerId)!, before!.guarding.get(other)!];
        check('a switch trades the two defenders it names', d.guarding.get(other) === mine && d.guarding.get(by.primaryPlayerId) === theirs
          && mine !== theirs && by.description.endsWith(' switch') && [mine, theirs].every((id) => by.description.includes(nameOf.get(id)!)), at);
      }
      check('assignments change only when two defenders trade men', swap ? changed.every(([p]) => p === by.primaryPlayerId || p === other) : trade
        ? by.outcome === 'pass' && changed.length === 2 && changed.every(([p]) => p === by.primaryPlayerId || p === by.openPlayerId)
          && d.guarding.get(by.openPlayerId!) === before!.guarding.get(by.primaryPlayerId)
        : changed.length === 0, at);
      if (trade) switches++;
      check('every decision draws the same number of rolls', d.rolls - before!.rolls === ROLLS_PER_DECISION, () => ({ where, drew: d.rolls - before!.rolls, e }));
    }
    if (!same) {
      const previous = starts.get(e.possessionTeamId);
      // Getting back on a break, the defender now on the ball may have traded with one other. Undo it to see who was meant to guard whom.
      const men = new Map(d.guarding);
      const scramble = / and (.+) trade men getting back\. /.exec(e.description);
      if (scramble) {
        scrambles++;
        const other = [...d.guarding].find(([p, g]) => p !== d.handlerId && nameOf.get(g) === scramble[1]);
        check('men are traded getting back only on a break, with the defender now on the ball', e.type === 'transition' && other !== undefined
          && e.description.startsWith(`${nameOf.get(guard)} and `), at);
        if (other) men.set(d.handlerId, other[1]).set(other[0], guard);
      }
      // With no whistle in between, the same ten players are still out there. A sixth foul can also bring one on.
      const sameTen = previous && previous.men.size === men.size && [...men].every(([p, g]) => previous.men.has(p) && [...previous.men.values()].includes(g));
      if (previous && !(scramble && new Set(men.values()).size < 5) && ![...whistles].some((w) => w > previous.at && w <= d.eventIndex)) {
        check('the same ten stay on until a whistle or a sixth foul', sameTen === true || sixth.some((at) => at >= previous.at && at < d.eventIndex), at);
        if (sameTen) check('switches end with the possession; set matchups go on', [...men].every(([p, g]) => previous.men.get(p) === g), at);
      }
      // A short-handed defender covers two, so their name does not say which man was traded.
      if (scramble && new Set(men.values()).size < 5) starts.delete(e.possessionTeamId);
      else starts.set(e.possessionTeamId, { at: d.eventIndex, men });
    }

    if (e.outcome === 'turnover' && e.offBall) {
      illegalScreens++;
      check('an illegal screen is on a teammate of the handler, who loses the ball', e.primaryPlayerId === e.foulPlayerId && e.primaryPlayerId !== d.handlerId
        && d.guarding.has(e.primaryPlayerId) && e.turnoverType === 'offensive_foul' && e.freeThrowsAttempted === undefined, at);
    }

    // Who made the play.
    const helper = e.helpPlayerId;
    if (helper && e.openPlayerId && e.outcome !== 'pass') {
      check('the open player is the helper\'s man', d.guarding.get(e.openPlayerId) === helper && e.openPlayerId !== e.primaryPlayerId, at);
    }
    if (e.outcome === 'drive') {
      check('a drive names the defender on the ball', BEATS.some((beats) => e.description.includes(` ${beats} ${nameOf.get(guard)}`)), at);
    }
    if (e.stealPlayerId) {
      check('every steal comes from a defender in the play', e.stealCause === 'bad_pass'
        ? [...d.guarding.values()].includes(e.stealPlayerId) || d.guarding.size < 5 // a spare defender when the offense is short-handed
        // Without a drive, only a defender already doubling the ball can be the second one.
        : e.stealPlayerId === guard || (e.stealPlayerId === helper && (e.duringDrive || e.openPlayerId !== undefined)), at);
    }
    if (e.shotZone) {
      const contester = helper && !e.doubleTeam ? helper : guard;
      for (const who of [e.blockPlayerId, e.foulPlayerId]) {
        if (who) check('every block and shooting foul comes from the defender contesting the shot', who === contester, at);
      }
    } else if (e.outcome === 'foul') {
      check('every other foul is by the fouled player\'s own defender', e.foulPlayerId === d.guarding.get(e.primaryPlayerId), at);
      check('nobody fouls a player they have left open', !e.offBall || e.primaryPlayerId !== e.openPlayerId, at);
      check('the player who is fouled was in the play', e.offBall ? e.primaryPlayerId !== d.handlerId : e.primaryPlayerId === d.handlerId, at);
    }
    if (e.outcome === 'pass' && helper) {
      const next = events[d.eventIndex + 1];
      if (next?.contest && POINTS_BY_ZONE[next.shotZone!] === 3) {
        const found = openness[e.receiverPlayerId === e.openPlayerId ? 'open' : 'other'];
        found.n++;
        if (e.advantage === 'beaten') found.beaten++;
        if (next.contest === 'open') found.wide++;
      }
    }
  });

  // Team fouls, counted from the stream: only the defense's, never an offensive foul.
  const teamFouls = new Map<string, number>();
  for (const e of events) {
    if (e.shotZone && e.outcome !== 'turnover') {
      const f = fouls[POINTS_BY_ZONE[e.shotZone] as 2 | 3];
      if (e.shotMade) { f.made++; if (e.outcome === 'and_one') f.onMade++; } else if (!e.blockPlayerId) { f.missed++; if (e.outcome === 'foul') f.onMissed++; }
    }
    if (!e.foulPlayerId || e.outcome === 'turnover') continue;
    const key = `${Math.min(e.quarter, 4)} ${e.possessionTeamId}`; // overtime carries on from the fourth quarter
    const count = (teamFouls.get(key) ?? 0) + 1;
    teamFouls.set(key, count);
    if (e.shotZone || e.description.startsWith('Intentional')) continue;
    check('two free throws exactly when the defense is in the penalty', (e.freeThrowsAttempted === 2) === (count >= TEAM_FOUL_BONUS_THRESHOLD), () => ({ where, count, e }));
    if (e.freeThrowsAttempted && starters.length > 0) {
      const slot = starters.indexOf(e.primaryPlayerId);
      slots.set(slot < 0 ? -1 : slot % 5, (slots.get(slot < 0 ? -1 : slot % 5) ?? 0) + e.freeThrowsAttempted);
    }
  }
}

/** What the mechanics do in lineups built to show them. */
function checkMechanics(home: Team, away: Team, five: Player[], part: 'defense' | 'boards' | 'plays'): void {
  const build: Build = (side, changes) =>
    (['PG', 'SG', 'SF', 'PF', 'C'] as const).map((position, i): Player => {
      const flat = Object.fromEntries(Object.keys(five[0].ratings).map((k) => [k, 45])) as unknown as Player['ratings'];
      const base: Player = { ...five[0], id: `${side}${i}`, lastName: `${side}${i}`, position, height: 75 + 2 * i, ratings: flat };
      const { ratings, tendencies, ...rest } = changes(base, i);
      return { ...base, ...rest, ratings: { ...flat, ...ratings }, tendencies: { ...base.tendencies, usageRate: 0.2, ...tendencies } };
    });
  const lineup = (t: Team, ps: Player[], system: Partial<DefensiveSystem> = {}): Team => ({
    ...t, roster: ps.map((p) => p.id),
    rotation: { starters: ps.map((p) => p.id) as Team['rotation']['starters'], rotationOrder: ps.map((p) => p.id), minuteTargets: Object.fromEntries(ps.map((p) => [p.id, 48])) },
    defensiveSystem: { ...t.defensiveSystem, ...system },
  });
  if (part === 'boards') {
    checkReboundMechanics(check, report, home, away, build, lineup, AB_GAMES * 2);
    return;
  }
  /** What happens with the ball when the home team has it, over many seeds. */
  const attack = (off: Player[], def: Player[], system: Partial<DefensiveSystem> = {}): PlayByPlayEvent[] => {
    const all: PlayByPlayEvent[] = [];
    for (let seed = 1; seed <= AB_GAMES * 4; seed++) {
      const sim = simulateGame(lineup(home, off), lineup(away, def, system), off, def, 'ab', 'ab', 'ab', seed);
      all.push(...sim.playByPlay.filter((e) => e.possessionTeamId === home.id && e.ballLocation !== undefined));
    }
    return all;
  };

  if (part === 'plays') {
    checkPlays(home, away, build, lineup, attack);
    return;
  }

  // The ball stays with the point guard, so the thief on them gets the strips. They seldom use
  // a screen, because a switch would put the other thief on the ball.
  const guardLed = build('o', (_, i) => ({ ratings: i === 0 ? { ballHandling: 70 } : { ballHandling: 10 }, tendencies: { usageRate: i === 0 ? 0.40 : 0.10, isolationFreq: i === 0 ? 0.4 : 0.02, pickAndRollBallHandlerFreq: 0, handoffFreq: 0 } }));
  const strips = (thief: number) => {
    const taken = attack(guardLed, build('d', (_, i) => ({ ratings: { steal: i === thief ? 78 : 25 } }))).filter((e) => e.stealCause === 'lost_ball');
    return taken.filter((e) => e.stealPlayerId === `d${thief}`).length / taken.length;
  };
  const [onBall, offBall] = [strips(0), strips(4)];
  report.push(`An elite thief's share of strips: ${pct(onBall)} guarding the ball, ${pct(offBall)} guarding the center`);
  check('a thief strips more when guarding the ball', onBall > offBall + 0.1, () => ({ onBall, offBall }));

  // One rim protector among equals: compare drives at them with drives at someone else.
  const alike = build('o', () => ({ position: 'SF', height: 79 }));
  const oneBig = build('d', (_, i) => ({ position: 'SF', height: i === 2 ? 83 : 79, ratings: i === 2 ? { block: 76, interiorDefense: 76, defensiveIQ: 60 } : {} }));
  const seen = { ball: { drives: 0, blocks: 0 }, weak: { drives: 0, blocks: 0 } };
  for (let seed = 1; seed <= AB_GAMES; seed++) {
    const { decisions, observer } = watch(() => undefined);
    const { playByPlay } = simulateGame(lineup(home, alike), lineup(away, oneBig), alike, oneBig, 'ab', 'ab', 'ab', seed, new Map(), observer);
    for (const d of decisions) {
      const drive = playByPlay[d.eventIndex], next = playByPlay[d.eventIndex + 1];
      if (drive.outcome !== 'drive' || drive.ballLocation !== 'paint' || drive.possessionTeamId !== home.id) continue;
      const role = seen[d.guarding.get(d.handlerId) === 'd2' ? 'ball' : 'weak'];
      role.drives++;
      if (next.blockPlayerId === 'd2') role.blocks++;
    }
  }
  const weakSide = seen.weak.blocks / seen.weak.drives, onTheBall = seen.ball.blocks / seen.ball.drives;
  report.push(`A rim protector blocks ${pct(weakSide)} of won drives from the weak side, ${pct(onTheBall)} when guarding the driver`);
  check('a rim protector blocks more from the weak side', weakSide > onTheBall, () => seen);

  // Defensive settings, on two real teams.
  const all = (system: Partial<DefensiveSystem>) => {
    let steals = 0, called = 0, paint = 0, paintMade = 0, threes = 0, open = 0;
    for (let seed = 1; seed <= AB_GAMES * 2; seed++) {
      const with_ = (t: Team): Team => ({ ...t, defensiveSystem: { ...t.defensiveSystem, ...system } });
      const own = (t: Team) => rosters.get(t.id)!;
      for (const e of simulateGame(with_(home), with_(away), own(home), own(away), 'ab', 'ab', 'ab', seed).playByPlay) {
        if (e.ballLocation === undefined) continue;
        if (e.stealPlayerId) steals++;
        if (e.foulPlayerId && e.outcome !== 'turnover') called++;
        if (!e.shotZone || e.outcome === 'foul') continue;
        if (e.ballLocation === 'paint') { paint++; if (e.shotMade) paintMade++; }
        if (POINTS_BY_ZONE[e.shotZone] === 3) { threes++; if (e.contest === 'open') open++; }
      }
    }
    return { steals, called, paint: paintMade / paint, open: open / threes, openThrees: open };
  };
  const packed = all({ helpDefenseAggression: 0.9 }), sparse = all({ helpDefenseAggression: 0.1 });
  report.push(`Aggressive help against little: paint shooting ${pct(packed.paint)} against ${pct(sparse.paint)}, open threes ${packed.openThrees} against ${sparse.openThrees}`);
  check('more help hurts shooting inside', packed.paint < sparse.paint, () => ({ packed, sparse }));
  check('more help opens threes', packed.openThrees > sparse.openThrees, () => ({ packed, sparse }));
  const hard = all({ intensity: 0.9 }), soft = all({ intensity: 0.1 });
  report.push(`High intensity against low: ${hard.steals} steals against ${soft.steals}, ${hard.called} fouls against ${soft.called}`);
  check('more intensity brings steals and fouls', hard.steals > soft.steals && hard.called > soft.called, () => ({ hard, soft }));
}

type Build = (side: string, changes: (p: Player, i: number) => Partial<Omit<Player, 'ratings' | 'tendencies'>>
  & { ratings?: Partial<Player['ratings']>; tendencies?: Partial<Player['tendencies']> }) => Player[];

/** Screens, post-ups and rolls, in lineups built to show them. */
function checkPlays(
  home: Team, away: Team, build: Build, lineup: Parameters<typeof checkReboundMechanics>[5],
  attack: (off: Player[], def: Player[], system?: Partial<DefensiveSystem>) => PlayByPlayEvent[],
): void {
  // Switching against dropping: open pull-ups behind a screen, and small defenders left on big men.
  const running = build('o', (_, i) => ({ height: 74 + 3 * i, tendencies: i === 0 ? { usageRate: 0.35, pickAndRollBallHandlerFreq: 0.5 } : i === 4 ? { pickAndRollScreenerFreq: 0.4 } : { pickAndRollScreenerFreq: 0.02 } }));
  const guarding = build('d', (_, i) => ({ height: 74 + 3 * i }));
  const coverage = (scheme: DefensiveSystem['scheme']) => {
    let pullUps = 0, open = 0, screened = 0, small = 0, seen = 0;
    for (let seed = 1; seed <= AB_GAMES; seed++) {
      const { decisions, observer } = watch(() => undefined);
      const { playByPlay } = simulateGame(lineup(home, running), lineup(away, guarding, { scheme }), running, guarding, 'ab', 'ab', 'ab', seed, new Map(), observer);
      decisions.forEach((d, i) => {
        const before = playByPlay[d.eventIndex - 1] as PlayByPlayEvent | undefined;
        if (before?.outcome !== 'screen' || before.screenerPlayerId !== 'o4') return;
        const isSmall = (x: Seen) => ['d0', 'd1'].includes(x.guarding.get('o4')!);
        if (isSmall(decisions[i - 1])) return; // already
        seen++;
        if (isSmall(d)) small++;
      });
      playByPlay.forEach((e, i) => {
        if (e.outcome === 'screen' && e.possessionTeamId === home.id) screened++;
        if (playByPlay[i - 1]?.outcome !== 'screen' || e.shotStyle !== 'jumper' || e.possessionTeamId !== home.id) return;
        pullUps++;
        if (e.contest === 'open' || e.contest === 'lightly_contested') open++;
      });
    }
    return { open: open / screened, pullUps, small: small / seen };
  };
  const drop = coverage('man'), trade = coverage('switch_all');
  report.push(`Loosely guarded pull-ups per screen: ${pct(drop.open)} when bigs drop, ${pct(trade.open)} when everyone switches; it puts a guard on the center ${pct(drop.small)} and ${pct(trade.small)} of the time`);
  check('switching gives up fewer open pull-ups', trade.open < drop.open, () => ({ drop, trade }));
  check('switching leaves small defenders on big men', trade.small > drop.small + 0.1, () => ({ drop, trade }));

  // The same post player against a small, weak defender and a big, strong one.
  const poster = build('o', (_, i) => (i === 4 ? { height: 83, ratings: { interiorScoring: 60, strength: 60 }, tendencies: { postUpFreq: 0.5, usageRate: 0.3 } } : { tendencies: { postUpFreq: 0.01 } }));
  const posted = (height: number, rating: number) => {
    const plays = attack(poster, build('d', () => ({ position: 'SF', height, ratings: { strength: rating, interiorDefense: rating } })));
    let backs = 0, won = 0, points = 0, n = 0;
    for (const e of plays) {
      if (e.outcome === 'post' && e.primaryPlayerId === 'o4') { backs++; if (e.advantage !== 'none') won++; }
      if (e.type === 'post_up' && e.primaryPlayerId === 'o4' && !['pass', 'hold', 'drive', 'screen', 'post'].includes(e.outcome)) { n++; points += e.points ?? 0; }
    }
    return { won: won / backs, points: points / n, n };
  };
  const mismatch = posted(76, 30), even = posted(84, 60);
  report.push(`Posting up a small defender: ground won ${pct(mismatch.won)} of the time and ${mismatch.points.toFixed(2)} points a play, against ${pct(even.won)} and ${even.points.toFixed(2)} on a big one`);
  check('a post-up is worth more against a smaller, weaker defender', mismatch.won > even.won + 0.1 && mismatch.points > even.points, () => ({ mismatch, even }));

  // The same big rolling with shooters around, and without. Their finishing is the same, so only the looks differ.
  const rolling = (shooting: boolean) => {
    const five = build('o', (_, i) => (i === 4 ? { ratings: { interiorScoring: 60, outsideShooting: 10 }, tendencies: { pickAndRollScreenerFreq: 0.5, threePointRate: 0, rimRate: 0.8 } }
      : { ratings: { outsideShooting: i > 0 ? (shooting ? 72 : 12) : 45 }, tendencies: { threePointRate: i > 0 ? (shooting ? 0.7 : 0.05) : 0.4, pickAndRollScreenerFreq: 0.01, pickAndRollBallHandlerFreq: i === 0 ? 0.5 : 0.05, usageRate: i === 0 ? 0.3 : 0.15 } }));
    const shots = attack(five, build('d', () => ({}))).filter((e) => e.playRole === 'roll_man' && e.primaryPlayerId === 'o4' && e.shotZone && e.outcome !== 'foul');
    const close = shots.filter((e) => e.contest === 'heavily_contested' || e.contest === 'contested').length;
    return { n: shots.length, close: close / shots.length, made: shots.filter((e) => e.shotMade).length / shots.length, rim: shots.filter((e) => e.shotZone === 'rim').length / shots.length };
  };
  const spaced = rolling(true), crowded = rolling(false);
  report.push(`A big rolling with three shooters shoots at the rim ${pct(spaced.rim)} of the time and is closely guarded ${pct(spaced.close)}; with three non-shooters ${pct(crowded.rim)} and ${pct(crowded.close)}`);
  check('a roll gets better shots with shooters on the floor', spaced.n > 1000 && spaced.rim > crowded.rim && spaced.close < crowded.close, () => ({ spaced, crowded }));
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

const PARTS = ['games', 'fouls', 'usage', 'defense', 'boards', 'plays'] as const;
type Part = (typeof PARTS)[number];
interface PartResult { checked: [string, number][]; failures: [string, { count: number; first: string }][]; report: string[] }

/** Run every part at once and put the results together, in a fixed order. */
async function main(): Promise<void> {
  const part = PARTS.find((p) => process.argv[2] === `--part=${p}`);
  if (part) {
    await runPart(part);
    const result: PartResult = { checked: [...checked], failures: [...failures], report };
    process.send!(result, () => process.disconnect());
    return;
  }
  const results = await Promise.all(PARTS.map((p) => new Promise<PartResult>((resolve, reject) => {
    const child = fork(fileURLToPath(import.meta.url), [`--part=${p}`], { execArgv: ['--import', 'tsx'] });
    child.on('message', (m) => resolve(m as PartResult));
    child.on('exit', (code) => reject(new Error(`part ${p} ended with code ${code} and no result`)));
  })));
  console.log(`${GAMES} games, plus 10 short-handed and ${FOUL_GAMES} in foul trouble`);
  for (const line of results.flatMap((r) => r.report)) console.log(line);
  console.log('');
  const failed = new Map(results.flatMap((r) => r.failures));
  const counts = new Map<string, number>();
  for (const [rule, n] of results.flatMap((r) => r.checked)) counts.set(rule, (counts.get(rule) ?? 0) + n);
  for (const [rule, n] of counts) {
    const f = failed.get(rule);
    console.log(`${f ? 'FAIL' : '  ok'}  ${rule} (${n})${f ? `: ${f.count} failures, first: ${f.first}` : ''}`);
  }
  console.log(failed.size === 0 ? '\nTOUCH LOOP PASSED' : '\nTOUCH LOOP FAILED');
  process.exitCode = failed.size === 0 ? 0 : 1;
}

async function runPart(part: Part): Promise<void> {
  const dir = path.join(process.cwd(), 'data');
  const teams: Team[] = JSON.parse(await readFile(path.join(dir, 'teams.json'), 'utf-8'));
  const players: Player[] = JSON.parse(await readFile(path.join(dir, 'players.json'), 'utf-8'));
  const teamById = new Map(teams.map((t) => [t.id, t]));
  for (const p of players) nameOf.set(p.id, `${p.firstName} ${p.lastName}`);
  const roster = (id: string) => players.filter((p) => p.teamId === id);
  const home = teams[0], away = teams[1];
  const five = (t: Team) => t.rotation.starters.map((id) => players.find((p) => p.id === id)!);
  const offense = five(home), defense = five(away);
  if (part === 'usage') return checkUsage(home, away, offense, defense);
  if (part === 'defense' || part === 'boards' || part === 'plays') {
    for (const t of [home, away]) rosters.set(t.id, roster(t.id));
    return checkMechanics(home, away, offense, part);
  }

  const teamOf = new Map(players.map((p) => [p.id, p.teamId as string]));
  const liveBall = new LiveBallChecks(check, teamOf, new Map(players.map((p) => [p.id, p.position])));
  if (part === 'fouls') {
    // Sixth fouls with a live rebound are rare, so play games that are full of them.
    for (const { play, where } of foulTroubleGames(home, away, (t) => roster(t.id), FOUL_GAMES)) {
      const { decisions, whistles, selections, observer } = watch(() => undefined);
      liveBall.addGame({ events: play(observer), decisions, whistles, selections, where });
    }
    const { liveSixthFouls } = liveBall;
    report.push(`Games in foul trouble had ${liveSixthFouls} sixth fouls with a live rebound`);
    check('sixth fouls with a live rebound were seen', liveSixthFouls >= MIN_LIVE_SIXTH_FOULS, () => liveSixthFouls);
    return;
  }
  const rng = new SeededRNG(4303);
  const games = generateSchedule(teams, rng).slice(0, GAMES).map((g) => ({
    home: teamById.get(g.homeTeamId)!, away: teamById.get(g.awayTeamId)!, seed: rng.nextInt(1, 2_000_000_000), id: g.id,
  }));

  let capped = 0;
  games.forEach((g, n) => {
    const play = (diag?: GameDiagObserver) => simulateGame(
      g.home, g.away, roster(g.home.id), roster(g.away.id), g.id, 'touch', 'touch', g.seed, new Map(), diag);
    const { decisions, whistles, selections, observer } = watch(() => capped++);
    const events = countingRolls(() => play(observer).playByPlay);
    checkClock(events, g.id);
    liveBall.addGame({ events, decisions, whistles, selections, where: g.id });
    checkDefense(events, decisions, whistles, g.home.rotation.starters.concat(g.away.rotation.starters as string[]) as string[], g.id);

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
  // guard only when every bigger player already has a center on them, and a big
  // does only when every bigger player already has a big.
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
      const onBig = (p: Player) => isBig(defenders.find((d) => d.id === pairs.get(p.id))!);
      check('bigs stay off guards', !attackers.some((p) => isGuard(p) && onBig(p))
        || attackers.every((p) => isGuard(p) || onBig(p)), () => ({ seed, shift }));
      check('the trade keeps one defender each', new Set(pairs.values()).size === 5, () => ({ seed, shift }));
    }
  }

  // Short-handed games finish: five-man rosters that lose players for good.
  for (let seed = 1; seed <= 10; seed++) {
    const exits = new Map([[offense[0].id, 300], [offense[1].id, 900], [defense[2].id, 600]]);
    const { decisions, whistles, selections, observer } = watch(() => capped++);
    const sim = countingRolls(() => simulateGame(home, away, offense, defense, 'short', 'touch', 'touch', seed, exits, observer));
    checkClock(sim.playByPlay, `short-handed ${seed}`);
    checkDefense(sim.playByPlay, decisions, whistles, [], `short-handed ${seed}`);
    liveBall.addGame({ events: sim.playByPlay, decisions, whistles, selections, where: `short-handed ${seed}` }, false);
    check('short-handed games finish', sim.playByPlay[sim.playByPlay.length - 1].quarter >= 4 && sim.result.homeScore !== sim.result.awayScore, () => seed);
  }
  check('the decision cap is never reached', capped === 0, () => capped);

  // Openness: odds that are odds, at the edges of every input.
  const extremes = [-2, -1, 0, 1, 2];
  for (const offDribble of [true, false]) for (const advantage of ['none', 'half', 'beaten'] as const) for (const contester of ['own', 'helper', 'doubled'] as const) {
    for (const shotClock of [0, 0.1, 3.9, 4, 6.9, 7, 24]) for (const skill of extremes) for (const pressureBonus of [-0.2, 0, 0.2]) for (const spacingFactor of [0, 1, 3]) {
      const odds = contestOdds({ offDribble, advantage, contester, shotClock, skill, pressureBonus, spacingFactor });
      check('openness odds are never negative and sum to one', [odds.two, odds.three].every((o) => o.length === 4
        && o.every((x) => x >= 0) && Math.abs(o.reduce((a, b) => a + b, 0) - 1) < 1e-9), () => ({ offDribble, advantage, contester, shotClock, skill, odds }));
    }
  }

  // Over every game above.
  check('switches happen', switches > 100, () => switches);
  for (const worth of [2, 3] as const) {
    const f = fouls[worth];
    check('a shooting foul is likelier on a miss than on a make', f.onMissed / f.missed > f.onMade / f.made, () => f);
  }
  const { open, other } = openness;
  check('a pass to the player help left open finds a better shot', open.beaten === open.n && other.beaten < other.n
    && open.wide / open.n > other.wide / other.n, () => openness);
  const penalty = [...slots.values()].reduce((a, b) => a + b, 0);
  const topSlot = Math.max(...[...slots].filter(([slot]) => slot >= 0).map(([, n]) => n)) / penalty;
  check('penalty free throws are spread over the lineup', topSlot < MAX_SLOT_SHARE, () => [...slots]);
  report.push(`Threes straight off a pass out of help were open ${pct(open.wide / open.n)} of the time for the player left open, ${pct(other.wide / other.n)} for others`);
  report.push(`The lineup slot with the most penalty free throws took ${pct(topSlot)} of them`);
  check('men are traded getting back', scrambles > 100, () => scrambles);
  check('screens are switched', screenSwitches > 500, () => screenSwitches);
  check('illegal screens are called', illegalScreens > 50, () => illegalScreens);
  check('decisions on a break were counted', breakDecisions > 1000, () => breakDecisions);
  liveBall.finish(report);
}

/** One ball: the same player shoots more beside low-usage teammates. */
function checkUsage(home: Team, away: Team, offense: Player[], defense: Player[]): void {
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

  report.push(`Shots per game for one player: ${besideLow.toFixed(1)} beside low-usage teammates, ${besideHigh.toFixed(1)} beside high-usage ones`);
}

main().catch((e) => { console.error(e); process.exit(1); });
