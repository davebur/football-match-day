"""Matchday: weekly small-sided football team picker.

Run with:  uvicorn app.main:app --reload
"""
from __future__ import annotations

import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import date as date_type
from pathlib import Path
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DB_PATH = Path(os.environ.get("MATCHDAY_DB", BASE_DIR.parent / "matchday.db"))

Team = Literal["home", "away"]


# ---------------------------------------------------------------- database

SCHEMA = """
CREATE TABLE IF NOT EXISTS games (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    game_date   TEXT NOT NULL,
    kickoff     TEXT,
    venue       TEXT,
    side_size   INTEGER NOT NULL DEFAULT 5,  -- legacy, unused: teams have no size limit
    home_name   TEXT NOT NULL DEFAULT 'Bibs',
    away_name   TEXT NOT NULL DEFAULT 'Skins',
    home_color  TEXT,            -- '#rrggbb', NULL = default colour
    away_color  TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT,            -- last change to the game or its players
    locked      INTEGER NOT NULL DEFAULT 0  -- "Lock it in": blocks edits until unlocked
);
CREATE TABLE IF NOT EXISTS players (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id     TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    team        TEXT CHECK (team IN ('home', 'away')),
    x           REAL,
    y           REAL,
    guest       INTEGER NOT NULL DEFAULT 0,  -- one-off player for this game, not a regular
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_players_game ON players(game_id);
"""


@contextmanager
def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


# Columns added after the first release; added to existing databases on start-up.
# Keyed by (table, column).
MIGRATIONS = {
    ("games", "home_color"): "ALTER TABLE games ADD COLUMN home_color TEXT",
    ("games", "away_color"): "ALTER TABLE games ADD COLUMN away_color TEXT",
    ("games", "updated_at"): "ALTER TABLE games ADD COLUMN updated_at TEXT",
    ("games", "locked"): "ALTER TABLE games ADD COLUMN locked INTEGER NOT NULL DEFAULT 0",
    ("players", "guest"): "ALTER TABLE players ADD COLUMN guest INTEGER NOT NULL DEFAULT 0",
}


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with db() as conn:
        conn.executescript(SCHEMA)
        existing = {
            (table, r["name"])
            for table in ("games", "players")
            for r in conn.execute(f"PRAGMA table_info({table})")
        }
        for key, sql in MIGRATIONS.items():
            if key not in existing:
                conn.execute(sql)


def new_game_id() -> str:
    # Two random UUID4s = 244 bits of randomness, 64 hex chars. The URL is the
    # only "access control", so make it effectively unguessable.
    return uuid.uuid4().hex + uuid.uuid4().hex


# ---------------------------------------------------------------- models

class GameCreate(BaseModel):
    title: str = Field("", max_length=80)
    venue: Optional[str] = Field(None, max_length=80)


COLOR_PATTERN = r"^(#[0-9a-fA-F]{6})?$"  # "" resets to the default colour


class GameUpdate(BaseModel):
    home_name: Optional[str] = Field(None, min_length=1, max_length=24)
    away_name: Optional[str] = Field(None, min_length=1, max_length=24)
    venue: Optional[str] = Field(None, max_length=80)  # "" clears it
    locked: Optional[bool] = None
    home_color: Optional[str] = Field(None, pattern=COLOR_PATTERN)
    away_color: Optional[str] = Field(None, pattern=COLOR_PATTERN)


class PlayerCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=30)
    guest: bool = False  # one-off player rather than a regular


class PlayerMove(BaseModel):
    team: Optional[Team] = None  # None = back to the roster
    x: Optional[float] = Field(None, ge=0, le=1)  # position within the team's half
    y: Optional[float] = Field(None, ge=0, le=1)


# ---------------------------------------------------------------- app

app = FastAPI(title="Matchday")
init_db()
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


