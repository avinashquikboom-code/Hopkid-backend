#!/usr/bin/env bash
# ============================================================================
# HopKid — deployment settings for the shared QuikBoom server.
#   API (hopkid-backend), storefront (hopkid-ecom-site),
#   ecom admin (hopkid-ecom-admin-panel), CRM admin (hopkid-crm-admin-panel),
#   HRM admin (hopkid_hrm, folder admin/).
#
# Single source of truth for NON-secret settings. Secrets live in .env next to
# this file. This folder is copied to /var/www/hopkid by hand once. CI only
# rewrites the pinned lines (ECR_REGISTRY and the *_IMAGE_TAG lines).
# ============================================================================
set -euo pipefail

# ---- ECR ----------------------------------------------------------------------
# Pinned by CI. Do not edit the tags by hand.
export ECR_REGISTRY="211107604014.dkr.ecr.ap-south-1.amazonaws.com"
export AWS_REGION="${AWS_REGION:-ap-south-1}"

# ---- Images -------------------------------------------------------------------
export API_ECR_REPOSITORY="hopkid-backend"
export API_IMAGE_TAG="none"
export API_IMAGE="${ECR_REGISTRY}/${API_ECR_REPOSITORY}:${API_IMAGE_TAG}"

export ECOM_SITE_ECR_REPOSITORY="hopkid-ecom-site"
export ECOM_SITE_IMAGE_TAG="none"
export ECOM_SITE_IMAGE="${ECR_REGISTRY}/${ECOM_SITE_ECR_REPOSITORY}:${ECOM_SITE_IMAGE_TAG}"

export ECOM_ADMIN_ECR_REPOSITORY="hopkid-ecom-admin"
export ECOM_ADMIN_IMAGE_TAG="none"
export ECOM_ADMIN_IMAGE="${ECR_REGISTRY}/${ECOM_ADMIN_ECR_REPOSITORY}:${ECOM_ADMIN_IMAGE_TAG}"

export CRM_ADMIN_ECR_REPOSITORY="hopkid-crm-admin"
export CRM_ADMIN_IMAGE_TAG="none"
export CRM_ADMIN_IMAGE="${ECR_REGISTRY}/${CRM_ADMIN_ECR_REPOSITORY}:${CRM_ADMIN_IMAGE_TAG}"

# ---- Paths --------------------------------------------------------------------
export DEPLOY_DIR="${DEPLOY_DIR:-/var/www/hopkid}"
export ENV_FILE="${DEPLOY_DIR}/.env"

# ---- Domains (temporary: owner's domain until HopKid's own is bought) ----------
export ECOM_SITE_DOMAIN="hopkid.hariharibol.com"
export ECOM_ADMIN_DOMAIN="admin.hopkid.hariharibol.com"
export CRM_ADMIN_DOMAIN="crm.hopkid.hariharibol.com"
export API_DOMAIN="api.hopkid.hariharibol.com"
# Reuse the registered certbot account (this server has two; certbot would otherwise ask).
export CERTBOT_ACCOUNT="${CERTBOT_ACCOUNT:-dfa9553d2c0a056bdbe52585fdadf8bd}"
export CERTBOT_EMAIL="${CERTBOT_EMAIL:-}"

# ---- Docker network -----------------------------------------------------------
export DOCKER_NETWORK="hopkid_net"

# ---- Memory guard (every container) -------------------------------------------
#   *_MEMORY = *_MEMORY_SWAP: no swap, so a container cannot push the host into swap-thrash.
#   *_NODE_HEAP_MB below the cap, so Node garbage-collects before it is OOM-killed.
#   *_OOM_SCORE_ADJ: if the host runs out of RAM, these containers die before nginx or sshd.

# ---- API (hopkid_backend) -----------------------------------------------------
export API_CONTAINER="hopkid_backend"
export API_CONTAINER_PORT="5000"        # matches Dockerfile.deploy EXPOSE and PORT
export API_HOST_PORT="8131"             # nginx -> 127.0.0.1:8131
export API_MEMORY="256m"
export API_MEMORY_SWAP="256m"
export API_MEMORY_RESERVATION="128m"
export API_NODE_HEAP_MB="192"
export API_OOM_SCORE_ADJ="500"
export API_PIDS_LIMIT="256"
export API_CPUS="0.75"
export BACKEND_HEALTH_PATH="/api/v1/health"

# ---- Static front ends (nginx-unprivileged, listens on 8080) ----------------------
export STATIC_CONTAINER_PORT="8080"
export STATIC_OOM_SCORE_ADJ="500"
export STATIC_PIDS_LIMIT="64"

# ---- Storefront (hopkid_ecom_site) --------------------------------------------
export ECOM_SITE_CONTAINER="hopkid_ecom_site"
export ECOM_SITE_HOST_PORT="8132"       # nginx -> 127.0.0.1:8132
export ECOM_SITE_MEMORY="64m"
export ECOM_SITE_CPUS="0.25"

# ---- Ecom admin (hopkid_ecom_admin) -------------------------------------------
export ECOM_ADMIN_CONTAINER="hopkid_ecom_admin"
export ECOM_ADMIN_HOST_PORT="8133"      # nginx -> 127.0.0.1:8133
export ECOM_ADMIN_MEMORY="64m"
export ECOM_ADMIN_CPUS="0.25"

# ---- CRM admin (hopkid_crm_admin) ---------------------------------------------
export CRM_ADMIN_CONTAINER="hopkid_crm_admin"
export CRM_ADMIN_HOST_PORT="8134"       # nginx -> 127.0.0.1:8134
export CRM_ADMIN_MEMORY="64m"
export CRM_ADMIN_CPUS="0.25"

# ---- Runtime (non-secret) -----------------------------------------------------
export NODE_ENV="production"

# >>> HRM admin (hopkid_hrm_admin) >>>
# setup_hrm_admin.sh adds this block to the server's config.sh. Keep the two marker lines.
# HRM_ADMIN_DOMAIN is the only place that holds the panel's public name.
export HRM_ADMIN_DOMAIN="hrm.hopkid.hariharibol.com"
export HRM_ADMIN_ECR_REPOSITORY="hopkid-hrm-admin"
export HRM_ADMIN_IMAGE_TAG="none"
export HRM_ADMIN_IMAGE="${ECR_REGISTRY}/${HRM_ADMIN_ECR_REPOSITORY}:${HRM_ADMIN_IMAGE_TAG}"
export HRM_ADMIN_CONTAINER="hopkid_hrm_admin"
export HRM_ADMIN_HOST_PORT="8135"       # nginx -> 127.0.0.1:8135
export HRM_ADMIN_MEMORY="64m"
export HRM_ADMIN_CPUS="0.25"
# <<< HRM admin <<<
