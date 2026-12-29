import { Player } from '@/models/player';
import { SeededRNG } from '@/lib/rng';
import { TOUCH_MATCHUP_FOCUS } from '../constants';
import { matchupWeights } from '../play-types';

/** Index picked by weight, with a roll already drawn. */
export function pickByRoll(weights: readonly number[], roll: number): number {
  let left = roll * weights.reduce((s, w) => s + w, 0);
  for (let i = 0; i < weights.length; i++) {
    left -= weights[i];
    if (left <= 0) return i;
  }
  return weights.length - 1;
}

/**
 * Who guards whom, kept in `standing`. A pair holds from one possession to the
 * next while both players are on the floor; once a defender moves on, a scorer
 * who returns does not take them back. Anyone left over is matched in order of
 * usage, so the best scorers draw first from the defenders still free. A
 * short-handed defense has someone take two. Last, a center left on a guard
 * trades with a teammate, so the plan never starts from that mismatch when a
 * bigger player is there to guard.
 *
 * One roll is drawn per offensive player, whether or not they need it.
 */
export function assignMatchups(
  offense: Player[],
  defense: Player[],
  standing: Map<string, string>,
  rng: SeededRNG,
): Map<string, string> {
  const onFloor = new Set(defense.map((d) => d.id));
  const shortHanded = defense.length < offense.length;
  const matchups = new Map<string, string>();
  const taken = new Set<string>();
  for (const p of offense) {
    const held = standing.get(p.id);
    if (held === undefined || !onFloor.has(held) || (taken.has(held) && !shortHanded)) continue;
    matchups.set(p.id, held);
    taken.add(held);
  }

  // Stable sort: equal usage keeps lineup order.
  const byUsage = [...offense].sort((a, b) => b.tendencies.usageRate - a.tendencies.usageRate);
  for (const p of byUsage) {
    const roll = rng.next();
    if (matchups.has(p.id)) continue;
    const free = defense.filter((d) => !taken.has(d.id));
    const pool = free.length > 0 ? free : defense;
    const defender = pool[pickByRoll(matchupWeights(pool, p).map((w) => w ** TOUCH_MATCHUP_FOCUS), roll)];
    matchups.set(p.id, defender.id);
    taken.add(defender.id);
  }

  keepCentersOffGuards(offense, defense, matchups);

  for (const [attacker, defender] of standing) if (taken.has(defender)) standing.delete(attacker);
  for (const [attacker, defender] of matchups) standing.set(attacker, defender);
  return matchups;
}

const isGuard = (p: Player) => p.position === 'PG' || p.position === 'SG';

/** Trades each center on a guard for the teammate that leaves both pairs fitting best. No rolls. */
function keepCentersOffGuards(offense: Player[], defense: Player[], matchups: Map<string, string>): void {
  const byId = new Map(defense.map((d) => [d.id, d]));
  const guarding = (p: Player) => byId.get(matchups.get(p.id)!)!;
  for (const guard of offense.filter(isGuard)) {
    const center = guarding(guard);
    if (center.position !== 'C') continue;
    let best: Player | undefined;
    let bestFit = -1;
    for (const p of offense) {
      if (isGuard(p) || guarding(p).position === 'C') continue;
      const pair = [center, guarding(p)];
      const fit = matchupWeights(pair, p)[0] * matchupWeights(pair, guard)[1];
      if (fit > bestFit) [best, bestFit] = [p, fit];
    }
    if (!best) continue;
    matchups.set(guard.id, guarding(best).id);
    matchups.set(best.id, center.id);
  }
}
