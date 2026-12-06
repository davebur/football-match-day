# Matchday

A small web app for organising weekly small-sided football (5, 6 or 7-a-side, or uneven sides when the numbers are odd). Create a game, share its link, add the squad on the left, and drag players onto the top or bottom half of the pitch to make the two teams.

![Game page](docs/game.png)

Features: editable team names and kit colours, auto-pick, reset, "Lock it in" to stop accidental changes, and "Copy teams" to paste a picture of the line-ups into a group chat. Anyone with a game's link can edit it; there is no login. Pages re-sync every 4 seconds so several people can edit at once, and drag and drop works on touch screens.

## Run it

Needs Python 3.10+.

```bash
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload
```

Open http://localhost:8000 (add `--host 0.0.0.0` to reach it from other devices). Games are stored in `matchday.db` (SQLite) in the project folder; set `MATCHDAY_DB=/path/to/file.db` to put it elsewhere. API docs are at http://localhost:8000/docs.

## Deploy

`deploy/` installs the app on an Ubuntu/Debian server behind nginx with systemd and HTTPS, plus a `matchday` command for listing and pruning games. See [deploy/README.md](deploy/README.md).

## Layout

```
app/main.py      FastAPI app, SQLite storage, API routes
app/admin.py     `matchday` command-line tool
app/static/      landing and game pages (vanilla JS + CSS)
deploy/          install and HTTPS scripts, config, templates
docs/            screenshots
```
