#!/usr/bin/env bash
# ============================================================================
# HopKid HRM admin — prepare the server ONCE, before the first deploy.
#   1. Checks that no other product on this server uses the panel's port.
#   2. Adds the HRM admin's lines to the live config.sh. All other lines stay as they are.
#   3. Adds the panel's address to CORS_ORIGIN in .env. No value is printed.
# It starts and restarts nothing. Running it again changes nothing that is already there.
#
# The lines come from the repo's config.sh, sent to this script (see README):
#   sed -n '/^# >>> HRM admin/,/^# <<< HRM admin/p' config.sh | ssh <server> 'cd /var/www/hopkid && ./setup_hrm_admin.sh'
# ============================================================================
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./_lib.sh
source "${SCRIPT_DIR}/_lib.sh"
CONFIG="${SCRIPT_DIR}/config.sh"

require_env_file
[[ -w "${CONFIG}" ]] || die "cannot write ${CONFIG}"
[[ -r "${ENV_FILE}" && -w "${ENV_FILE}" ]] || die "cannot read and write ${ENV_FILE}"
[[ "$(grep -c '^CORS_ORIGIN=.' "${ENV_FILE}")" == 1 ]] || die "${ENV_FILE} needs exactly one CORS_ORIGIN line with a value"

# Who has this port: a listener, a container (stopped ones too) or an nginx site.
port_users() {
  local port="$1"
  ss -ltnH "sport = :${port}"
  docker ps -aq | xargs -r docker inspect -f '{{.Name}} {{json .HostConfig.PortBindings}}' \
    | grep "\"HostPort\":\"${port}\"" | cut -d' ' -f1 || true
  grep -rlE "(127\.0\.0\.1|localhost):${port}([^0-9]|$)" /etc/nginx/sites-available /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null || true
}

if grep -q '^export HRM_ADMIN_' "${CONFIG}"; then
  log "config.sh already has the HRM admin lines. Left as they are."
else
  [[ -t 0 ]] && die "no lines given. Send them from the repo's config.sh as the README shows"
  block="$(cat)"
  [[ "$(head -n 1 <<<"${block}")" == "# >>> HRM admin"* && "$(tail -n 1 <<<"${block}")" == "# <<< HRM admin"* ]] \
    || die "the text given is not the HRM admin block of the repo's config.sh"
  # Comments and HRM_ADMIN_* settings only, so nothing else in config.sh can be redefined.
  if grep -qvE '^(#.*|export HRM_ADMIN_[A-Z_]+="[^"`(]*"[[:space:]]*(#.*)?)$' <<<"${block}"; then
    die "the text given has lines that are not HRM_ADMIN_* settings"
  fi
  port="$(sed -n 's/^export HRM_ADMIN_HOST_PORT="\([0-9]*\)".*/\1/p' <<<"${block}")"
  [[ -n "${port}" ]] || die "the block has no HRM_ADMIN_HOST_PORT"
  used="$(port_users "${port}")"
  [[ -z "${used}" ]] || die "port ${port} is already used on this server. Nothing was changed. Pick a free HRM_ADMIN_HOST_PORT in the repo's config.sh and run this again. Used by:
${used}"
  log "Port ${port} is free"

  cp -p "${CONFIG}" "${CONFIG}.before-hrm"
  printf '\n%s\n' "${block}" >> "${CONFIG}"
  # shellcheck source=./config.sh
  if ! (source "${CONFIG}" && [[ -n "${HRM_ADMIN_DOMAIN}" && -n "${HRM_ADMIN_IMAGE}" ]]); then
    cat "${CONFIG}.before-hrm" > "${CONFIG}"
    die "config.sh did not load with the new lines. It was put back as it was"
  fi
  log "Added the HRM admin lines to config.sh (the old file is config.sh.before-hrm)"
fi

# shellcheck source=./config.sh
source "${CONFIG}"
origin="https://${HRM_ADMIN_DOMAIN}"
origins="$(sed -n 's/^CORS_ORIGIN=//p' "${ENV_FILE}" | tr -d '[:space:]')"
if [[ "${origins}" == "*" || ",${origins}," == *",${origin},"* ]]; then
  log "CORS_ORIGIN already allows ${origin}"
else
  sed -i "s|^CORS_ORIGIN=.*|CORS_ORIGIN=${origins%,},${origin}|" "${ENV_FILE}"
  log "Added ${origin} to CORS_ORIGIN. The API allows it after ./start_backend.sh"
fi
log "Ready for the first deploy of the HRM admin."
