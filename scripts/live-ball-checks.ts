/**
 * Rebounds, second chances, live free throws and fast breaks (S4.5a), for
 * scripts/test-touch-loop.ts. Everything here is worked out again from the event
 * stream and from what each decision saw, never read from the engine's own state.
 */
import { GameDiagObserver, simulateGame } from '../src/engine';
import { ASSIST_WINDOW_SECONDS, MAX_FOULS, TOUCH_BREAK_SECONDS } from '../src/engine/constants';
import { MissKind, Boards, USUAL_SPOTS, resolveRebound, winsItInside } from '../src/engine/rebound';
import { SeededRNG } from '../src/lib/rng';
import { PlayByPlayEvent } from '../src/models/game';
import { Player } from '../src/models/player';
import { DefensiveSystem, Team } from '../src/models/team';
import { PlayTally, beganAsBreak, endsPlay, isStep } from './play-tally';

type Check = (rule: string, ok: boolean, detail: () => unknown) => void;
type Decision = Parameters<NonNullable<GameDiagObserver['onDecision']>>[0];
type Selection = Parameters<NonNullable<GameDiagObserver['onInitialSelection']>>[0];

const SPOT_UP = 2; // seconds from the catch, fixed in the S4.5a prompt
const MIN_TRIPS = 200; // two-shot trips with one make, before their even split says anything

/** What one game showed. `at` is the number of events written before the call. */
export interface Watched {
  events: PlayByPlayEvent[];
  decisions: Decision[];
  /** Dead balls at which players could change. */
  whistles: ReadonlySet<number>;
  selections: { at: number; info: Selection }[];
  where: string;
}

/** Events that carry a player's last foul. */
export function sixthFouls(events: readonly PlayByPlayEvent[]): Set<number> {
  const fouls = new Map<string, number>();
  const at = new Set<number>();
  events.forEach((e, i) => {
    if (!e.foulPlayerId) return;
    fouls.set(e.foulPlayerId, (fouls.get(e.foulPlayerId) ?? 0) + 1);
    if (fouls.get(e.foulPlayerId) === MAX_FOULS) at.add(i);
  });
  return at;
}

/** Totals over every game checked, for the rules that need a sample. */
export class LiveBallChecks {
  readonly tally = new PlayTally();
  private oneOfTwo = { trips: 0, rebounds: 0 };
  private seen = { sixth: 0, sixthLive: 0, looseByOffense: 0, looseByDefense: 0, looseLine: 0, breakAssists: 0, flowed: 0, putbacks: 0, trades: 0, insideAssists: 0 };
  private readonly labels = new Map<string, number>();

  constructor(
    private readonly check: Check,
    private readonly teamOf: ReadonlyMap<string, string>,
    private readonly positionOf: ReadonlyMap<string, string>,
  ) {}

  /** Sixth fouls that sent someone to the line, missed, and left the ball live. */
  get liveSixthFouls(): number {
    return this.seen.sixthLive;
  }

  /** `deep` is false for short-handed games, where nobody may be left to come on for a sixth foul. */
  addGame(game: Watched, deep = true): void {
    this.tally.addGame(game.events, (id) => this.positionOf.get(id)!);
    this.checkRebounds(game);
    this.checkLooseBalls(game);
    if (deep) this.checkSixthFouls(game);
    this.checkBreaks(game);
    this.checkLabels(game);
  }

  /** The ten who could have been out there for this event: everyone a decision saw between the same two whistles. */
  private floor({ decisions, whistles, events }: Watched): (index: number) => Set<string> | undefined {
    const stretch: number[] = [];
    let n = 0;
    for (let i = 0; i <= events.length; i++) stretch.push(whistles.has(i) ? ++n : n);
    const tens = new Map<number, Set<string>>();
    for (const d of decisions) {
      const ten = tens.get(stretch[d.eventIndex]) ?? new Set<string>();
      for (const [p, g] of d.guarding) ten.add(p).add(g);
      tens.set(stretch[d.eventIndex], ten);
    }
    return (index) => tens.get(stretch[index]);
  }

