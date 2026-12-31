/**
 * Counts touches from the event stream, for scripts/measure-touch-baseline.ts.
 * Definitions follow docs/TOUCH_TARGETS.md.
 *
 * A half-court possession did not begin as a break and makes at least one
 * decision after the ball crosses half court. Touches, passes and shots are
 * counted on breaks too; the possession shapes and drives are half court only,
 * because the reference leaves breaks out of both.
 */
import type { GameDiagObserver } from '../src/engine';
import { POINTS_BY_ZONE } from '../src/engine/constants';
import type { ContestLevel, PlayByPlayEvent } from '../src/models/game';
import { beganAsBreak, isStep } from './play-tally';

type Decision = Parameters<NonNullable<GameDiagObserver['onDecision']>>[0];

const SHOTS = ['made_shot', 'and_one', 'missed_shot'];
const isFga = (e: PlayByPlayEvent) => SHOTS.includes(e.outcome);
/** How a pass thrown before half court is told. */
const FROM_BACKCOURT = / (throws ahead|hands it off) to /;
const isShot = (e: PlayByPlayEvent) => e.shotZone !== undefined; // includes a fouled miss
/** A shot from outside 10 feet, as far as the engine can tell. */
const isJumper = (e: PlayByPlayEvent) => isFga(e)
  && (POINTS_BY_ZONE[e.shotZone!] === 3 || e.shotZone === 'long_midrange' || e.shotStyle === 'jumper');

const bucketOf = (value: number, edges: [string, number][]) => edges.find(([, top]) => value < top)![0];
const TOUCH_TIMES: [string, number][] = [['<2s', 2], ['2-6s', 6], ['6+s', Infinity]];
const DRIBBLES: [string, number][] = [['0', 1], ['1', 2], ['2', 3], ['3-6', 7], ['7+', Infinity]];
const CLOCKS: [string, number][] = [['4-0', 4], ['7-4', 7], ['15-7', 15], ['18-15', 18], ['22-18', 22], ['24-22', Infinity]];
export const CONTINUE_BUCKETS: [string, number][] = [['0-2', 2], ['2-4', 4], ['4-7', 7], ['7-10', 10], ['10-14', 14], ['14-18', 18], ['18-22', 22], ['22-24', Infinity]];
export const MAX_TOUCH = 6;
export const MAX_PASSES = 7;

/** The engine's contest levels as NBA distance bands. Fixed before S4.4's tuning (constants.ts, TOUCH_OPEN_CUTS). */
export const BAND_OF: Record<ContestLevel, string> = {
  open: '6+ft', lightly_contested: '4-6ft', contested: '2-4ft', heavily_contested: '0-2ft',
};

/** Measures the engine can count. The rest have no counterpart in the event stream, such as passes in the backcourt. */
export const EMITTED = new RegExp([
  '^volume\\.(frontCourtTouches|paintTouches|postTouches|catchShootFga|pullUpFga|potentialAst|secondaryAst|drives|driveFga|drivePasses|driveTov|driveFouls)$', '^drive\\.',
  '^(share|efg)\\.(shotClock|touchTime|dribbles|defenderDistance|cross)\\.', '^open\\.', '^clock\\.late$', '^defense\\.(foul|tov|blkThree)', '^foulRate\\.',
  '^(top|pos|team|usage|steals)\\.', '^andOneRate$', '^(rebound|after)\\.', '^play\\.', '^postTouch\\.', '^screen\\.', '^offFoul\\.',
].join('|'));

export class TouchTally {
  readonly counts: Record<string, number> = {};
  readonly passesPerPossession = new Map<number, number>();
  readonly touchEnds = new Map<number, Map<string, number>>();
  readonly touchSeconds = new Map<number, { n: number; total: number }>();
  readonly beliefs = new Map<string, { n: number; assumed: number; scored: number }>();
  private decisions: Decision[] = [];

  readonly observer: GameDiagObserver = {
    onDecision: (d) => this.decisions.push(d),
    onDecisionCap: () => this.add('decisionCap'),
  };

  private add(key: string, by = 1): void {
    this.counts[key] = (this.counts[key] ?? 0) + by;
  }

  get(key: string): number {
    return this.counts[key] ?? 0;
  }

