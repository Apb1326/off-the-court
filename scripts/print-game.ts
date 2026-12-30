/**
 * Print one game as readable play-by-play, grouped by possession.
 *
 * Run: node --import tsx scripts/print-game.ts --home=BOS --away=LAL --seed=101 [--quarter=1] [--all]
 *
 * The default view shows how each possession ended, with the passes and drives
 * that led to it. --all prints every touch with its clocks.
 */
import { readFile } from 'fs/promises';
import path from 'path';
import { simulateGame } from '../src/engine';
import { PlayByPlayEvent } from '../src/models/game';
import { Player } from '../src/models/player';
import { Team } from '../src/models/team';

const option = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;

async function main(): Promise<void> {
  const dir = path.join(process.cwd(), 'data');
  const teams: Team[] = JSON.parse(await readFile(path.join(dir, 'teams.json'), 'utf-8'));
  const players: Player[] = JSON.parse(await readFile(path.join(dir, 'players.json'), 'utf-8'));
  const pick = (name: string) => {
    const team = teams.find((t) => t.abbreviation === option(name));
    if (!team) throw new Error(`--${name} must be a team abbreviation, such as BOS`);
    return team;
  };
  const home = pick('home'), away = pick('away');
  const seed = Number(option('seed'));
  if (!Number.isSafeInteger(seed) || seed < 1) throw new Error('--seed must be a positive whole number');
  const quarter = option('quarter') === undefined ? undefined : Number(option('quarter'));
  const all = process.argv.includes('--all');

  const roster = (t: Team) => players.filter((p) => p.teamId === t.id);
  const sim = simulateGame(home, away, roster(home), roster(away), 'print', 'print', 'print', seed);
  // Last names, with an initial when two players in this game share one.
  const inGame = [...roster(home), ...roster(away)];
  const lastName = new Map(inGame.map((p) => [p.id,
    inGame.some((o) => o.id !== p.id && o.lastName === p.lastName) ? `${p.firstName[0]}. ${p.lastName}` : p.lastName]));
  const byId = new Map(inGame.map((p) => [p.id, `${p.firstName} ${p.lastName}`]));
  const text = (e: PlayByPlayEvent) => e.description
    + (e.outcome === 'and_one' ? ` and is fouled by ${byId.get(e.foulPlayerId!)}. FT: ${e.freeThrowsMade ?? 0}/${e.freeThrowsAttempted ?? 0}` : '');
  // How close the defense was, and whose job it was.
  const contest = (e: PlayByPlayEvent) => (e.contest === undefined ? '' : ` [${e.contest.replaceAll('_', ' ')}`
    + `${e.doubleTeam ? ', double-teamed' : e.helpPlayerId ? `, ${lastName.get(e.helpPlayerId)} helping off ${lastName.get(e.openPlayerId!)}` : ''}]`);

  const possessions = new Map<number, PlayByPlayEvent[]>();
  for (const e of sim.playByPlay) {
    if (quarter !== undefined && e.quarter !== quarter) continue;
    const group = possessions.get(e.possessionNumber);
    if (group) group.push(e);
    else possessions.set(e.possessionNumber, [e]);
  }

  console.log(`${away.abbreviation} at ${home.abbreviation}, seed ${seed}${quarter ? `, quarter ${quarter}` : ''}`);
  console.log(`Final: ${away.abbreviation} ${sim.result.awayScore}, ${home.abbreviation} ${sim.result.homeScore}`);
  let shown = 0;
  for (const [number, events] of possessions) {
    const [first] = events;
    const team = first.possessionTeamId === home.id ? home : away;
    if (first.quarter !== shown) {
      shown = first.quarter;
      console.log(`\n=== Quarter ${shown} ===`);
    }
    const last = events[events.length - 1];
    const score = `${away.abbreviation} ${last.awayScore}, ${home.abbreviation} ${last.homeScore}`;
    // A foul before the play has its own label; the set is named by what follows it.
    const set = (events.find((e) => e.outcome !== 'foul') ?? first).type.replaceAll('_', ' ');
    if (all) {
      console.log(`\n${number}. ${team.abbreviation}, ${set}  (${score})`);
      for (const e of events) {
        console.log(`   ${String(e.stepNumber).padStart(2)}  ${clock(e.gameClock).padStart(7)}  ${e.shotClock.toFixed(1).padStart(4)}  ${text(e)}${contest(e)}`);
      }
      continue;
    }
    // Key plays: chain the passes, note any drive that got somewhere, spell out every ending.
    const parts: string[] = [];
    for (const e of events) {
      if (e.outcome === 'hold') continue;
      if (e.outcome === 'pass') parts.push(`${lastName.get(e.primaryPlayerId)} to ${lastName.get(e.receiverPlayerId!)}`);
      else if (e.outcome === 'drive') {
        if (e.ballLocation === 'paint') parts.push(`${lastName.get(e.primaryPlayerId)} drives`);
      } else parts.push(text(e));
    }
    console.log(`${String(number).padStart(3)}  ${clock(last.gameClock).padStart(7)}  ${team.abbreviation}  ${set === 'transition' ? 'Fast break: ' : ''}${parts.join('; ')}  [${score}]`);
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
