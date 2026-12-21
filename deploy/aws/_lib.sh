#!/usr/bin/env bash
# ============================================================================
# HopKid — shared shell helpers, sourced by the other *.sh scripts.
# ============================================================================
set -euo pipefail

# Resolve this directory regardless of where the script is invoked from.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# shellcheck source=./config.sh
source "${SCRIPT_DIR}/config.sh"

# RDS presents a certificate from Amazon's own CA, which Node does not trust by default.
# The database URLs use sslmode=verify-full, so every container that talks to RDS mounts
# this public bundle: https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
RDS_CA_BUNDLE="${DEPLOY_DIR}/certs/rds-global-bundle.pem"
require_rds_ca_bundle() {
  [[ -s "${RDS_CA_BUNDLE}" ]] || die "RDS CA bundle missing: ${RDS_CA_BUNDLE} (see README)"
}

log()  { printf '\033[1;34m[hopkid]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[hopkid] WARN:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[hopkid] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

# ---- ECR ----------------------------------------------------------------------
ecr_login() {
  command -v aws >/dev/null 2>&1 || die "aws CLI not found on server"
  log "Logging in to ECR: ${ECR_REGISTRY}"
  aws ecr get-login-password --region "${AWS_REGION}" \
    | docker login --username AWS --password-stdin "${ECR_REGISTRY}"
}

pull_image() {
  local image="$1"
  log "Pulling image: ${image}"
  docker pull "${image}"
}

# Refuse to start from an image tag that CI has not produced yet.
require_real_tag() {
  local tag="$1" what="$2"
  [[ "${tag}" != "none" && -n "${tag}" ]] \
    || die "no ${what} image yet (tag is '${tag}'). Run that repo's CI once; it pins the tag in config.sh"
}

# ---- Docker -------------------------------------------------------------------
ensure_network() {
  if ! docker network inspect "${DOCKER_NETWORK}" >/dev/null 2>&1; then
    log "Creating docker network: ${DOCKER_NETWORK}"
    docker network create "${DOCKER_NETWORK}"
  fi
}

remove_container() {
  local name="$1"
  if docker ps -a --format '{{.Names}}' | grep -qx "${name}"; then
    log "Removing existing container: ${name}"
    docker rm -f "${name}" >/dev/null
  fi
}

# Wait until a container reports healthy (or running, if it has no health check).
# Prints only status and logs, never environment values.
wait_healthy() {
  local name="$1" max="${2:-90}" i=0 st
  while (( i < max )); do
    st="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${name}" 2>/dev/null || echo missing)"
    case "${st}" in
      healthy|running) log "${name}: ${st}"; return 0 ;;
      unhealthy|exited|dead|missing) docker logs --tail 40 "${name}" 2>&1 || true; die "${name} is ${st}" ;;
    esac
    sleep 3; i=$(( i + 3 ))
  done
  docker logs --tail 40 "${name}" 2>&1 || true
  die "${name} not healthy after ${max}s"
}

# Static Vite build behind nginx-unprivileged. No env file, no secrets:
# the API URL was baked into the bundle at image build time by CI.
run_static_container() {
  local name="$1" image="$2" host_port="$3" mem="$4" cpus="$5"
  ensure_network
  remove_container "${name}"
  log "Starting ${name} (mem=${mem}, no swap, cpus=${cpus}) on 127.0.0.1:${host_port}"
  docker run -d \
    --name "${name}" \
    --network "${DOCKER_NETWORK}" \
    --restart unless-stopped \
    --memory "${mem}" \
    --memory-swap "${mem}" \
    --oom-score-adj "${STATIC_OOM_SCORE_ADJ}" \
    --pids-limit "${STATIC_PIDS_LIMIT}" \
    --cpus "${cpus}" \
    --log-driver json-file --log-opt max-size=10m --log-opt max-file=3 \
    --health-cmd "wget -q -O /dev/null http://127.0.0.1:${STATIC_CONTAINER_PORT}/ || exit 1" \
    --health-interval 30s --health-timeout 5s --health-retries 3 --health-start-period 10s \
    -p "127.0.0.1:${host_port}:${STATIC_CONTAINER_PORT}" \
    "${image}"
  wait_healthy "${name}" 60
}

# ---- Env file -----------------------------------------------------------------
require_env_file() {
  [[ -f "${ENV_FILE}" ]] || die "env file not found: ${ENV_FILE} (run the one-off server setup first)"
}

# Every named key must be present and non-empty. Values are never printed.
require_env_values() {
  local key
  for key in "$@"; do
    grep -Eq "^${key}=.+" "${ENV_FILE}" || die "${key} is empty or missing in ${ENV_FILE}"
  done
}

# ---- nginx --------------------------------------------------------------------
# Install or refresh the nginx site for one domain (nginx/<domain>.conf), unless
# certbot has already added a TLS server block to it.
install_vhost() {
  local domain="$1"
  local avail="/etc/nginx/sites-available/${domain}.conf"
  local enabled="/etc/nginx/sites-enabled/${domain}.conf"

  if [[ -f "${avail}" ]] && sudo grep -q "listen 443" "${avail}"; then
    log "TLS site detected for ${domain}. Leaving the certbot-managed config in place."
    sudo nginx -t
    sudo systemctl reload nginx
    return 0
  fi

  local src="${SCRIPT_DIR}/nginx/${domain}.conf"
  if [[ ! -f "${src}" ]]; then
    warn "vhost ${src} not found. Skipping."
    return 0
  fi

  log "Installing nginx site -> ${avail}"
  sudo cp "${src}" "${avail}"
  sudo ln -sfn "${avail}" "${enabled}"
  # A broken file in sites-enabled would block reloads for every other live site,
  # so remove this site's link again if the test fails.
  if ! sudo nginx -t; then
    sudo rm -f "${enabled}"
    die "nginx config test failed for ${domain}. Its link was removed; other sites untouched."
  fi
  sudo systemctl reload nginx
  warn "HTTPS not enabled yet for ${domain}. Run ./setup_domain.sh once DNS points here."
}
