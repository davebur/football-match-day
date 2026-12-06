#!/usr/bin/env bash
# Install or update Matchday on an Ubuntu/Debian server.
#
#   sudo ./deploy/install.sh
#
# Safe to re-run: it copies the latest code, updates dependencies and restarts the service.
# It does not serve the app publicly until the certificate covers the domain; run
# setup-ssl.sh once DNS for the domain points at this server.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

info "Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q python3 python3-venv rsync nginx openssl curl

info "Creating system user '$APP_USER'"
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi

info "Copying app to $APP_DIR"
install -d -m 0755 "$APP_DIR"
rsync -a --delete \
  --exclude '.git' --exclude '.venv' --exclude '__pycache__' --exclude '*.db' \
  "$REPO_DIR/app" "$REPO_DIR/requirements.txt" "$APP_DIR/"
chown -R root:root "$APP_DIR"

info "Setting up the Python virtualenv"
[[ -x "$APP_DIR/.venv/bin/python" ]] || python3 -m venv "$APP_DIR/.venv"
"$APP_DIR/.venv/bin/pip" install -q --upgrade pip
"$APP_DIR/.venv/bin/pip" install -q -r "$APP_DIR/requirements.txt"

info "Preparing data directory $DATA_DIR"
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$DATA_DIR"

info "Installing systemd service '$SERVICE_NAME'"
render "$DEPLOY_DIR/templates/football-ui.service" "/etc/systemd/system/$SERVICE_NAME.service"
systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null
systemctl restart "$SERVICE_NAME"

info "Installing the 'matchday' admin command"
cat > /usr/local/bin/matchday <<CLI
#!/bin/sh
# List and delete Matchday games. Run 'matchday --help'.
[ "\$(id -u)" -eq 0 ] || exec sudo "\$0" "\$@"
exec runuser -u $APP_USER -- env MATCHDAY_DB=$DATA_DIR/matchday.db MATCHDAY_URL=https://$DOMAIN \\
  python3 -I $APP_DIR/app/admin.py "\$@"
CLI
chmod 0755 /usr/local/bin/matchday

info "Checking the app answers on 127.0.0.1:$APP_PORT"
for _ in $(seq 1 15); do
  if curl -fs -o /dev/null "http://127.0.0.1:$APP_PORT/"; then ok=1; break; fi
  sleep 1
done
[[ "${ok:-}" == 1 ]] || die "The app did not start. Check: journalctl -u $SERVICE_NAME -n 50"

install -d -m 0755 "$ACME_WEBROOT"
if find_covering_cert; then
  info "Certificate '$CERT_NAME' already covers $DOMAIN; installing the HTTPS site"
  SSL_OPTIONS="$(ssl_options)" install_nginx_site "$DEPLOY_DIR/templates/nginx-https.conf"
  info "Done. Matchday is live at https://$DOMAIN"
else
  info "No certificate covers $DOMAIN yet; enabling the challenge-only port 80 block"
  install_nginx_site "$DEPLOY_DIR/templates/nginx-acme.conf"
  info "App installed and running. Next step, once DNS for $DOMAIN points here:"
  echo "    sudo $DEPLOY_DIR/setup-ssl.sh"
fi
