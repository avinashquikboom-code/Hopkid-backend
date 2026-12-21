#!/usr/bin/env bash
# ============================================================================
# HopKid CRM admin panel — redeploy ONLY the hopkid_crm_admin container.
# Called by the hopkid-crm-admin-panel repo's CI. No database, no env file.
#
# Usage on the server:  cd /var/www/hopkid && ./crm_admin.sh
# ============================================================================
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./_lib.sh
source "${SCRIPT_DIR}/_lib.sh"

require_real_tag "${CRM_ADMIN_IMAGE_TAG}" "CRM admin"

ecr_login
pull_image "${CRM_ADMIN_IMAGE}"
install_vhost "${CRM_ADMIN_DOMAIN}"
run_static_container "${CRM_ADMIN_CONTAINER}" "${CRM_ADMIN_IMAGE}" "${CRM_ADMIN_HOST_PORT}" "${CRM_ADMIN_MEMORY}" "${CRM_ADMIN_CPUS}"

log "Pruning dangling images"
docker image prune -f >/dev/null || true

log "CRM admin deploy complete. Image: ${CRM_ADMIN_IMAGE}"
