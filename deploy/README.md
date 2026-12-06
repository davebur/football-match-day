# Deploying to football.snark.ie

The `deploy/` folder sets the app up on an Ubuntu/Debian server behind nginx, with systemd keeping
uvicorn running (it starts on boot and restarts if it crashes). Settings such as the domain, port and
paths are in `deploy/config.env`.

The site is served on **443 only**, using the existing Let's Encrypt certificate that covers `snark.ie`
once `football.snark.ie` has been added to it. Port 80 is used for just two things: answering Let's Encrypt
challenges (needed to issue and renew the certificate) and redirecting `http://` to `https://`.

1. Point DNS for `football.snark.ie` at the server.
2. Clone the repository on the server and install:

   ```bash
   git clone https://github.com/davebur/football-match-day.git
   cd football-match-day
   sudo ./deploy/install.sh
   ```

   This installs packages (python3-venv, nginx, rsync), creates a `football` system user, copies the
   app to `/opt/football-ui` with its own virtualenv, keeps the database in `/var/lib/football-ui`,
   and starts the `football-ui` service on `127.0.0.1:8010`. Until the certificate covers the domain,
   nginx only answers Let's Encrypt challenges for it, so nothing is public yet.

3. Add the domain to the certificate and switch on HTTPS:

   ```bash
   sudo ./deploy/setup-ssl.sh --dry-run   # optional: test against Let's Encrypt staging, changes nothing
   sudo ./deploy/setup-ssl.sh
   ```

   It finds the certbot certificate whose names include `snark.ie` (on brel that's the one called
   `www.compsoc.com`), and runs `certbot certonly --cert-name <that> --expand` with every name already
   on it plus `football.snark.ie`. It reuses the method the certificate was issued with (`nginx` or
   `webroot`) and always does a staging dry run first. Afterwards it installs the HTTPS site and adds a
   renewal hook that reloads nginx.

   Options: `--cert-name NAME` picks the certificate yourself (see `sudo certbot certificates`), and
   `--separate` gives football.snark.ie its own certificate instead, the way scoilmate.snark.ie has.
   If a wildcard `*.snark.ie` certificate exists, it's used as is.

## Updating an installed server

Copy the new version over the old folder and re-run the installer:

```bash
cd football-match-day && git pull
sudo ./deploy/install.sh
```

It copies the new code to `/opt/football-ui`, updates dependencies and restarts the service. The
database in `/var/lib/football-ui` is left alone, and existing games keep working. Since the certificate
already covers the domain by then, it keeps the HTTPS site in place, so there's no need to run
`setup-ssl.sh` again. Reload the game page in your browser to pick up the new version.

If the scripts lose their executable bit when copied, run them as `sudo bash deploy/install.sh`.
`setup-ssl.sh` expects certbot to be installed already, as it is for the existing certificates.

## Managing games from the command line

`install.sh` also installs a `matchday` command on the server for listing and deleting games:

```bash
sudo matchday list                 # all games, most recently changed first
sudo matchday list --days 14       # only games changed in the last 14 days
sudo matchday show 9660f0fa        # one game: full link, teams and players
sudo matchday delete 9660f0fa      # delete a game (asks first; add --yes to skip the question)
sudo matchday prune --days 60      # delete every game untouched for 60+ days (asks first)
```

A game can be given by the first 8 or more characters of its id (as shown by `list`) or by its full
link. "Last change" is updated whenever anything in the game changes; games from before this version
show when they were created until they're next changed. Deleting can't be undone.

Useful commands: `systemctl status football-ui`, `journalctl -u football-ui -f`, `sudo nginx -t`.

Every nginx change is checked with `nginx -t` first, and the previous `football.snark.ie` site is put
back if the check fails, so a bad config never gets reloaded. The scripts were tested on Ubuntu 24.04
with nginx 1.24, using a self-signed stand-in for the real certificate; they haven't been run against
Let's Encrypt itself.
