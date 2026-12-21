#!/usr/bin/env bash
# ============================================================================
# HopKid storefront — redeploy ONLY the hopkid_ecom_site container.
# Called by the hopkid-ecom-site repo's CI. No database, no env file.
#
# Usage on the server:  cd /var/www/hopkid && ./ecom_site.sh
# ============================================================================
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./_lib.sh
source "${SCRIPT_DIR}/_lib.sh"

require_real_tag "${ECOM_SITE_IMAGE_TAG}" "storefront"

ecr_login
pull_image "${ECOM_SITE_IMAGE}"
install_vhost "${ECOM_SITE_DOMAIN}"
run_static_container "${ECOM_SITE_CONTAINER}" "${ECOM_SITE_IMAGE}" "${ECOM_SITE_HOST_PORT}" "${ECOM_SITE_MEMORY}" "${ECOM_SITE_CPUS}"

log "Pruning dangling images"
docker image prune -f >/dev/null || true

log "Storefront deploy complete. Image: ${ECOM_SITE_IMAGE}"
