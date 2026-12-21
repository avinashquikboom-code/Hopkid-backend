# HopKid — server deploy toolkit

Scripts for `/var/www/hopkid` on the shared server (`GSRKHVK_QB_AWS_NEW_MUMBAI_SERVER`).
One folder, four containers, one `.env`. Used by all four HopKid repos. This folder lives in `hopkid-backend` only.

| Script | Repo that calls it | Container | Host port | Public name |
|---|---|---|---|---|
| `backend.sh` (uses `start_backend.sh`) | `hopkid-backend` | `hopkid_backend` | 8131 | api.hopkid.hariharibol.com |
| `ecom_site.sh` | `hopkid-ecom-site` | `hopkid_ecom_site` | 8132 | hopkid.hariharibol.com |
| `ecom_admin.sh` | `hopkid-ecom-admin-panel` | `hopkid_ecom_admin` | 8133 | admin.hopkid.hariharibol.com |
| `crm_admin.sh` | `hopkid-crm-admin-panel` | `hopkid_crm_admin` | 8134 | crm.hopkid.hariharibol.com |

Names are snake_case: stack `hopkid`, containers `hopkid_*`, network `hopkid_net`, databases `hopkid` and `hopkid_crm`, roles `hopkid_user` and `hopkid_crm_user`. Server folder: `/var/www/hopkid`.

## Files

- `config.sh`: non-secret settings. Pinned lines (`ECR_REGISTRY`, `*_IMAGE_TAG`) are rewritten by CI.
- `_lib.sh`: helpers (ECR login, network, health wait, nginx vhost install, static container runner).
- `.env` (mode 600, on the server only): secrets. Key names are in `.env.example`.
- `nginx/<domain>.conf`: HTTP vhosts. certbot adds TLS.
- `setup_domain.sh`: one Let's Encrypt certificate for all four names.

## First-time setup (once)

Already done on the server (2026-12-21), by a one-off script that never printed a secret:

- `/var/www/hopkid/` created. `.env` (mode 600) written with generated secrets and both database URLs.
- Databases `hopkid` (role `hopkid_user`) and `hopkid_crm` (role `hopkid_crm_user`) created on the shared RDS instance `main-postgresql`, the same instance qbapp uses.
- `db/init.sql` applied to `hopkid`. `hopkid_crm` has no tables yet.

Still to do, in order:

1. Copy this folder's contents to `/var/www/hopkid/`. Keep `config.sh`'s tags at `none` and run `chmod +x *.sh`.
2. The CRM database `hopkid_crm` needs its own schema, which the repo does not contain yet.
4. Add the restricted deploy key to `ubuntu`'s `authorized_keys` (comment `github-actions-hopkid-deploy`). Set `EC2_HOST`, `EC2_USER`, `EC2_SSH_KEY` and the ECR keys as repo secrets in all four repos.
5. Create the four ECR repositories in ap-south-1 (see the list in `config.sh`).
6. Push to `main` in each repo. Each CI run pins its tag and starts its container. The first `backend.sh` call also installs the nginx vhost.
7. When the DNS A records point at `3.6.146.7`, run `./setup_domain.sh --dry-run`, then `./setup_domain.sh`.

## Rules

- Never edit the pinned lines by hand. CI rewrites them. To roll back, set an older tag and run the script.
- Never run a seed script on the live database.
- The containers publish on `127.0.0.1` only. nginx is the only public entry point.
