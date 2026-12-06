"""Command-line admin for Matchday: list and delete games.

On the server it's installed as `matchday` (see deploy/install.sh):

    sudo matchday list                  # all games, most recently changed first
    sudo matchday list --days 14        # only games changed in the last 14 days
    sudo matchday show <id>             # one game with its players
    sudo matchday delete <id> [<id>...] # delete games (asks first; --yes to skip)
    sudo matchday prune --days 60       # delete games untouched for 60+ days (asks first)

An id can be shortened to its first 8+ characters, as long as it's unique.
Locally: MATCHDAY_DB=matchday.db python -m app.admin list
Uses only the Python standard library, so it never needs the app's virtualenv.
"""
from __future__ import annotations

import argparse
import os
import sqlite3
import sys
from pathlib import Path

DB_PATH = Path(os.environ.get("MATCHDAY_DB", Path(__file__).resolve().parent.parent / "matchday.db"))
BASE_URL = os.environ.get("MATCHDAY_URL", "").rstrip("/")
MIN_PREFIX = 8

LAST_CHANGE = "COALESCE(g.updated_at, g.created_at)"
LOCKED = "g.locked"


def connect() -> sqlite3.Connection:
    if not DB_PATH.exists():
        sys.exit(f"No database at {DB_PATH}. Set MATCHDAY_DB to point at it.")
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(games)")}
    global LAST_CHANGE, LOCKED
    if "updated_at" not in cols:  # database from before the column existed
        LAST_CHANGE = "g.created_at"
    if "locked" not in cols:
        LOCKED = "0"
    return conn


def fetch_games(conn: sqlite3.Connection, where: str = "1=1", params: tuple = ()) -> list[sqlite3.Row]:
    return conn.execute(
        f"""SELECT g.id, g.title, g.venue, g.created_at, {LAST_CHANGE} AS last_change, {LOCKED} AS locked,
                   COUNT(p.id) AS players,
                   SUM(p.team = 'home') AS home, SUM(p.team = 'away') AS away
            FROM games g LEFT JOIN players p ON p.game_id = g.id
            WHERE {where}
            GROUP BY g.id ORDER BY last_change DESC""",
        params,
    ).fetchall()


def url_for(game_id: str) -> str:
    return f"{BASE_URL}/game/{game_id}" if BASE_URL else f"/game/{game_id}"


def print_table(games: list[sqlite3.Row], full_ids: bool) -> None:
    if not games:
        print("No games.")
        return
    rows = []
    for g in games:
        teams = f"{g['home'] or 0} v {g['away'] or 0}"
        rows.append([
            g["id"] if full_ids else g["id"][:12],
            (g["title"] or "")[:32],
            (g["venue"] or "")[:28],
            str(g["players"]),
            teams,
            "yes" if g["locked"] else "",
            g["last_change"][:16],
        ])
    headers = ["ID", "NAME", "LOCATION", "PLAYERS", "TEAMS", "LOCKED", "LAST CHANGE (UTC)"]
    widths = [max(len(h), *(len(r[i]) for r in rows)) for i, h in enumerate(headers)]
    line = lambda cols: "  ".join(c.ljust(w) for c, w in zip(cols, widths)).rstrip()
    print(line(headers))
    for r in rows:
        print(line(r))
    print(f"\n{len(games)} game{'s' if len(games) != 1 else ''}.")


def resolve(conn: sqlite3.Connection, ref: str) -> sqlite3.Row:
    ref = ref.strip().rstrip("/").split("/")[-1].lower()  # accepts a full game URL too
    if len(ref) < MIN_PREFIX:
        sys.exit(f"'{ref}' is too short. Give at least {MIN_PREFIX} characters of the id.")
    matches = fetch_games(conn, "g.id LIKE ?", (ref + "%",))
    if not matches:
        sys.exit(f"No game matches '{ref}'.")
    if len(matches) > 1:
        sys.exit(f"'{ref}' matches {len(matches)} games. Give more of the id.")
    return matches[0]


def confirm(prompt: str, assume_yes: bool) -> bool:
    if assume_yes:
        return True
    if not sys.stdin.isatty():
        sys.exit("Not deleting without confirmation. Re-run with --yes.")
    return input(f"{prompt} [y/N] ").strip().lower() in ("y", "yes")


