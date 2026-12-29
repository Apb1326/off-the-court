import { Player } from '@/models/player';
import { SeededRNG } from '@/lib/rng';
import { matchupWeights } from '../play-types';

/**
 * Who guards whom for the whole possession. The offense picks in order of
 * usage, each drawing from the defenders still free, so the best scorers are
 * matched first. Pairs in `current` hold while both players are on the floor.
 * A short-handed defense has someone take two.
 */
export function assignMatchups(
  offense: Player[],
  defense: Player[],
  current: ReadonlyMap<string, string>,
  rng: SeededRNG,
): Map<string, string> {
  const onFloor = new Set(defense.map((d) => d.id));
  const matchups = new Map<string, string>();
  for (const p of offense) {
    const held = current.get(p.id);
    if (held !== undefined && onFloor.has(held)) matchups.set(p.id, held);
  }

  const taken = new Set(matchups.values());
  const unmatched = offense
    .filter((p) => !matchups.has(p.id))
    .sort((a, b) => b.tendencies.usageRate - a.tendencies.usageRate); // stable: ties keep lineup order
  for (const p of unmatched) {
    const free = defense.filter((d) => !taken.has(d.id));
    const pool = free.length > 0 ? free : defense;
    const defender = rng.weightedChoice(pool, matchupWeights(pool, p));
    matchups.set(p.id, defender.id);
    taken.add(defender.id);
  }
  return matchups;
}
