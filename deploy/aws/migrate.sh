#!/usr/bin/env bash
# ============================================================================
# HopKid API — apply pending database migrations (prisma/*/migrations in the backend repo).
#
# backend.sh runs this on every deploy, before it replaces the live container, so a
# failed migration stops the deploy and the running API is left alone. It runs
# db/migrate.js in a one-off container from the pinned API image.
#
# Usage on the server:  cd /var/www/hopkid && ./migrate.sh            apply pending
#                       cd /var/www/hopkid && ./migrate.sh --status   list, change nothing
#
# First admins: secrets/crm_admin.env (mode 600) holds CRM_ADMIN_EMAIL, CRM_ADMIN_PASSWORD,
# ECOM_ADMIN_EMAIL and ECOM_ADMIN_PASSWORD. Each pair is used only while that panel has no users at all.
# ============================================================================
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./_lib.sh
source "${SCRIPT_DIR}/_lib.sh"

require_env_file
require_env_values DATABASE_URL CRM_DATABASE_URL
require_real_tag "${API_IMAGE_TAG}" "API"
require_rds_ca_bundle
ensure_network

CRM_ADMIN_ENV_FILE="${DEPLOY_DIR}/secrets/crm_admin.env"
admin_env=()
[[ -f "${CRM_ADMIN_ENV_FILE}" ]] && admin_env=(--env-file "${CRM_ADMIN_ENV_FILE}")

log "Running database migrations (${API_IMAGE_TAG:0:7})"
# Images built before the runner existed have no db/migrate.js: skip instead of failing,
# so rolling back to one of them still works.
docker run --rm \
  --name "${API_CONTAINER}_migrate" \
  --network "${DOCKER_NETWORK}" \
  --memory "${API_MEMORY}" \
  --memory-swap "${API_MEMORY_SWAP}" \
  --cpus "${API_CPUS}" \
  --env-file "${ENV_FILE}" \
  ${admin_env[@]+"${admin_env[@]}"} \
  -v "${RDS_CA_BUNDLE}:/etc/ssl/rds/global-bundle.pem:ro" \
  -e NODE_EXTRA_CA_CERTS=/etc/ssl/rds/global-bundle.pem \
  "${API_IMAGE}" \
  sh -c 'if [ -f db/migrate.js ]; then exec node db/migrate.js "$@"; else echo "[migrate] image has no db/migrate.js; nothing to run"; fi' \
  migrate "$@" </dev/null \
  || die "Database migration failed. The live container was not touched."