  private checkRebounds(game: Watched): void {
    const { check, teamOf } = this;
    const { events, decisions, where } = game;
    const floor = this.floor(game);
    const sixth = sixthFouls(events);
    const decided = new Map(decisions.map((d) => [d.eventIndex, d]));
    events.forEach((e, i) => {
      const next = events[i + 1] as PlayByPlayEvent | undefined;
      const at = () => ({ where, e, next });
      if (e.reboundPlayerId) {
        const d = decided.get(i);
        // A shot's own decision names all ten, unless a side is short.
        if (e.outcome === 'missed_shot') {
          check('a rebound goes to a player on the floor', [...d!.guarding].flat().includes(e.reboundPlayerId) || d!.guarding.size < 5 || new Set(d!.guarding.values()).size < 5, at);
        } else {
          const ten = floor(i);
          // Whoever came on for a sixth foul may not have been seen yet.
          const justOn = sixth.has(i) && e.reboundPlayerId !== e.foulPlayerId && teamOf.get(e.reboundPlayerId) === teamOf.get(e.foulPlayerId!);
          if (ten) check('a free-throw rebound goes to a player on the floor', ten.has(e.reboundPlayerId) || ten.size < 10 || justOn, at);
        }
        if (next && next.quarter === e.quarter) {
          check('the team that gets the ball is the rebounder\'s', next.possessionTeamId === teamOf.get(e.reboundPlayerId), at);
        }
      }
      if (e.freeThrowsAttempted === 2 && e.freeThrowsMade === 1 && e.gameClock > 0) {
        this.oneOfTwo.trips++;
        if (e.reboundType) this.oneOfTwo.rebounds++;
      }
      if (e.freeThrowsAttempted && e.gameClock > 0) {
        if (e.freeThrowsMade === 0) check('a missed last free throw is rebounded', e.reboundType !== undefined, at);
        if (e.freeThrowsMade === e.freeThrowsAttempted) check('a made last free throw is not', e.reboundType === undefined, at);
      } else if (e.outcome !== 'missed_shot') {
        check('no other event has a rebound', e.reboundType === undefined, at);
      }
    });
  }

  private checkLooseBalls(game: Watched): void {
    const { check, teamOf } = this;
    const { events, decisions, whistles, where } = game;
    const floor = this.floor(game);
    const sixth = sixthFouls(events);
    const decided = new Map(decisions.map((d) => [d.eventIndex, d]));
    events.forEach((e, i) => {
      if (!e.looseBall) return;
      const miss = events[i - 1];
      const at = () => ({ where, miss, e });
      const decision = decided.get(i - 1);
      const ten = decision ? [...new Set([...decision.guarding].flat())] : [...floor(i - 1) ?? []];
      if (ten.length === 10 && !sixth.has(i - 1)) check('a loose-ball fouler and the player fouled were on the floor', ten.includes(e.foulPlayerId!) && ten.includes(e.primaryPlayerId), at);
      check('a loose-ball foul is on the side that lost the rebound', teamOf.get(e.primaryPlayerId) === e.possessionTeamId
        && teamOf.get(e.foulPlayerId!) !== e.possessionTeamId && (e.possessionTeamId === miss.possessionTeamId) === (miss.reboundType === 'offensive'), at);
      check('nobody is substituted between the miss and the foul', !whistles.has(i) && (whistles.has(i + 1) || e.reboundType !== undefined), at);
      if (miss.reboundType === 'offensive') this.seen.looseByDefense++; else this.seen.looseByOffense++;
      if (e.freeThrowsAttempted) this.seen.looseLine++;
    });
  }