def delete_games(conn: sqlite3.Connection, games: list[sqlite3.Row]) -> None:
    with conn:
        for g in games:
            conn.execute("DELETE FROM players WHERE game_id = ?", (g["id"],))
            conn.execute("DELETE FROM games WHERE id = ?", (g["id"],))
    print(f"Deleted {len(games)} game{'s' if len(games) != 1 else ''}.")


# ---------------------------------------------------------------- commands

def cmd_list(args) -> None:
    conn = connect()
    if args.days is not None:
        games = fetch_games(conn, f"{LAST_CHANGE} >= datetime('now', ?)", (f"-{args.days} days",))
    else:
        games = fetch_games(conn)
    print_table(games, args.full)


def cmd_show(args) -> None:
    conn = connect()
    g = resolve(conn, args.id)
    print(f"{g['title']}  ({g['venue'] or 'no location'})")
    print(f"  id:           {g['id']}")
    print(f"  link:         {url_for(g['id'])}")
    print(f"  created:      {g['created_at']} UTC")
    print(f"  last change:  {g['last_change']} UTC")
    print(f"  locked:       {'yes' if g['locked'] else 'no'}")
    full = conn.execute("SELECT home_name, away_name FROM games WHERE id = ?", (g["id"],)).fetchone()
    has_guest = any(r["name"] == "guest" for r in conn.execute("PRAGMA table_info(players)"))
    guest_col = "guest" if has_guest else "0 AS guest"
    players = conn.execute(f"SELECT name, team, {guest_col} FROM players WHERE game_id = ? ORDER BY id",
                           (g["id"],)).fetchall()
    for team, label in (("home", full["home_name"]), ("away", full["away_name"]), (None, "Not picked")):
        names = [p["name"] + (" (guest)" if p["guest"] else "") for p in players if p["team"] == team]
        print(f"  {label} ({len(names)}): {', '.join(names) or '-'}")


def cmd_delete(args) -> None:
    conn = connect()
    games = []
    for ref in args.ids:
        g = resolve(conn, ref)
        if g["id"] not in {x["id"] for x in games}:
            games.append(g)
    print_table(games, full_ids=False)
    if confirm(f"\nDelete {'these' if len(games) > 1 else 'this'} game{'s' if len(games) > 1 else ''}?", args.yes):
        delete_games(conn, games)
    else:
        print("Nothing deleted.")


def cmd_prune(args) -> None:
    conn = connect()
    games = fetch_games(conn, f"{LAST_CHANGE} < datetime('now', ?)", (f"-{args.days} days",))
    if not games:
        print(f"No games untouched for {args.days}+ days.")
        return
    print_table(games, full_ids=False)
    if args.dry_run:
        print("Dry run: nothing deleted.")
        return
    if confirm(f"\nDelete all {len(games)} of these?", args.yes):
        delete_games(conn, games)
    else:
        print("Nothing deleted.")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="matchday", description="List and delete Matchday games.")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("list", help="list games, most recently changed first")
    p.add_argument("--days", type=int, help="only games changed in the last N days")
    p.add_argument("--full", action="store_true", help="show full ids")
    p.set_defaults(func=cmd_list)

    p = sub.add_parser("show", help="show one game, its link and its players")
    p.add_argument("id", help="game id (or its first 8+ characters, or the game link)")
    p.set_defaults(func=cmd_show)

    p = sub.add_parser("delete", help="delete one or more games")
    p.add_argument("ids", nargs="+", metavar="id", help="game id (or its first 8+ characters, or the game link)")
    p.add_argument("-y", "--yes", action="store_true", help="don't ask for confirmation")
    p.set_defaults(func=cmd_delete)

    p = sub.add_parser("prune", help="delete games with no changes in the last N days")
    p.add_argument("--days", type=int, required=True)
    p.add_argument("--dry-run", action="store_true", help="only list what would be deleted")
    p.add_argument("-y", "--yes", action="store_true", help="don't ask for confirmation")
    p.set_defaults(func=cmd_prune)

    args = parser.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
