#!/usr/bin/env bash
# ============================================================================
# HopKid — enable HTTPS (Let's Encrypt) for all names on ONE certificate:
#   hopkid.hariharibol.com, admin.hopkid.hariharibol.com,
#   crm.hopkid.hariharibol.com, api.hopkid.hariharibol.com,
#   and HRM_ADMIN_DOMAIN once config.sh has the HRM admin's lines.
# Run it after a deploy has installed the nginx sites, and again when a name is added:
# certbot then replaces the certificate by one that covers the new list.
#
#   ./setup_domain.sh              stop if any name does not point here yet
#   ./setup_domain.sh --wait [min] wait (default 4320 min) until all names point here
#   ./setup_domain.sh --dry-run    validate the names with Let's Encrypt STAGING; issues nothing
#
# DNS is checked against two public resolvers first, so a half-done DNS change
# does not burn Let's Encrypt rate limits.
# ============================================================================
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./_lib.sh
source "${SCRIPT_DIR}/_lib.sh"

SUDO=""
if [[ "${EUID}" -ne 0 ]]; then SUDO="sudo"; fi

WAIT_MIN=0
DRY_RUN=0
case "${1:-}" in
  --wait)    WAIT_MIN="${2:-4320}" ;;
  --dry-run) DRY_RUN=1 ;;
esac

NAMES=("${ECOM_SITE_DOMAIN}" "${ECOM_ADMIN_DOMAIN}" "${CRM_ADMIN_DOMAIN}" "${API_DOMAIN}")
if [[ -n "${HRM_ADMIN_DOMAIN:-}" ]]; then NAMES+=("${HRM_ADMIN_DOMAIN}"); fi
DOMAIN_ARGS=()
for n in "${NAMES[@]}"; do DOMAIN_ARGS+=(-d "${n}"); done
log "Configuring HTTPS for: ${NAMES[*]}"

MY_IP="$(curl -fsS -m 8 https://checkip.amazonaws.com | tr -d '[:space:]')" \
  || die "cannot determine this server's public IP"

# 0 when every name resolves to this server on both resolvers. Pass "loud" to print each miss.
check_dns() {
  local mode="${1:-quiet}" bad=0 n r got
  for n in "${NAMES[@]}"; do
    for r in 1.1.1.1 8.8.8.8; do
      got="$(dig +short "${n}" A "@${r}" +time=3 +tries=1 | tr '\n' ' ')"
      if [[ " ${got} " != *" ${MY_IP} "* ]]; then
        [[ "${mode}" == "loud" ]] && warn "DNS NOT pointing here: ${n} -> ${got:-<nothing>} via ${r} (this server is ${MY_IP})"
        bad=1
      fi
    done
  done
  return "${bad}"
}

if [[ "${WAIT_MIN}" -gt 0 ]]; then
  log "Waiting up to ${WAIT_MIN} min for the names to point at ${MY_IP} (checking every 30 s)"
  deadline=$(( $(date +%s) + WAIT_MIN * 60 ))
  tick=0
  until check_dns quiet; do
    (( $(date +%s) < deadline )) || die "gave up: DNS still does not point at ${MY_IP}"
    if (( tick % 20 == 0 )); then log "still waiting for DNS ($(date -u +%H:%M:%SZ))"; fi
    tick=$(( tick + 1 ))
    sleep 30
  done
  log "DNS now points here. Issuing the certificate."
else
  check_dns loud || die "fix the DNS records above (A -> ${MY_IP}), wait for propagation, then re-run (or use --wait)"
  for n in "${NAMES[@]}"; do log "DNS ok: ${n} -> ${MY_IP}"; done
fi

if ! command -v certbot >/dev/null 2>&1; then
  log "Installing certbot"
  $SUDO apt-get update -y
  $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y certbot python3-certbot-nginx dnsutils
fi

ACCOUNT_ARGS=(--account "${CERTBOT_ACCOUNT}")
[[ -n "${CERTBOT_EMAIL}" ]] && ACCOUNT_ARGS+=(-m "${CERTBOT_EMAIL}")

if [[ "${DRY_RUN}" == 1 ]]; then
  # `certbot --nginx --dry-run` is not supported; certonly validates the same names without touching nginx.
  $SUDO certbot certonly --nginx --dry-run \
    --cert-name "${ECOM_SITE_DOMAIN}" "${DOMAIN_ARGS[@]}" \
    --non-interactive --agree-tos "${ACCOUNT_ARGS[@]}"
  log "Dry run passed. Nothing was issued."
  exit 0
fi

issue() {
  $SUDO certbot --nginx \
    --cert-name "${ECOM_SITE_DOMAIN}" "${DOMAIN_ARGS[@]}" \
    --renew-with-new-domains \
    --non-interactive --agree-tos --redirect \
    "${ACCOUNT_ARGS[@]}"
}

# In --wait mode retry a few times (the validators' resolver caches can lag ours).
attempts=1
[[ "${WAIT_MIN}" -gt 0 ]] && attempts=4
ok=0
for ((a = 1; a <= attempts; a++)); do
  if issue; then ok=1; break; fi
  warn "certbot attempt ${a}/${attempts} failed"
  (( a < attempts )) && sleep 90
done
[[ "${ok}" == 1 ]] || die "certbot failed. See /var/log/letsencrypt/letsencrypt.log"

$SUDO nginx -t
$SUDO systemctl reload nginx

# ---- Smoke test over real DNS and TLS --------------------------------------------
sleep 3
for n in "${NAMES[@]}"; do
  url="https://${n}/"
  if [[ "${n}" == "${API_DOMAIN}" ]]; then url="https://${n}/api/v1/health"; fi
  code="$(curl -s -o /dev/null -m 15 -w '%{http_code}' "${url}" || true)"
  log "smoke ${url} -> HTTP ${code}"
done

log "Done. Renewal is automatic (certbot systemd timer). Test with: sudo certbot renew --dry-run"
