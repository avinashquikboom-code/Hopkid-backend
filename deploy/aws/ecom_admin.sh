#!/usr/bin/env bash
# ============================================================================
# HopKid ecom admin panel — redeploy ONLY the hopkid_ecom_admin container.
# Called by the hopkid-ecom-admin-panel repo's CI. No database, no env file.
#
# Usage on the server:  cd /var/www/hopkid && ./ecom_admin.sh
# ============================================================================
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./_lib.sh
source "${SCRIPT_DIR}/_lib.sh"

require_real_tag "${ECOM_ADMIN_IMAGE_TAG}" "ecom admin"

ecr_login
pull_image "${ECOM_ADMIN_IMAGE}"
install_vhost "${ECOM_ADMIN_DOMAIN}"
run_static_container "${ECOM_ADMIN_CONTAINER}" "${ECOM_ADMIN_IMAGE}" "${ECOM_ADMIN_HOST_PORT}" "${ECOM_ADMIN_MEMORY}" "${ECOM_ADMIN_CPUS}"

log "Pruning dangling images"
docker image prune -f >/dev/null || true

log "Ecom admin deploy complete. Image: ${ECOM_ADMIN_IMAGE}"
