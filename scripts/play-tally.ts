/**
 * Counts rebounds, second chances, free throws, breaks and plays from the event
 * stream, for scripts/measure-touch-baseline.ts. Definitions follow
 * docs/TOUCH_TARGETS.md, and the counts use the same keys as the derivation, so
 * the same formulas read both.
 *
 * A possession began as a break when its first event is labelled transition: a
 * step, or the event that ended it before there was one. A play ends at a shot, a turnover or a trip to the
 * line, so an offensive rebound starts a new one.
 */
import type { PlayByPlayEvent, PlayType } from '../src/models/game';
import { missKind } from '../src/engine/rebound';
import type { MissKind as ReferenceKind } from './derive-touch-targets';

export const isStep = (e: PlayByPlayEvent) => e.outcome === 'pass' || e.outcome === 'hold' || e.outcome === 'drive';
/** A shot, a shooting foul, a turnover or penalty free throws. Other fouls leave the ball with the offense. */
export const endsPlay = (e: PlayByPlayEvent) => e.shotZone !== undefined || e.outcome === 'turnover'
  || (e.outcome === 'foul' && e.freeThrowsAttempted !== undefined);
export function beganAsBreak(possession: readonly PlayByPlayEvent[]): boolean {
  return possession[0].type === 'transition';
}
/** The league times plays in whole seconds until the last minute. */
const shown = (clock: number) => (clock > 60 ? Math.ceil(clock) : clock);
const REFERENCE_KIND: Record<string, ReferenceKind> = { rim: 'short', short: 'paint', long: 'longTwo', three: 'three', blocked: 'blocked' };

export class PlayTally {
  readonly counts: Record<string, number> = {};
  readonly plays = new Map<PlayType | 'misc', { n: number; points: number; lost: number }>();

  private add(key: string, by = 1): void {
    this.counts[key] = (this.counts[key] ?? 0) + by;
  }

  get(key: string): number {
    return this.counts[key] ?? 0;
  }

  addGame(events: readonly PlayByPlayEvent[], positionOf: (id: string) => string): void {
    this.add('games');
    let won: { from: 'oreb' | 'dreb' | 'steal'; teamId: string; playerId: string; quarter: number; clock: number } | undefined;
    const possessions = new Map<number, PlayByPlayEvent[]>();
    for (const e of events) {
      const group = possessions.get(e.possessionNumber);
      if (group) group.push(e);
      else possessions.set(e.possessionNumber, [e]);

      if (e.shotMade !== undefined) {
        if (won && won.teamId === e.possessionTeamId && won.quarter === e.quarter) this.addShotAfter(won, e);
        won = undefined;
      }
      if (e.outcome === 'turnover') {
        won = e.stealPlayerId ? { from: 'steal', teamId: '', playerId: e.stealPlayerId, quarter: e.quarter, clock: shown(e.gameClock) } : undefined;
      } else if (e.reboundType) {
        won = this.addRebound(e, positionOf);
      }
      if (e.looseBall) {
        // Told on the same possession when the defense did it, and as the first event of the next when the offense did.
        this.add('looseBall');
        this.add(e.stepNumber > 1 ? 'looseFoul.def' : 'looseFoul.off');
      }
      if (e.looseBall && e.freeThrowsAttempted) this.add('looseBallPenalty');
      if (e.freeThrowsAttempted && e.freeThrowsMade! < e.freeThrowsAttempted) this.add('trips.missedAny');
      // The next team's possession starts with the thief or the rebounder.
      if (won && won.teamId === '') won.teamId = this.opponent(events, e.possessionTeamId);
    }
    for (const possession of possessions.values()) this.addPossession(possession);
  }

  private opponent(events: readonly PlayByPlayEvent[], teamId: string): string {
    return events.find((e) => e.possessionTeamId !== teamId)?.possessionTeamId ?? '';
  }

  private addRebound(e: PlayByPlayEvent, positionOf: (id: string) => string) {
    const side = e.reboundType === 'offensive' ? 'off' : 'def';
    const isTeam = e.reboundPlayerId === undefined;
    if (isTeam && e.gameClock <= 0.5) return undefined;
    const kind = e.outcome === 'missed_shot' ? REFERENCE_KIND[missKind(e.shotZone!, e.blockPlayerId !== undefined)] : 'ft';
    this.add(`reb.${kind}.${side}`);
    if (isTeam) {
      if (kind !== 'ft') this.add(`teamReb.${side}`);
      return undefined;
    }
    if (kind !== 'ft') this.add(`reb.${kind}.${side}.${positionOf(e.reboundPlayerId!)}`);
    if (side === 'off' && kind === 'ft') return undefined;
    return {
      from: side === 'off' ? 'oreb' as const : 'dreb' as const, teamId: side === 'off' ? e.possessionTeamId : '',
      playerId: e.reboundPlayerId!, quarter: e.quarter, clock: shown(e.gameClock),
    };
  }

  private addShotAfter(won: { from: string; playerId: string; clock: number }, e: PlayByPlayEvent): void {
    const seconds = won.clock - shown(e.gameClock);
    for (const [from, within] of [['oreb', 3], ['steal', 4], ['steal', 7], ['dreb', 4], ['dreb', 7]] as const) {
      if (won.from !== from || seconds > within) continue;
      const key = `after.${from}.${within}`;
      this.add(key);
      if (e.shotMade) this.add(`${key}.made`);
      if (e.shotZone!.endsWith('three')) this.add(`${key}.threes`);
      if (e.primaryPlayerId !== won.playerId) continue;
      this.add(`${key}.own`);
      if (e.shotMade) this.add(`${key}.ownMade`);
    }
  }

  private addPossession(events: readonly PlayByPlayEvent[]): void {
    const began = beganAsBreak(events);
    const where = began ? 'break' : 'half';
    this.add(`${where}.possessions`);
    this.add(`${where}.points`, events.reduce((s, e) => s + (e.points ?? 0), 0));
    if (began) {
      const last = events.find((e) => !isStep(e))!;
      if (events[0].stepNumber === 1 && last.type === 'transition' && !last.miscPlay) this.add('break.finished');
    }
    for (const e of events) {
      if (e.outcome === 'pass') this.add(`${where}.passes`);
      if (!endsPlay(e)) continue;
      const label = e.miscPlay ? 'misc' : e.type;
      const play = this.plays.get(label) ?? { n: 0, points: 0, lost: 0 };
      play.n++;
      play.points += e.points ?? 0;
      if (e.outcome === 'turnover') play.lost++;
      this.plays.set(label, play);
      if (label === 'transition') {
        if (e.shotZone?.endsWith('three')) this.add('break.threes');
        if (e.shotZone === 'rim') this.add('break.rim');
        if (e.shotMade !== undefined) this.add('break.fga');
      }
    }
  }

  /** Plays with a type, as the Synergy shares count them: no miscellaneous plays and no putbacks. */
  get typedPlays(): number {
    return [...this.plays].reduce((s, [label, p]) => s + (label === 'misc' || label === 'putback' ? 0 : p.n), 0);
  }
}
