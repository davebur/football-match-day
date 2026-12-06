# shellcheck shell=bash
# Shared helpers for install.sh and setup-ssl.sh (sourced, not run directly).
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(dirname "$DEPLOY_DIR")"
# shellcheck source=config.env
source "$DEPLOY_DIR/config.env"

info() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

require_root() { [[ $EUID -eq 0 ]] || die "Run this as root (sudo $0)."; }

# HTTP/2: nginx 1.25.1+ wants a separate "http2 on;" (the "listen ... http2" form is deprecated
# there); older nginx only understands the listen parameter.
nginx_version() { nginx -v 2>&1 | sed -n 's|.*nginx/\([0-9][0-9.]*\).*|\1|p'; }
http2_settings() {
  local v; v="$(nginx_version)"
  if [[ -n "$v" && "$(printf '%s\n1.25.1\n' "$v" | sort -V | head -n1)" == "1.25.1" ]]; then
    LISTEN_HTTP2=""; HTTP2_DIRECTIVE="    http2 on;"
  else
    LISTEN_HTTP2=" http2"; HTTP2_DIRECTIVE=""
  fi
}

# render TEMPLATE DEST: fill @VAR@ placeholders from config.env (and SSL_OPTIONS).
render() {
  local src="$1" dest="$2" tmp
  tmp="$(mktemp)"
  http2_settings
  sed -e "s|@DOMAIN@|$DOMAIN|g" \
      -e "s|@CERT_NAME@|$CERT_NAME|g" \
      -e "s|@APP_USER@|$APP_USER|g" \
      -e "s|@APP_DIR@|$APP_DIR|g" \
      -e "s|@DATA_DIR@|$DATA_DIR|g" \
      -e "s|@APP_PORT@|$APP_PORT|g" \
      -e "s|@ACME_WEBROOT@|$ACME_WEBROOT|g" \
      -e "s|@LISTEN_HTTP2@|$LISTEN_HTTP2|g" \
      "$src" > "$tmp"
  # SSL_OPTIONS may span lines, so substitute it separately.
  python3 - "$tmp" "${SSL_OPTIONS:-}" "$HTTP2_DIRECTIVE" <<'PY'
import sys
path, opts = sys.argv[1], sys.argv[2]
text = open(path).read().replace("@SSL_OPTIONS@", opts)
http2 = sys.argv[3]
text = text.replace("@HTTP2_DIRECTIVE@\n", http2 + "\n" if http2 else "")
open(path, "w").write(text)
PY
  install -m 0644 "$tmp" "$dest"
  rm -f "$tmp"
}

NGINX_SITE="/etc/nginx/sites-available/$DOMAIN.conf"
NGINX_LINK="/etc/nginx/sites-enabled/$DOMAIN.conf"

# Install an nginx site file, test the full config, and roll back if the test fails.
install_nginx_site() {
  local template="$1" backup=""
  [[ -f "$NGINX_SITE" ]] && backup="$(mktemp)" && cp "$NGINX_SITE" "$backup"
  render "$template" "$NGINX_SITE"
  ln -sf "$NGINX_SITE" "$NGINX_LINK"
  if ! nginx -t; then
    warn "nginx config test failed; restoring the previous $DOMAIN site."
    if [[ -n "$backup" ]]; then cp "$backup" "$NGINX_SITE"; else rm -f "$NGINX_SITE" "$NGINX_LINK"; fi
    die "nginx -t failed. Nothing was reloaded."
  fi
  [[ -n "$backup" ]] && rm -f "$backup"
  systemctl reload nginx
}

LE_LIVE=/etc/letsencrypt/live
cert_dir() { echo "$LE_LIVE/$CERT_NAME"; }

# Names on a certificate file, one per line.
cert_names() {
  openssl x509 -in "$1" -noout -ext subjectAltName 2>/dev/null \
    | grep -o 'DNS:[^,]*' | sed 's/^DNS://' | tr -d ' '
}

# names_cover NAME < list: true if NAME is in the list directly or through a wildcard.
names_cover() {
  local want="$1" parent="*.${1#*.}" n
  while read -r n; do
    [[ "$n" == "$want" || "$n" == "$parent" ]] && return 0
  done
  return 1
}

# True if the chosen certificate already covers DOMAIN (directly or via *.snark.ie).
cert_covers_domain() {
  local pem; pem="$(cert_dir)/cert.pem"
  [[ -n "${CERT_NAME:-}" && -f "$pem" ]] || return 1
  cert_names "$pem" | names_cover "$DOMAIN"
}

# Set CERT_NAME to any certificate that already covers DOMAIN. Never fails the script.
find_covering_cert() {
  local pem
  for pem in "$LE_LIVE"/*/cert.pem; do
    [[ -f "$pem" ]] || continue
    if cert_names "$pem" | names_cover "$DOMAIN"; then
      CERT_NAME="$(basename "$(dirname "$pem")")"; return 0
    fi
  done
  return 1
}

# Work out which certbot certificate to use and set CERT_NAME.
# The folder under /etc/letsencrypt/live is often not just "snark.ie" (snark.ie-0001,
# www.snark.ie, ...), so look for the certificate whose names include CERT_DOMAIN.
# An explicit CERT_NAME (--cert-name or config.env) wins.
find_cert() {
  if [[ -n "${CERT_NAME:-}" ]]; then
    [[ -f "$(cert_dir)/cert.pem" ]] || die "No certbot certificate called '$CERT_NAME' in $LE_LIVE.
Run 'sudo certbot certificates' to see the names, then pass one with --cert-name NAME."
    return
  fi

  local pem name covering=() matching=()
  for pem in "$LE_LIVE"/*/cert.pem; do
    [[ -f "$pem" ]] || continue
    name="$(basename "$(dirname "$pem")")"
    if cert_names "$pem" | names_cover "$DOMAIN"; then covering+=("$name")
    elif cert_names "$pem" | names_cover "$CERT_DOMAIN"; then matching+=("$name"); fi
  done

  if [[ ${#covering[@]} -ge 1 ]]; then CERT_NAME="${covering[0]}"
  elif [[ ${#matching[@]} -eq 1 ]]; then CERT_NAME="${matching[0]}"
  elif [[ ${#matching[@]} -gt 1 ]]; then
    die "Several certificates include $CERT_DOMAIN: ${matching[*]}
Pick one with --cert-name NAME (see 'sudo certbot certificates')."
  else
    local hint=""
    compgen -G "/root/.acme.sh/*$CERT_DOMAIN*" >/dev/null 2>&1 || compgen -G "/home/*/.acme.sh/*$CERT_DOMAIN*" >/dev/null 2>&1 \
      && hint=$'\n'"It looks like $CERT_DOMAIN is managed by acme.sh, not certbot. This script only handles certbot."
    die "Couldn't find a certbot certificate that includes $CERT_DOMAIN in $LE_LIVE.${hint}
Run 'sudo certbot certificates' and pass the right one with --cert-name NAME."
  fi
  info "Using certificate '$CERT_NAME'"
}

# Reuse certbot's recommended TLS settings when they're on the server.
ssl_options() {
  local out=""
  [[ -f /etc/letsencrypt/options-ssl-nginx.conf ]] && out+="    include /etc/letsencrypt/options-ssl-nginx.conf;"$'\n'
  [[ -f /etc/letsencrypt/ssl-dhparams.pem ]] && out+="    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;"$'\n'
  printf '%s' "$out"
}