  private checkSixthFouls({ events, where }: Watched): void {
    const { check } = this;
    const sixth = sixthFouls(events);
    const out = new Map<string, number>(); // player to the event of their sixth foul
    events.forEach((e, i) => {
      const named = [e.primaryPlayerId, e.secondaryPlayerId, e.receiverPlayerId, e.assistPlayerId, e.reboundPlayerId, e.foulPlayerId,
        e.stealPlayerId, e.blockPlayerId, e.helpPlayerId, e.openPlayerId];
      for (const [id, from] of out) check('a player who has fouled out is never seen again', !named.includes(id), () => ({ where, id, sixth: events[from], e }));
      if (!sixth.has(i)) return;
      out.set(e.foulPlayerId!, i);
      this.seen.sixth++;
      if (e.freeThrowsAttempted && e.reboundType) {
        this.seen.sixthLive++;
        check('a sixth foul does not leave the fouler in for the rebound', e.reboundPlayerId !== e.foulPlayerId, () => ({ where, e }));
      }
    });
  }

  private checkBreaks({ events, selections, decisions, where }: Watched): void {
    const { check } = this;
    const perPossession = new Map<number, number>();
    for (const { at, info } of selections) {
      const next = events[at];
      const live = info.previousPossessionWasTurnover || info.previousPossessionWasLongRebound || info.previousPossessionWasFreeThrowRebound;
      const starts = at === 0 || events[at - 1].possessionNumber !== next.possessionNumber;
      check('only the start of a possession can roll for a break', starts || (!live && !info.isTransitionOpportunity), () => ({ where, before: events[at - 1], next, info }));
      if (live) perPossession.set(next.possessionNumber, (perPossession.get(next.possessionNumber) ?? 0) + 1);
      if (starts) check('a break is what the roll said', info.isTransitionOpportunity === (next.type === 'transition'), () => ({ where, next, info }));
    }
    for (const [n, rolls] of perPossession) check('a possession rolls once at most', rolls === 1, () => ({ where, n, rolls }));

    const first = new Map(decisions.map((d) => [d.eventIndex, d]));
    events.forEach((e, i) => {
      const prev = events[i - 1] as PlayByPlayEvent | undefined;
      const same = prev?.possessionNumber === e.possessionNumber;
      const at = () => ({ where, prev, e });
      if (same && isStep(prev!)) {
        check('the shot clock and the game clock run together, on a break and after it',
          Math.abs((prev!.gameClock - e.gameClock) - (prev!.shotClock - e.shotClock)) < 0.001 || e.shotClock === e.gameClock, at);
      }
      if (e.type !== 'transition' || same) return;
      const winner = prev!.stealPlayerId ?? prev!.reboundPlayerId;
      const starter = first.get(i)?.handlerId ?? e.primaryPlayerId;
      check('a break starts with whoever won the ball', winner !== undefined && starter === winner, at);
      check('a break starts with a full shot clock', Math.abs((prev!.gameClock - e.gameClock) - (24 - e.shotClock)) < 0.001 || e.shotClock === e.gameClock || e.shotClock === 24, at);
    });
    for (const e of events) if (e.description.includes(' trade men getting back. ')) this.seen.trades++;
  }