  addGame(events: PlayByPlayEvent[]): void {
    this.add('teamGames', 2);
    const byNumber = new Map<number, PlayByPlayEvent[]>();
    for (const e of events) {
      const group = byNumber.get(e.possessionNumber);
      if (group) group.push(e);
      else byNumber.set(e.possessionNumber, [e]);
    }
    const breaks = new Set<number>(); // possessions that began as one
    for (const [n, possession] of byNumber) {
      if (beganAsBreak(possession)) breaks.add(n);
      this.addPossession(possession, breaks.has(n));
    }
    for (const e of events) {
      // The clock shares cover every shot; with the shot clock off there is none to read.
      if (isFga(e) && e.shotClock < e.gameClock) this.addShot(`shotClock.${bucketOf(e.shotClock, CLOCKS)}`, e);
      this.addDefense(e, breaks.has(e.possessionNumber) ? 'transition' : 'half');
    }

    // What the handler believed, beside what the possession scored after that.
    const scored = new Map([...byNumber].map(([n, group]) => [n, group.reduce((s, e) => s + (e.points ?? 0), 0)]));
    for (const d of this.decisions) {
      if (d.action === 'shoot' || breaks.has(d.possessionNumber)) continue;
      const key = bucketOf(d.shotClock, CONTINUE_BUCKETS);
      const b = this.beliefs.get(key) ?? { n: 0, assumed: 0, scored: 0 };
      b.n++;
      b.assumed += d.continueValue;
      b.scored += scored.get(d.possessionNumber)!;
      this.beliefs.set(key, b);
    }
    this.decisions = [];
  }

  private addShot(key: string, e: PlayByPlayEvent): void {
    this.add(`${key}.fga`);
    if (!e.shotMade) return;
    this.add(`${key}.fgm`);
    if (POINTS_BY_ZONE[e.shotZone!] === 3) this.add(`${key}.fg3m`);
  }

  /** Fouls, turnovers, steals, blocks and openness, for the whole game and split by how the possession began. */
  private addDefense(e: PlayByPlayEvent, where: 'half' | 'transition'): void {
    const both = (key: string, by = 1) => {
      this.add(key, by);
      this.add(`${where}.${key}`, by);
    };
    if (e.shotZone) {
      const worth = POINTS_BY_ZONE[e.shotZone];
      if (e.shotMade) both(`made${worth}`);
      else if (e.outcome === 'missed_shot' && !e.blockPlayerId) both(`openMiss${worth}`);
      if (e.outcome === 'and_one') {
        both('foulMade');
        both(`andOne${worth}`);
      } else if (e.outcome === 'foul') both(worth === 3 ? 'foulMissedThree' : 'foulMissedTwo');
      if (e.foulPlayerId) both('fta.shot', e.freeThrowsAttempted);
      if (e.blockPlayerId) {
        both('block');
        both(worth === 3 ? 'blkThree' : `block.${e.shotZone}`);
        if (e.helpPlayerId === e.blockPlayerId) this.add('block.byHelper');
      }
      if (e.contest && isFga(e)) {
        this.addShot(`defenderDistance.${BAND_OF[e.contest]}`, e);
        this.addShot(`cross.${BAND_OF[e.contest]}.${bucketOf(e.dribbles!, DRIBBLES)}`, e);
        both(`${worth === 3 ? 'threes' : 'twos'}.${BAND_OF[e.contest]}`);
      }
    } else if (e.outcome === 'foul') {
      if (e.description.startsWith('Intentional')) {
        both('foulIntentional');
        both('fta.intentional', e.freeThrowsAttempted);
      } else {
        both('foulNonShooting');
        if (e.looseBall) both('foulLooseBall');
        if (e.freeThrowsAttempted) {
          both('foulPenalty');
          both('fta.penalty', e.freeThrowsAttempted);
        }
      }
    }
    if (e.outcome === 'turnover') {
      both('turnover');
      if (e.foulPlayerId) both('foulOffensive');
      if (e.foulPlayerId) both(e.offBall ? 'foulOffensiveOther' : 'foulCharge');
      const kind = { bad_pass: 'tovBadPassOut', out_of_bounds: 'tovBallOut', travel: 'tovTravel', shot_clock_violation: 'tovShotClock' } as Record<string, string>;
      if (kind[e.turnoverType!]) both(kind[e.turnoverType!]);
      if (e.stealCause) both(`steal.${e.stealCause}`);
    }
    if (e.outcome === 'drive' && e.ballLocation === 'paint') {
      this.add(`won.${e.advantage}`);
      if (e.helpPlayerId) this.add(`helped.${e.advantage}`);
    }
  }

  /** Seconds from crossing half court to the first shot, turnover or whistle. */
  private addWindow(events: PlayByPlayEvent[]): void {
    const [first] = events;
    if (first.outcome !== 'hold' || first.ballLocation !== 'backcourt') return;
    const last = events.find((e) => !isStep(e))!;
    this.add('windows');
    this.add('windowSeconds', first.gameClock - last.gameClock);
    this.add('crossingClock', first.shotClock);
  }