def _game_or_404(conn: sqlite3.Connection, game_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM games WHERE id = ?", (game_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "Game not found")
    return row


LOCKED_MESSAGE = "The teams are locked in. Unlock them to make changes."


def _editable_or_423(conn: sqlite3.Connection, game_id: str) -> sqlite3.Row:
    """The lock only guards against accidental edits: anyone can unlock it."""
    game = _game_or_404(conn, game_id)
    if game["locked"]:
        raise HTTPException(423, LOCKED_MESSAGE)
    return game


def _touch(conn: sqlite3.Connection, game_id: str) -> None:
    conn.execute("UPDATE games SET updated_at = datetime('now') WHERE id = ?", (game_id,))


def _game_payload(conn: sqlite3.Connection, game_id: str) -> dict:
    game = dict(_game_or_404(conn, game_id))
    game.pop("updated_at", None)
    game["locked"] = bool(game.get("locked"))
    players = [
        {**dict(r), "guest": bool(r["guest"])}
        for r in conn.execute(
            "SELECT id, name, team, x, y, guest FROM players WHERE game_id = ? ORDER BY id",
            (game_id,),
        )
    ]
    game["players"] = players
    return game


@app.get("/", include_in_schema=False)
def landing():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/game/{game_id}", include_in_schema=False)
def game_page(game_id: str):
    with db() as conn:
        _game_or_404(conn, game_id)
    return FileResponse(STATIC_DIR / "game.html")


@app.post("/api/games", status_code=201)
def create_game(body: GameCreate):
    game_id = new_game_id()
    title = body.title.strip() or "Weekly game"
    with db() as conn:
        # Only name and location are asked for. game_date records the day it was created;
        # kickoff and side_size are legacy columns (teams have no size limit) kept so
        # existing databases work without a migration.
        conn.execute(
            "INSERT INTO games (id, title, game_date, venue, side_size, updated_at)"
            " VALUES (?, ?, ?, ?, 5, datetime('now'))",
            (game_id, title, date_type.today().isoformat(), (body.venue or "").strip() or None),
        )
        return _game_payload(conn, game_id)


@app.get("/api/games/{game_id}")
def get_game(game_id: str):
    with db() as conn:
        return _game_payload(conn, game_id)


@app.patch("/api/games/{game_id}")
def update_game(game_id: str, body: GameUpdate):
    with db() as conn:
        game = _game_or_404(conn, game_id)
        if body.locked is not None:
            conn.execute("UPDATE games SET locked = ? WHERE id = ?", (int(body.locked), game_id))
        other_changes = body.model_dump(exclude_none=True, exclude={"locked"})
        if other_changes and game["locked"] and body.locked is not False:
            raise HTTPException(423, LOCKED_MESSAGE)
        if body.venue is not None:
            conn.execute("UPDATE games SET venue = ? WHERE id = ?",
                         (body.venue.strip() or None, game_id))
        for field in ("home_name", "away_name", "home_color", "away_color"):
            value = getattr(body, field)
            if value is not None:
                value = value.strip().lower() if field.endswith("color") else value.strip()
                conn.execute(f"UPDATE games SET {field} = ? WHERE id = ?",
                             (value or None, game_id))
        _touch(conn, game_id)
        return _game_payload(conn, game_id)


@app.post("/api/games/{game_id}/players", status_code=201)
def add_player(game_id: str, body: PlayerCreate):
    name = body.name.strip()
    if not name:
        raise HTTPException(422, "Name is required")
    with db() as conn:
        _editable_or_423(conn, game_id)
        conn.execute("INSERT INTO players (game_id, name, guest) VALUES (?, ?, ?)",
                     (game_id, name, int(body.guest)))
        _touch(conn, game_id)
        return _game_payload(conn, game_id)


@app.patch("/api/games/{game_id}/players/{player_id}")
def move_player(game_id: str, player_id: int, body: PlayerMove):
    with db() as conn:
        _editable_or_423(conn, game_id)
        player = conn.execute(
            "SELECT * FROM players WHERE id = ? AND game_id = ?", (player_id, game_id)
        ).fetchone()
        if player is None:
            raise HTTPException(404, "Player not found")
        conn.execute(
            "UPDATE players SET team = ?, x = ?, y = ? WHERE id = ?",
            (body.team, body.x if body.team else None, body.y if body.team else None, player_id),
        )
        _touch(conn, game_id)
        return _game_payload(conn, game_id)


@app.delete("/api/games/{game_id}/players/{player_id}")
def delete_player(game_id: str, player_id: int):
    with db() as conn:
        _editable_or_423(conn, game_id)
        conn.execute("DELETE FROM players WHERE id = ? AND game_id = ?", (player_id, game_id))
        _touch(conn, game_id)
        return _game_payload(conn, game_id)


@app.post("/api/games/{game_id}/reset")
def reset_teams(game_id: str):
    with db() as conn:
        _editable_or_423(conn, game_id)
        conn.execute("UPDATE players SET team = NULL, x = NULL, y = NULL WHERE game_id = ?",
                     (game_id,))
        _touch(conn, game_id)
        return _game_payload(conn, game_id)