  /** The label table, applied again from the stream alone. */
  private checkLabels({ events, where }: Watched): void {
    const { check } = this;
    const groups = new Map<number, PlayByPlayEvent[]>();
    for (const e of events) groups.set(e.possessionNumber, [...(groups.get(e.possessionNumber) ?? []), e]);
    let before: PlayByPlayEvent | undefined; // the last event of the possession before
    interface Touch {
      caught: boolean;                     // it began with a pass
      kind?: PlayByPlayEvent['passKind'];  // and what kind
      held: number;                        // seconds held after its last step
      drove?: number;                      // when its last drive began
      inside: boolean;                     // that drive got to the paint and has not been backed out
      screened: boolean;
      posted: boolean;
    }
    const fresh = (e?: PlayByPlayEvent): Touch => ({ caught: e !== undefined, kind: e?.passKind, held: 0, inside: false, screened: false, posted: e?.passKind === 'post' });
    for (const group of groups.values()) {
      let running = beganAsBreak(group);
      let touch = fresh();
      let ballAt = 'backcourt';
      group.forEach((e, i) => {
        const prev = group[i - 1] as PlayByPlayEvent | undefined;
        const at = () => ({ where, prev, e, running, touch });
        // Once its time is up, with the ball past half court, the break is over.
        if (running && prev && isStep(prev) && ballAt !== 'backcourt' && before!.gameClock - prev.gameClock >= TOUCH_BREAK_SECONDS - 1e-9) {
          running = false;
          this.seen.flowed++;
        }
        if (isStep(e)) {
          // One set for a whole call. A whistle or a second chance calls for a new one, never for another break.
          check('step events carry the set', prev && isStep(prev) ? e.type === prev.type : i === 0 || e.type !== 'transition', at);
          if (e.outcome === 'drive') Object.assign(touch, { drove: touch.held, inside: e.ballLocation === 'paint' });
          else touch.inside = false;
          if (e.outcome === 'screen') touch.screened = true;
          if (e.outcome === 'post') touch.posted = true;
          if (e.outcome === 'hold' && e.ballLocation !== 'backcourt') running = false; // stopped to wait for the others
          if (e.outcome === 'pass') {
            touch = fresh(e);
            ballAt = e.ballLocation!;
          } else {
            touch.held = e.secondsHeld!;
            ballAt = e.ballLocation === 'backcourt' ? 'perimeter' : e.ballLocation!;
          }
          return;
        }
        const putback = prev?.reboundType === 'offensive' && prev.reboundPlayerId === e.primaryPlayerId && e.shotZone !== undefined
          && e.ballLocation === 'paint'; // one run down out on the floor is not put back
        const away = e.offBall === true || e.turnoverType === 'shot_clock_violation';
        const during = e.duringDrive === true || / bumping /.test(e.description);
        const posted = touch.posted || / in the post/.test(e.description);
        const started = e.shotZone && !touch.inside ? touch.held : during ? touch.held : touch.drove;
        const tried = touch.drove !== undefined || during || posted || touch.screened || touch.kind === 'handoff';
        let label: string | undefined;
        let misc = false;
        if (e.looseBall || e.description.startsWith('Intentional')) misc = true;
        else if (running) label = 'transition';
        else if (putback) label = 'putback';
        else if (away || (e.outcome === 'turnover' && !tried)) misc = true;
        else if (posted) label = 'post_up';
        else if (touch.screened) label = 'pick_and_roll handler';
        else if (touch.kind === 'roll' || touch.kind === 'pop') label = 'pick_and_roll roll_man';
        else if (touch.kind === 'handoff' || touch.kind === 'off_screen' || touch.kind === 'cut') label = touch.kind;
        else label = touch.caught && started !== undefined && started <= SPOT_UP + 1e-9 ? 'spot_up' : 'isolation';
        if (endsPlay(e)) {
          const given = e.playRole ? `${e.type} ${e.playRole}` : e.type;
          check('plays are labelled by the table', (e.miscPlay === true) === misc && (misc || given === label)
            && (label === 'putback' || e.type !== 'putback'), () => ({ ...at(), expected: misc ? 'misc' : label }));
          this.labels.set(misc ? 'misc' : label!, (this.labels.get(misc ? 'misc' : label!) ?? 0) + 1);
        }
        if (e.type === 'putback') {
          this.seen.putbacks++;
          check('a putback is shot by the rebounder, with no pass between', putback && e.assistPlayerId === undefined && e.ballLocation === 'paint', at);
        }
        if (e.shotMade && prev?.outcome === 'pass' && (e.type === 'transition' || touch.kind)) {
          const quick = prev.gameClock - e.gameClock <= ASSIST_WINDOW_SECONDS + 1e-6;
          check('a pass to a scorer on a break, a roll or a cut is an assist under the usual rule', e.assistPlayerId === (quick ? prev.primaryPlayerId : undefined), at);
          if (quick && e.type === 'transition') this.seen.breakAssists++;
          if (quick && (touch.kind === 'roll' || touch.kind === 'cut')) this.seen.insideAssists++;
        }
        // A whistle or a second chance ends a break. The ball comes back in front court, or behind it after a foul there.
        running = false;
        touch = fresh();
        ballAt = 'perimeter';
      });
      before = group[group.length - 1];
    }
  }

