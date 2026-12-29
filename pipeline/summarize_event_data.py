#!/usr/bin/env python3
"""Reduce the 2015-16 event tables to the counts S4.1 needs.

Reads the packages fetch_event_data.py installs under data/external/ and
writes data/external/event_summary.json: counts only, no per-event rows, so
the TypeScript target derivation never needs a parquet reader. Deterministic:
integer counts, fixed medians, sorted keys, no timestamps.

Usage: python pipeline/summarize_event_data.py
Needs duckdb (pipeline/requirements.txt).
"""

import json
from pathlib import Path
from statistics import correlation

import duckdb

ROOT = Path(__file__).resolve().parents[1] / "data" / "external"
CORE = ROOT / "nbacore-derived-v1.6-shot-p1"
GHOST = ROOT / "ghost-defense-derived-v1.3"

# Seconds from catch to release, and dribbles, tabulated for the assist rule.
MAX_GAP_HALF_SECONDS = 20
MAX_DRIBBLES = 6
MAX_PASSES = 7
MAX_TOUCH = 6

# The official season totals the detector is compared with.
TRACKING = ROOT.parent / "nba" / "normalized" / "tracking" / "2015-16.json"
MIN_OFFICIAL_MINUTES = 1000
# A touch may start just before the ledger opens its possession.
JOIN_SLACK_MS = 500


def compare_with_official(detected: dict) -> dict:
    """Which reading gives each player's official front-court share of touches?"""
    totals = {"touches": 0, "frontCtTouches": 0}
    shares = []
    for row in json.loads(TRACKING.read_text(encoding="utf-8"))["rows"]:
        m = row["measures"].get("possessions", {})
        for key in totals:
            totals[key] += m.get(key) or 0
        mine = detected.get(row["personId"])
        if mine and (m.get("min") or 0) >= MIN_OFFICIAL_MINUTES and m.get("touches"):
            shares.append((m["frontCtTouches"] / m["touches"],
                           mine["begins"] / mine["n"], mine["carried"] / mine["n"]))
    official = [s[0] for s in shares]
    return {
        "official_touches": totals["touches"],
        "official_front_court": totals["frontCtTouches"],
        "players": len(shares),
        "correlation_begins": round(correlation(official, [s[1] for s in shares]), 3),
        "correlation_begins_or_carried": round(correlation(official, [s[2] for s in shares]), 3),
    }


