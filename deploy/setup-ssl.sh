#!/usr/bin/env bash
# Get a certificate for DOMAIN (football.snark.ie), then switch nginx over to the HTTPS site.
#
#   sudo ./deploy/setup-ssl.sh                    # add DOMAIN to the certificate that includes snark.ie
#   sudo ./deploy/setup-ssl.sh --cert-name NAME   # add DOMAIN to a specific certbot certificate
#   sudo ./deploy/setup-ssl.sh --separate         # give DOMAIN its own certificate instead
#   add --dry-run to any of these to test against Let's Encrypt staging and change nothing
#
# When expanding a shared certificate it keeps every name already on it and reuses the method it
# was issued with (nginx or webroot), so renewals of the other names keep working as before.
# It always does a staging dry run before the real request.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

DRY_ONLY=0 SEPARATE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_ONLY=1 ;;
    --separate) SEPARATE=1 ;;
    --cert-name) [[ -n "${2:-}" ]] || die "--cert-name needs a value"; CERT_NAME="$2"; shift ;;
    --cert-name=*) CERT_NAME="${1#*=}" ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
  shift
done

require_root
command -v certbot >/dev/null || die "certbot is not installed (apt install certbot python3-certbot-nginx)."
[[ -f /etc/nginx/sites-enabled/$DOMAIN.conf ]] || die "Run install.sh first so nginx answers for $DOMAIN."

if [[ $SEPARATE == 1 ]]; then
  CERT_NAME="$DOMAIN"
  if cert_covers_domain; then
    info "Certificate '$CERT_NAME' already exists; skipping the request."
  else
    ARGS=(certonly --non-interactive --cert-name "$CERT_NAME" --key-type ecdsa
          --webroot -w "$ACME_WEBROOT" -d "$DOMAIN")
  fi
else
  find_cert
  if cert_covers_domain; then
    info "Certificate '$CERT_NAME' already covers $DOMAIN; skipping the request."
  else
    RENEWAL_CONF="/etc/letsencrypt/renewal/$CERT_NAME.conf"
    [[ -f "$RENEWAL_CONF" ]] || die "Missing $RENEWAL_CONF"

    mapfile -t DOMAINS < <(cert_names "$(cert_dir)/cert.pem")
    [[ ${#DOMAINS[@]} -gt 0 ]] || die "Couldn't read the names on '$CERT_NAME'."
    info "Certificate '$CERT_NAME' currently covers: ${DOMAINS[*]}"

    AUTH="$(sed -n 's/^[[:space:]]*authenticator[[:space:]]*=[[:space:]]*//p' "$RENEWAL_CONF" | head -n1)"
    info "It was issued with the '${AUTH:-unknown}' method"

    ARGS=(certonly --non-interactive --cert-name "$CERT_NAME" --expand)
    case "$AUTH" in
      nginx)
        ARGS+=(--nginx)
        for d in "${DOMAINS[@]}" "$DOMAIN"; do ARGS+=(-d "$d"); done
        ;;
      webroot)
        # Keep each existing name on its own webroot (from [[webroot_map]]); add ours.
        ARGS+=(--webroot)
        default_root="$(sed -n 's/^[[:space:]]*webroot_path[[:space:]]*=[[:space:]]*//p' "$RENEWAL_CONF" | head -n1 | cut -d, -f1)"
        for d in "${DOMAINS[@]}"; do
          root="$(awk -v d="$d" '/^\[\[webroot_map\]\]/{m=1;next} /^\[/{m=0} m{split($0,a,"=");k=a[1];gsub(/[ \t]/,"",k);if(k==d){v=a[2];gsub(/^[ \t]+|[ \t]+$/,"",v);print v;exit}}' "$RENEWAL_CONF")"
          root="${root:-$default_root}"
          [[ -n "$root" ]] || die "No webroot found for $d in $RENEWAL_CONF"
          ARGS+=(-w "$root" -d "$d")
        done
        ARGS+=(-w "$ACME_WEBROOT" -d "$DOMAIN")
        ;;
      *)
        die "'$CERT_NAME' uses the '${AUTH:-unknown}' method, which this script doesn't handle.
Either add the name by hand with that method, e.g.:
    certbot certonly --cert-name $CERT_NAME --expand $(printf -- '-d %s ' "${DOMAINS[@]}")-d $DOMAIN
or give $DOMAIN its own certificate:  sudo $0 --separate"
        ;;
    esac
  fi
fi

if [[ -n "${ARGS[*]:-}" ]]; then
  info "Dry run against Let's Encrypt staging"
  certbot "${ARGS[@]}" --dry-run
  if [[ $DRY_ONLY == 1 ]]; then info "Dry run passed. Nothing was changed."; exit 0; fi

  info "Requesting the certificate"
  certbot "${ARGS[@]}"
  cert_covers_domain || die "certbot finished but $DOMAIN is still not on '$CERT_NAME'."
fi

if [[ $DRY_ONLY == 1 ]]; then info "Dry run: not changing nginx."; exit 0; fi

info "Making sure nginx reloads after each renewal"
install -d /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh <<'HOOK'
#!/bin/sh
systemctl reload nginx
HOOK
chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh

info "Installing the HTTPS site for $DOMAIN (certificate '$CERT_NAME')"
SSL_OPTIONS="$(ssl_options)" install_nginx_site "$DEPLOY_DIR/templates/nginx-https.conf"
info "Done. Matchday is live at https://$DOMAIN"