  /** The rules that need every game at once. */
  finish(report: string[]): void {
    const { check, tally, seen } = this;
    const share = (kind: string) => tally.get(`reb.${kind}.off`) / (tally.get(`reb.${kind}.off`) + tally.get(`reb.${kind}.def`));
    const [short, blocked, three] = [share('short'), share('blocked'), share('three')];
    const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
    report.push(`The offense rebounds ${pct(short)} of short misses, ${pct(blocked)} of blocks, ${pct(three)} of threes`);
    check('the offense wins more short misses and blocks than threes', short > three + 0.05 && blocked > three + 0.05, () => ({ short, blocked, three }));
    // Two shots by one player: when one goes in, the miss is as likely to be the first as the second.
    const { trips, rebounds } = this.oneOfTwo;
    report.push(`Two free throws with one make: ${pct(rebounds / trips)} of ${trips} were rebounded, so the last one missed (half expected)`);
    check('half of one-for-two trips are rebounded', trips >= MIN_TRIPS && Math.abs(rebounds / trips - 0.5) < 4 * Math.sqrt(0.25 / trips), () => this.oneOfTwo);
    report.push(`Seen: ${seen.sixth} sixth fouls (${seen.sixthLive} with a live rebound), loose-ball fouls ${seen.looseByDefense} by the defense and ${seen.looseByOffense} by the offense (${seen.looseLine} to the line), `
      + `${seen.putbacks} putbacks, ${seen.trades} trades of men getting back, ${seen.flowed} breaks that ran out of time, ${seen.breakAssists} assists on breaks`);
    check('every label was seen', this.labels.size === 11, () => [...this.labels]);
    const needed = Object.entries(seen).filter(([key]) => key !== 'sixth' && key !== 'sixthLive');
    check('every live-ball rule had something to check', needed.every(([, n]) => n > 0), () => seen);
  }
}