def main() -> int:
    db = duckdb.connect()

    def rows(sql: str) -> list:
        cur = db.execute(sql)
        names = [d[0] for d in cur.description]
        return [dict(zip(names, r)) for r in cur.fetchall()]

    def core(name: str) -> str:
        return f"'{CORE / name}'"

    def ghost(name: str) -> str:
        return f"'{GHOST / name}'"

    # A completed transfer between teammates: passes plus handoffs.
    transfer_cols = "game_id, passer_team_id team_id, passer_id, receiver_id, t_release_ms, t_catch_ms"
    db.execute(f"""
        create table transfers as
        select {transfer_cols}, 'pass' kind from {core('events/pass.parquet')} where completed
        union all
        select {transfer_cols}, 'handoff' from {core('events/handoff.parquet')} where completed""")
    db.execute(f"""create table windows as
        select window_uid, poss_uid, game_id, offense_team_id, t_cross, t_end
        from {ghost('possessions.parquet')} where not is_transition""")
    # Touches in order inside each half-court window.
    db.execute(f"""create table touches as
        select w.window_uid, x.ends_with,
               row_number() over (partition by w.window_uid order by x.t_start_ms, x.event_uid) k
        from windows w join {core('events/possession_touch.parquet')} x
          on x.game_id = w.game_id and x.handler_team_id = w.offense_team_id
         and x.t_end_ms > w.t_cross and x.t_start_ms < w.t_end""")
    db.execute("""create table shape as
        select w.window_uid, w.poss_uid,
               (select count(*) from transfers t where t.game_id = w.game_id
                  and t.team_id = w.offense_team_id
                  and t.t_release_ms between w.t_cross and w.t_end) detected
        from windows w""")
    # Half-court share of passes. Some possessions have no window and extra
    # shots after an offensive rebound fall outside it, so the estimate uses
    # only possessions a window covers in full. The ledger bound counts every
    # non-transition pass after the ball first reaches the front court.
    db.execute(f"""create table placed as
        select l.poss_uid, l.n_oreb, l.is_transition,
               l.poss_uid in (select poss_uid from {ghost('possessions.parquet')}) has_window,
               t.t_release_ms >= l.t_first_frontcourt_ms in_front,
               exists (select 1 from windows w where w.game_id = t.game_id
                 and w.offense_team_id = t.team_id
                 and t.t_release_ms between w.t_cross and w.t_end) in_half_court
        from transfers t join {core('tables/ledger.parquet')} l
          on l.game_id = t.game_id and l.offense_team_id = t.team_id
         and t.t_release_ms >= l.t_start_ms and t.t_release_ms < l.t_end_ms""")
    # Last transfer before each made shot, against the official assist credit.
    db.execute(f"""create table makes as
        with s as (
          select s.game_id, s.shooter_id, s.t_release_ms t, s.n_dribbles d,
                 p.p2_id assister
          from {ghost('shots.parquet')} s join {core('tables/pbp.parquet')} p
            on p.game_id = s.game_id and p.event_num = s.pbp_event_num
          where s.made and p.msg_type = 1)
        select s.*, l.passer_id, l.receiver_id, s.t - l.t_catch_ms gap_ms
        from s asof left join transfers l on s.game_id = l.game_id and s.t >= l.t_catch_ms""")
    linked = "receiver_id = shooter_id and gap_ms < 24000"

    # Two readings of "front-court touch". The team with the ball owns the
    # possession, so a touch by the other team joins nothing and is left out.
    db.execute(f"""create table front_touches as
        select t.handler_id, l.is_transition,
               t.t_start_ms >= l.t_first_frontcourt_ms begins_front,
               t.t_end_ms >= l.t_first_frontcourt_ms begins_or_carried
        from {core('events/possession_touch.parquet')} t join {core('tables/ledger.parquet')} l
          on l.game_id = t.game_id and l.offense_team_id = t.handler_team_id
         and t.t_start_ms >= l.t_start_ms - {JOIN_SLACK_MS} and t.t_start_ms < l.t_end_ms""")
    detected = {r["handler_id"]: r for r in rows(f"""
        select x.handler_id, count(*) n,
               coalesce(any_value(f.begins), 0)::bigint begins,
               coalesce(any_value(f.carried), 0)::bigint carried
        from {core('events/possession_touch.parquet')} x left join (
          select handler_id, sum(begins_front::int) begins, sum(begins_or_carried::int) carried
          from front_touches group by 1) f using (handler_id)
        group by 1""")}

    summary = {
        "games": rows(f"""select count(distinct game_id) n
                          from {core('events/possession_touch.parquet')}""")[0]["n"],
        "transfers": {r["kind"]: r["n"] for r in rows(
            "select kind, count(*) n from transfers group by 1 order by 1")},
        "touches": rows(f"select count(*) n from {core('events/possession_touch.parquet')}")[0]["n"],
        "halfCourtWindows": rows("select count(*) n from windows")[0]["n"],
        "halfCourtTransfers": rows("select sum(detected)::bigint n from shape")[0]["n"],
        "halfCourtShare": rows("""
            select sum((has_window and n_oreb = 0)::int)::bigint covered,
                   sum((has_window and n_oreb = 0 and in_half_court)::int)::bigint covered_half_court,
                   count(*) placed,
                   sum((not is_transition and in_front)::int)::bigint placed_front_court
            from placed""")[0],
        "passesPerWindow": rows(f"""
            select detected passes, count(*) windows
            from shape group by 1 order by 1"""),
        "pointsByPasses": rows(f"""
            select least(s.detected, {MAX_PASSES}) passes, count(*) possessions,
                   sum(l.points)::bigint points
            from shape s join {core('tables/ledger.parquet')} l using (poss_uid)
            where l.n_oreb = 0 group by 1 order by 1"""),
        "touchEndings": rows(f"""
            select least(k, {MAX_TOUCH}) touch, ends_with ending, count(*) n
            from touches group by 1, 2 order by 1, 2"""),
        "frontCourtTouches": {
            **rows("""select sum(begins_front::int)::bigint begins,
                             sum(begins_or_carried::int)::bigint begins_or_carried,
                             sum((begins_front and is_transition)::int)::bigint begins_in_transition
                      from front_touches""")[0],
            **compare_with_official(detected),
        },
        "makes": rows(f"""
            select count(*) n, sum((assister > 0)::int)::bigint assisted,
                   sum((assister > 0 and passer_id = assister and {linked})::int)::bigint last_passer_credited
            from makes""")[0],
        "assistByGapAndDribbles": rows(f"""
            select least(gap_ms // 500, {MAX_GAP_HALF_SECONDS})::int half_seconds,
                   case when d is not null then least(d, {MAX_DRIBBLES}) end::int dribbles,
                   count(*) n,
                   sum((assister > 0)::int)::bigint credited,
                   sum((assister > 0 and passer_id = assister)::int)::bigint right_passer
            from makes where {linked} group by 1, 2 order by 1, 2 nulls last"""),
        "ballScreens": rows(f"""
            select count(*) n, sum(switched::int)::bigint switched,
                   sum(helped_3s::int)::bigint helped_3s,
                   sum((help_delay_s <= 1)::int)::bigint helped_1s,
                   round(median(help_delay_s), 2) median_help_delay_s
            from {ghost('onball_screens.parquet')}""")[0],
    }
    out = ROOT / "event_summary.json"
    out.write_text(json.dumps(summary, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