  private addPossession(events: PlayByPlayEvent[], isBreak: boolean): void {
    this.add('possessions');
    if (isBreak) this.add('transition');
    else if (!events.some((e) => e.ballLocation !== undefined && e.ballLocation !== 'backcourt')) {
      this.add(events.some((e) => e.outcome === 'foul') ? 'upFrontFoul' : 'neverCrossed');
      return;
    } else {
      this.add('halfCourt');
      this.add('halfCourtPoints', events.reduce((s, e) => s + (e.points ?? 0), 0));
    }
    /** What the reference counts outside breaks only. */
    const half = (key: string, by = 1) => { if (!isBreak) this.add(key, by); };
    const frontCourtTouch = () => { this.add('frontCourtTouches'); half('halfCourtTouches'); };

    let touch = 0;        // number of the touch in progress
    let open = false;
    let rebounded = false;
    let passesBeforeRebound = 0;
    let bringUp = 0;      // seconds of the touch spent before crossing
    let drove = false;    // the last action got the ball into the paint off the dribble
    let caught: PlayByPlayEvent | undefined; // the pass this touch began with
    let before: PlayByPlayEvent | undefined; // the pass before that one

    if (!isBreak) this.addWindow(events);
    for (const e of events) {
      if (e.ballLocation === undefined) { // an up-front foul: the next touch is a restart
        open = false;
        caught = before = undefined;
        drove = false;
        continue;
      }
      if (!open) {
        open = true;
        touch++;
        bringUp = 0;
        if (e.ballLocation === 'backcourt') bringUp = e.secondsHeld ?? 0;
        // A pass is written where it was caught, so its words say where it came from.
        else if (!FROM_BACKCOURT.test(e.description)) frontCourtTouch(); // it began in the front court
      }
      if (e.outcome === 'hold' || e.outcome === 'screen' || e.outcome === 'post') {
        drove = false;
        continue;
      }
      if (e.outcome === 'drive') {
        drove = e.ballLocation === 'paint';
        if (drove) half('drives');
        else half('stoppedDrives');
        continue;
      }

      // Anything else ends the touch.
      const ending = e.outcome === 'pass' ? 'pass' : isShot(e) ? 'shot' : e.outcome === 'turnover' ? 'turnover' : 'none';
      const slot = Math.min(touch, MAX_TOUCH);
      if (!isBreak) {
        const ends = this.touchEnds.get(slot) ?? new Map<string, number>();
        ends.set(ending, (ends.get(ending) ?? 0) + 1);
        this.touchEnds.set(slot, ends);
      }
      if (!isBreak && e.secondsHeld !== undefined) {
        const t = this.touchSeconds.get(slot) ?? { n: 0, total: 0 };
        t.n++;
        t.total += e.secondsHeld - bringUp;
        this.touchSeconds.set(slot, t);
      }
      if (e.duringDrive) half('drives');
      if (e.duringDrive || (drove && e.outcome === 'turnover')) half('driveTov');
      if (drove && isFga(e)) half('driveFga');
      if (drove && e.outcome === 'pass') half('drivePasses');
      if (drove && e.foulPlayerId) half('driveFouls');
      if (e.outcome === 'turnover' && !isBreak) {
        this.add(e.turnoverType === 'shot_clock_violation' ? 'lost.violation'
          : e.duringDrive ? 'lost.drive' : e.stealCause === 'bad_pass' || e.turnoverType === 'bad_pass' ? 'lost.pass' : 'lost.hold');
      }

      if (isFga(e)) {
        this.addShot(`touchTime.${bucketOf(e.secondsHeld!, TOUCH_TIMES)}`, e);
        this.addShot(`dribbles.${bucketOf(e.dribbles!, DRIBBLES)}`, e);
        if (isJumper(e) && e.dribbles === 0 && e.secondsHeld! <= 2) this.add('catchShootFga');
        if (isJumper(e) && e.dribbles! > 0) this.add('pullUpFga');
        if (caught && e.dribbles! <= 1) this.add('potentialAst');
        if (e.assistPlayerId && before && caught!.secondsHeld! <= 1 && caught!.dribbles === 0) this.add('secondaryAst');
      }

      if (e.outcome === 'pass') {
        half('halfCourtPasses');
        if (!rebounded) passesBeforeRebound++;
        before = caught;
        caught = e;
        touch++;
        bringUp = 0;
        if (e.ballLocation !== 'backcourt') frontCourtTouch();
      } else {
        open = false;
        caught = before = undefined;
        if (e.reboundType === 'offensive') rebounded = true;
      }
      drove = false;
    }
    if (isBreak) return;
    const slot = Math.min(passesBeforeRebound, MAX_PASSES);
    this.passesPerPossession.set(slot, (this.passesPerPossession.get(slot) ?? 0) + 1);
    this.add('passesBeforeRebound', passesBeforeRebound);
  }
}
