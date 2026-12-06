# Matchday

A small web app for organising weekly small-sided football (5, 6 or 7-a-side, or uneven sides when the numbers are odd). Create a game, share its link, add your regulars (and any one-off guests) on the left, and drag players onto the top or bottom half of the pitch to make the two teams.

![Game page](docs/game.png)

Features: editable team names and kit colours, auto-pick, reset, "Lock it in" to stop accidental changes, and "Copy teams" to paste a picture of the line-ups into a group chat. Anyone with a game's link can edit it; there is no login. Pages re-sync every 4 seconds so several people can edit at once, and drag and drop works on touch screens.

## Run it

Needs Python 3.10+ and git.

```bash
git clone https://github.com/davebur/football-match-day.git
cd football-match-day
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload
```

Open http://localhost:8000 (add `--host 0.0.0.0` to reach it from other devices). Games are stored in `matchday.db` (SQLite) in the project folder; set `MATCHDAY_DB=/path/to/file.db` to put it elsewhere. API docs are at http://localhost:8000/docs.

## Deploy to a server

`deploy/` sets the app up on an Ubuntu/Debian server behind nginx, with systemd keeping uvicorn running and HTTPS on 443 (port 80 only answers Let's Encrypt challenges and redirects). Settings such as the domain, port and paths are in `deploy/config.env`; edit it first.

1. Point DNS for your domain (default `football.snark.ie`) at the server.
2. Clone the repository on the server and install. This installs nginx and python3-venv, creates a `football` system user, puts the app in `/opt/football-ui` with its own virtualenv, keeps the database in `/var/lib/football-ui`, and starts the `football-ui` service on `127.0.0.1:8010`:

   ```bash
   git clone https://github.com/davebur/football-match-day.git
   cd football-match-day
   sudo ./deploy/install.sh
   ```

3. Get the certificate and switch on HTTPS (certbot must already be installed):

   ```bash
   sudo ./deploy/setup-ssl.sh --dry-run   # optional test against Let's Encrypt staging
   sudo ./deploy/setup-ssl.sh
   ```

   By default it adds the domain to the existing certificate covering `snark.ie`; use `--separate` for a certificate of its own, or `--cert-name NAME` to pick one.

To update, run `git pull` in that folder and `sudo ./deploy/install.sh` again; the database is kept. On the server, `sudo matchday list | show | delete | prune` manages games, and `journalctl -u football-ui -f` shows the logs. More detail in [deploy/README.md](deploy/README.md).

## Layout

```
app/main.py      FastAPI app, SQLite storage, API routes
app/admin.py     `matchday` command-line tool
app/static/      landing and game pages (vanilla JS + CSS)
deploy/          install and HTTPS scripts, config, templates
docs/            screenshots
```
