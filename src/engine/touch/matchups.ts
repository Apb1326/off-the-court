import { Player } from '@/models/player';
import { SeededRNG } from '@/lib/rng';
import {
  TOUCH_BIG_HEIGHT, TOUCH_MATCHUP_FOCUS, TOUCH_SIZE_GAP_COEF, TOUCH_SIZE_GAP_FREE, TOUCH_SIZE_GAP_MIN,
} from '../constants';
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
 * short-handed defense has someone take two. Last, a big left on a guard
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
    const defender = pool[pickByRoll(matchupWeights(pool, p).map((w, i) => (w * sizeFit(pool[i], p)) ** TOUCH_MATCHUP_FOCUS), roll)];
    matchups.set(p.id, defender.id);
    taken.add(defender.id);
  }

  keepBigsOffGuards(offense, defense, matchups);

  for (const [attacker, defender] of standing) if (taken.has(defender)) standing.delete(attacker);
  for (const [attacker, defender] of matchups) standing.set(attacker, defender);
  return matchups;
}

const isGuard = (p: Player) => p.position === 'PG' || p.position === 'SG';
/** A center by trade, or tall enough to be one whatever the listing says. */
export const isBig = (p: Player) => p.position === 'C' || p.height >= TOUCH_BIG_HEIGHT;

/** How well two players match for size: 1 within a few inches, less as the gap grows either way. */
function sizeFit(defender: Player, attacker: Player): number {
  const gap = Math.max(0, Math.abs(defender.height - attacker.height) - TOUCH_SIZE_GAP_FREE);
  return Math.max(TOUCH_SIZE_GAP_MIN, 1 - TOUCH_SIZE_GAP_COEF * gap);
}

/**
 * Trades each big on a guard for the teammate that leaves both pairs fitting
 * best. If every other player already has a big on them, a center still trades
 * with a big who is not one. No rolls.
 */
function keepBigsOffGuards(offense: Player[], defense: Player[], matchups: Map<string, string>): void {
  const byId = new Map(defense.map((d) => [d.id, d]));
  const guarding = (p: Player) => byId.get(matchups.get(p.id)!)!;
  const isCenter = (p: Player) => p.position === 'C';
  for (const guard of offense.filter(isGuard)) {
    const big = guarding(guard);
    if (!isBig(big)) continue;
    const others = offense.filter((p) => !isGuard(p));
    let trades = others.filter((p) => !isBig(guarding(p)));
    if (trades.length === 0 && isCenter(big)) trades = others.filter((p) => !isCenter(guarding(p)));
    let best: Player | undefined;
    let bestFit = -1;
    for (const p of trades) {
      const pair = [big, guarding(p)];
      const fit = matchupWeights(pair, p)[0] * matchupWeights(pair, guard)[1];
      if (fit > bestFit) [best, bestFit] = [p, fit];
    }
    if (!best) continue;
    matchups.set(guard.id, guarding(best).id);
    matchups.set(best.id, big.id);
  }
}

/** Who guards whom right now. Starts from the standing plan and changes only here. */
export function switchMen(coverage: Map<string, string>, a: Player, b: Player): void {
  const onA = coverage.get(a.id)!;
  coverage.set(a.id, coverage.get(b.id)!);
  coverage.set(b.id, onA);
}
