import { Player } from '@/models/player';
import { ShotZone } from '@/models/game';
import { SeededRNG } from '@/lib/rng';
import { getEffectiveRating } from './fatigue';
import {
  LOOSE_BALL_FOUL_SHARE, POINTS_BY_ZONE, REBOUND_ATHLETICISM, REBOUND_AWAY, REBOUND_BOXED_OUT, REBOUND_DEFENDER_INSIDE,
  REBOUND_HEIGHT, REBOUND_INSIDE_FROM, REBOUND_OFFENSE_EDGE, REBOUND_SKILL, REBOUND_TEAM_SHARE, REBOUND_THREE_RATE_AWAY, TOUCH_MEAN_HEIGHT,
} from './constants';
import { pickByRoll } from './touch/matchups';

/** What kind of miss is in the air. Blocked shots are a kind of their own, wherever they came from. */
export type MissKind = 'rim' | 'short' | 'long' | 'three' | 'blocked' | 'freeThrow';

export function missKind(zone: ShotZone, blocked: boolean): MissKind {
  if (blocked) return 'blocked';
  if (POINTS_BY_ZONE[zone] === 3) return 'three';
  return zone === 'rim' ? 'rim' : zone === 'short_midrange' ? 'short' : 'long';
}

/** Where the play left people when the shot went up. Anyone not named is where they usually play. */
export interface Spots {
  /** In the paint: drove there, caught it there, or came over to help. Either team. */
  inside: ReadonlySet<string>;
  /** Defenders who left their own man to help. Nobody is boxing that man out. */
  offTheirMan: ReadonlySet<string>;
}

export const USUAL_SPOTS: Spots = { inside: new Set(), offTheirMan: new Set() };

export interface ReboundResult {
  /** Null when the ball goes out of bounds or a loose-ball foul is called: a team rebound. */
  rebounder: Player | null;
  type: 'offensive' | 'defensive';
  /** A foul in the scramble. The team rebound goes to the fouled player's side. */
  looseBallFoul?: { fouler: Player; fouled: Player };
}

interface Weights {
  offense: number[];
  defense: number[];
}

/** How near the rim an attacker usually is, 0 to 1. Nobody records it, so it follows from how often they shoot threes. */
const usuallyInside = (p: Player) => Math.max(0, 1 - p.tendencies.threePointRate / REBOUND_THREE_RATE_AWAY);

/**
 * Whether an attacker who wins this miss has it under the basket. Short misses and
 * blocks stay there. A long one may be run down by someone who never was.
 */
export function winsItInside(p: Player, kind: MissKind, spots: Spots): boolean {
  return (kind !== 'three' && kind !== 'long') || spots.inside.has(p.id) || usuallyInside(p) >= REBOUND_INSIDE_FROM;
}

/**
 * The ten players who can win a rebound. Each has one weight, from their own
 * ratings and from where the play left them; one draw over the ten settles both
 * who gets it and which team does. Attackers and defenders are weighed apart,
 * because offensive rebounds depend far more on being good at them.
 */
export class Boards {
  private readonly strengths: Partial<Record<MissKind, Weights>> = {};

  constructor(
    readonly offense: readonly Player[],
    readonly defense: readonly Player[],
    private readonly fatigue: ReadonlyMap<string, number>,
    /** Attacker to defender. Read when asked, so a switch counts. */
    private readonly guarding: ReadonlyMap<string, string>,
  ) {}

  /** The part of each weight that no play changes. */
  private strengthsFor(kind: MissKind): Weights {
    const strength = (side: 'offense' | 'defense') => (p: Player) => {
      const tired = this.fatigue.get(p.id) ?? 0;
      return Math.exp(REBOUND_SKILL[side][kind] * (getEffectiveRating(p.ratings.rebounding, tired) - 40) / 40
        + REBOUND_ATHLETICISM[side] * (getEffectiveRating(p.ratings.athleticism, tired) - 40) / 40
        + REBOUND_HEIGHT * (p.height - TOUCH_MEAN_HEIGHT));
    };
    return this.strengths[kind] ??= { offense: this.offense.map(strength('offense')), defense: this.defense.map(strength('defense')) };
  }

  weights(kind: MissKind, spots: Spots): Weights {
    const strengths = this.strengthsFor(kind);
    const away = REBOUND_AWAY[kind];
    const near = this.offense.map((p) => (spots.inside.has(p.id) ? 1 : usuallyInside(p)));
    return {
      offense: this.offense.map((p, i) => {
        const guard = this.guarding.get(p.id);
        const free = guard !== undefined && spots.offTheirMan.has(guard);
        return strengths.offense[i] * (away + (1 - away) * near[i]) * (free ? 1 : REBOUND_BOXED_OUT) * REBOUND_OFFENSE_EDGE[kind];
      }),
      defense: this.defense.map((d, i) => {
        // A defender stands between their man and the rim, so never as far out as the man.
        const man = this.offense.findIndex((p) => this.guarding.get(p.id) === d.id);
        const inside = spots.inside.has(d.id) ? 1
          : REBOUND_DEFENDER_INSIDE + (1 - REBOUND_DEFENDER_INSIDE) * (man < 0 ? 0.5 : near[man]);
        return strengths.defense[i] * (away + (1 - away) * inside);
      }),
    };
  }

  /** Two players tangled up over the ball: someone on the side it goes to, and the opponent matched with them. */
  scramble(side: 'offensive' | 'defensive', { offense, defense }: Weights, roll: number): { fouler: Player; fouled: Player } {
    if (side === 'offensive') {
      const fouled = this.offense[pickByRoll(offense, roll)];
      return { fouled, fouler: this.defense.find((d) => d.id === this.guarding.get(fouled.id)) ?? this.defense[pickByRoll(defense, roll)] };
    }
    const fouled = this.defense[pickByRoll(defense, roll)];
    return { fouled, fouler: this.offense.find((p) => this.guarding.get(p.id) === fouled.id) ?? this.offense[pickByRoll(offense, roll)] };
  }

  /** The offense's chance of keeping the ball after this miss, with the odds resolveRebound rolls against. */
  offenseShare(kind: MissKind, spots: Spots): number {
    const { offense, defense } = this.weights(kind, spots);
    const team = REBOUND_TEAM_SHARE[kind];
    const [won, lost] = [sum(offense), sum(defense)];
    return team.offense + (1 - team.offense - team.defense) * won / (won + lost);
  }
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

/** Three rolls whoever wins: who gets it, whether a dead ball came from a foul, and who fouled whom. */
export function resolveRebound(boards: Boards, spots: Spots, kind: MissKind, rng: SeededRNG): ReboundResult {
  const [who, whistle, pair] = [rng.next(), rng.next(), rng.next()];
  const weights = boards.weights(kind, spots);
  const { offense, defense } = weights;
  const team = REBOUND_TEAM_SHARE[kind];
  const outOfPlay = team.offense + team.defense;
  if (who >= outOfPlay) {
    const at = pickByRoll([...offense, ...defense], (who - outOfPlay) / (1 - outOfPlay));
    return at < offense.length ? { rebounder: boards.offense[at], type: 'offensive' }
      : { rebounder: boards.defense[at - offense.length], type: 'defensive' };
  }
  const type = who < team.offense ? 'offensive' : 'defensive';
  const fouls = kind !== 'blocked' && whistle < LOOSE_BALL_FOUL_SHARE[type === 'offensive' ? 'byDefense' : 'byOffense'];
  return { rebounder: null, type, looseBallFoul: fouls ? boards.scramble(type, weights, pair) : undefined };
}