/** What rebounding does in lineups built to show it. */
export function checkReboundMechanics(
  check: Check, report: string[], home: Team, away: Team,
  build: (side: string, changes: (p: Player, i: number) => { ratings?: Partial<Player['ratings']> }) => Player[],
  lineup: (t: Team, ps: Player[], system?: Partial<DefensiveSystem>) => Team, games: number,
): void {
  // Equal players but for one offensive rebounder: the odds, then whole games.
  const [plain, strong] = [45, 75].map((rebounding) => build('o', (_, i) => ({ ratings: i === 3 ? { rebounding } : {} })));
  const defense = build('d', () => ({}));
  const men = new Map(plain.map((p, i) => [p.id, defense[i].id]));
  const chance = (five: Player[], helping: boolean, kind: MissKind) => {
    const boards = new Boards(five, defense, new Map(), men);
    const { offense, defense: other } = boards.weights(kind, helping ? { inside: new Set(['d3']), offTheirMan: new Set(['d3']) } : USUAL_SPOTS);
    return offense[3] / [...offense, ...other].reduce((a, b) => a + b, 0);
  };
  for (const kind of ['rim', 'short', 'long', 'three', 'blocked'] as const) {
    check('a better offensive rebounder is likelier to get it', chance(strong, false, kind) > chance(plain, false, kind) * 1.1, () => ({ kind, plain: chance(plain, false, kind), strong: chance(strong, false, kind) }));
    check('and likelier still when their defender has left to help', chance(strong, true, kind) > chance(strong, false, kind), () => ({ kind, home: chance(strong, false, kind), left: chance(strong, true, kind) }));
  }
  const boards = (five: Player[]) => {
    const seen = { all: 0, left: { misses: 0, won: 0 }, other: { misses: 0, won: 0 } };
    for (let seed = 1; seed <= games; seed++) {
      for (const e of simulateGame(lineup(home, five), lineup(away, defense), five, defense, 'ab', 'ab', 'ab', seed).playByPlay) {
        if (e.outcome !== 'missed_shot' || e.possessionTeamId !== home.id) continue;
        const won = e.reboundPlayerId === 'o3';
        if (won) seen.all++;
        if (!e.openPlayerId || e.primaryPlayerId === 'o3') continue;
        const group = seen[e.openPlayerId === 'o3' ? 'left' : 'other'];
        group.misses++;
        if (won) group.won++;
      }
    }
    return seen;
  };
  const [few, many] = [boards(plain), boards(strong)];
  const rate = (g: { misses: number; won: number }) => g.won / g.misses;
  report.push(`Offensive rebounds per game for one player: ${(few.all / games).toFixed(1)} rated 45, ${(many.all / games).toFixed(1)} rated 75; `
    + `of teammates' misses with help, ${(100 * rate(many.left)).toFixed(1)}% when their own defender left them, ${(100 * rate(many.other)).toFixed(1)}% otherwise`);
  check('a better offensive rebounder gets more in games', many.all > few.all * 1.2, () => ({ few, many }));
  check('and more still when left alone in games', rate(many.left) > rate(many.other) * 1.1, () => many);

  // A shooter runs down a long miss out on the floor, unless the play had taken them inside. A big does not.
  const spacer = { ...plain[1], tendencies: { ...plain[1].tendencies, threePointRate: 0.7 } }, big = { ...plain[4], tendencies: { ...plain[4].tendencies, threePointRate: 0.05 } };
  check('a long rebound is won where the player was', !winsItInside(spacer, 'three', USUAL_SPOTS) && winsItInside(big, 'three', USUAL_SPOTS)
    && winsItInside(spacer, 'three', { inside: new Set([spacer.id]), offTheirMan: new Set() }) && winsItInside(spacer, 'rim', USUAL_SPOTS), () => [spacer.tendencies, big.tendencies]);

  // The odds the handler uses are the odds that decide it.
  for (const kind of ['rim', 'three', 'blocked', 'freeThrow'] as const) {
    const contest = new Boards(strong, defense, new Map(), men);
    const rng = new SeededRNG(77);
    const n = 20000;
    let kept = 0;
    for (let i = 0; i < n; i++) if (resolveRebound(contest, USUAL_SPOTS, kind, rng).type === 'offensive') kept++;
    const expected = contest.offenseShare(kind, USUAL_SPOTS);
    check('second chances are priced with the odds that decide them', Math.abs(kept / n - expected) < 4 * Math.sqrt(expected * (1 - expected) / n), () => ({ kind, kept: kept / n, expected }));
  }
}

/** Reckless defenders and poor free-throw shooters, so that sixth fouls with a live rebound happen often. */
export function foulTroubleGames(home: Team, away: Team, rosterOf: (t: Team) => Player[], games: number): { play: (observer: GameDiagObserver) => PlayByPlayEvent[]; where: string }[] {
  const hack = (t: Team): Team => ({ ...t, defensiveSystem: { ...t.defensiveSystem, intensity: 1 } });
  const wild = (t: Team) => rosterOf(t).map((p) => ({ ...p, ratings: { ...p.ratings, defensiveIQ: 1, freeThrowShooting: 1 } }));
  return Array.from({ length: games }, (_, i) => ({
    where: `foul trouble ${i + 1}`,
    play: (observer) => simulateGame(hack(home), hack(away), wild(home), wild(away), 'fouls', 'touch', 'touch', i + 1, new Map(), observer).playByPlay,
  }));
}
