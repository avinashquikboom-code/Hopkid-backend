#!/usr/bin/env bash
# ============================================================================
# HopKid HRM admin panel — redeploy ONLY the hopkid_hrm_admin container.
# Called by the hopkid_hrm repo's CI. No database, no env file.
#
# Usage on the server:  cd /var/www/hopkid && ./hrm_admin.sh
# ============================================================================
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./_lib.sh
source "${SCRIPT_DIR}/_lib.sh"

[[ -n "${HRM_ADMIN_DOMAIN:-}" ]] || die "config.sh has no HRM admin lines yet. Run ./setup_hrm_admin.sh first (see README)"
require_real_tag "${HRM_ADMIN_IMAGE_TAG}" "HRM admin"

ecr_login
pull_image "${HRM_ADMIN_IMAGE}"
# The name lives only in config.sh, so the nginx site is written from a template.
sed -e "s|__DOMAIN__|${HRM_ADMIN_DOMAIN}|" -e "s|__PORT__|${HRM_ADMIN_HOST_PORT}|" \
  "${SCRIPT_DIR}/nginx/hrm_admin.conf.template" > "${SCRIPT_DIR}/nginx/${HRM_ADMIN_DOMAIN}.conf"
install_vhost "${HRM_ADMIN_DOMAIN}"
run_static_container "${HRM_ADMIN_CONTAINER}" "${HRM_ADMIN_IMAGE}" "${HRM_ADMIN_HOST_PORT}" "${HRM_ADMIN_MEMORY}" "${HRM_ADMIN_CPUS}"

log "Pruning dangling images"
docker image prune -f >/dev/null || true

log "HRM admin deploy complete. Image: ${HRM_ADMIN_IMAGE}"
