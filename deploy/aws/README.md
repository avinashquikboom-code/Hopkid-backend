# HopKid — server deploy toolkit

Scripts for `/var/www/hopkid` on the shared server (`GSRKHVK_QB_AWS_NEW_MUMBAI_SERVER`, `3.6.146.7`).
One folder, five containers, one `.env`. Used by all five HopKid repos. This folder lives in `hopkid-backend` only. CI does not sync it: copy a changed script to the server by hand, and never overwrite the server's `config.sh` (it holds the pinned tags).

| Script | Repo that calls it | Container | Host port | Public name |
|---|---|---|---|---|
| `backend.sh` (uses `migrate.sh`, then `start_backend.sh`) | `hopkid-backend` | `hopkid_backend` | 8131 | api.hopkid.hariharibol.com |
| `ecom_site.sh` | `hopkid-ecom-site` | `hopkid_ecom_site` | 8132 | hopkid.hariharibol.com |
| `ecom_admin.sh` | `hopkid-ecom-admin-panel` | `hopkid_ecom_admin` | 8133 | admin.hopkid.hariharibol.com |
| `crm_admin.sh` | `hopkid-crm-admin-panel` | `hopkid_crm_admin` | 8134 | crm.hopkid.hariharibol.com |
| `hrm_admin.sh` | `hopkid_hrm` (folder `admin/`) | `hopkid_hrm_admin` | 8135 | `HRM_ADMIN_DOMAIN` in `config.sh`: hrm.hopkid.hariharibol.com |

Names are snake_case: stack `hopkid`, containers `hopkid_*`, network `hopkid_net`, databases `hopkid` and `hopkid_crm`, roles `hopkid_user` and `hopkid_crm_user`. Server folder: `/var/www/hopkid`.

## How a deploy happens

- **Only the `production` branch deploys.** Each repo's `.github/workflows/deploy.yml` runs on a push to `production`. A push to `main` never deploys. A manual run from the Actions tab deploys only when started on `production`.
- To release: merge `main` into `production` and push `production`.
- CI builds the image, pushes `<ecr-repo>:<commit>` and `:latest` to ECR (ap-south-1), rewrites that repo's pinned tag in the server's `config.sh`, runs the repo's script, and fails unless the container turns healthy.
- A backend deploy applies pending database migrations first (`migrate.sh`, see below). If one fails, the deploy stops and the running API is left alone.
- `hopkid_hrm` also holds the app, so its `admin-deploy.yml` deploys only when something in `admin/` changed.
- Deploy one repo at a time. The runs of different repos edit the same `config.sh`.

## Files

- `config.sh`: non-secret settings. The pinned lines (`ECR_REGISTRY`, `*_IMAGE_TAG`) are rewritten by CI.
- `_lib.sh`: helpers (ECR login, network, health wait, nginx vhost install, static container runner).
- `.env` (mode 600, on the server only): secrets. The key names are in `.env.example`.
- `certs/rds-global-bundle.pem` (on the server only): Amazon's public RDS CA bundle, from `https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem`. The DB URLs use `sslmode=verify-full`. `start_backend.sh` and `migrate.sh` mount this bundle and set `NODE_EXTRA_CA_CERTS`.
- `nginx/<domain>.conf`: HTTP vhosts. certbot added the TLS blocks on the server.
- `nginx/hrm_admin.conf.template`: the HRM admin's vhost. `hrm_admin.sh` fills in the name and the port from `config.sh`.
- `setup_domain.sh`: one Let's Encrypt certificate for all names. Renewal is automatic. Run it again after adding a name.
- `setup_hrm_admin.sh`: run once, see "Add the HRM admin".
- `migrate.sh`: runs `db/migrate.js` from the pinned API image in a one-off container. `backend.sh` calls it on every deploy.
- `secrets/crm_admin.env` (mode 600, on the server only): the email and password of the first CRM and ecommerce Super Admins (see below). `migrate.sh` passes them to the runner, never to the live container.

## Database migrations

- Files live in the backend repo: `prisma/crm/migrations/NNNN_name/migration.sql` for `hopkid_crm`, and `prisma/main/migrations/NNNN_name/migration.sql` for `hopkid`.
- Each file runs once, in name order, in one transaction, and is recorded in Prisma's `_prisma_migrations` table of its database. A failed file is rolled back completely. Older entries in `schema_migrations` still count as applied.
- To change the schema, edit `schema.prisma` and add a new, higher-numbered folder. Never edit a file that has shipped.
- `crm/0001_crm_baseline` is the first CRM schema. A database that already has `"CrmUser"` records it as applied without running it.
- First admins: `secrets/crm_admin.env` can hold `CRM_ADMIN_EMAIL`, `CRM_ADMIN_PASSWORD`, `ECOM_ADMIN_EMAIL` and `ECOM_ADMIN_PASSWORD`. While a panel has no users, the runner creates its Super Admin from them. Once any user exists it does nothing, so it never resets a password.
- Check without changing anything: `./migrate.sh --status`. Run by hand: `./migrate.sh`. Locally: `npm run migrate` or `npm run migrate:status` (reads `.env`).

## Add the HRM admin (once)

Until step 4 is done, a deploy of the HRM admin stops with a clear message and changes nothing on the server. For another name, change `HRM_ADMIN_DOMAIN` in this repo's `config.sh` before step 1, and use it in step 1.

1. **DNS:** add an A record `hrm.hopkid.hariharibol.com` to `3.6.146.7`.
2. **ECR:** create the image store, with the same clean-up rule as the others:

   ```bash
   aws ecr create-repository --region ap-south-1 --repository-name hopkid-hrm-admin
   aws ecr get-lifecycle-policy --region ap-south-1 --repository-name hopkid-crm-admin --query lifecyclePolicyText --output text > /tmp/ecr-policy.json
   aws ecr put-lifecycle-policy --region ap-south-1 --repository-name hopkid-hrm-admin --lifecycle-policy-text file:///tmp/ecr-policy.json
   ```

   If the IAM user of the deploys or the server's role is limited to named repositories, add `hopkid-hrm-admin` there.
3. **GitHub:** in `hopkid_hrm`, Settings > Secrets and variables > Actions, add `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `EC2_HOST`, `EC2_USER` and `EC2_SSH_KEY` with the values of the other repos. GitHub never shows a saved secret again, so take them from where they were kept. In Settings > General, make `main` the default branch, or the Actions tab has no button for a manual deploy.
4. **Server files:** on your computer, in an up-to-date `main` of `hopkid-backend`. This copies the new files, adds the HRM lines to the live `config.sh` (its other lines stay), checks that port 8135 is free, and adds the panel to `CORS_ORIGIN`. Never copy `config.sh` itself.

   ```bash
   cd deploy/aws
   SERVER=ubuntu@3.6.146.7
   scp hrm_admin.sh setup_hrm_admin.sh setup_domain.sh README.md "$SERVER:/var/www/hopkid/"
   scp nginx/hrm_admin.conf.template "$SERVER:/var/www/hopkid/nginx/"
   sed -n '/^# >>> HRM admin/,/^# <<< HRM admin/p' config.sh | ssh "$SERVER" 'cd /var/www/hopkid && ./setup_hrm_admin.sh'
   ```
5. **Backend first:** merge `main` into `production` in `hopkid-backend` and push. This creates the HR tables and restarts the API, which then allows the new address. Without a backend release, `./start_backend.sh` on the server restarts the API.
6. **HRM admin:** in `hopkid_hrm`, run `git fetch && git push origin origin/main:refs/heads/production`.
7. **Certificate:** after that deploy, run `ssh "$SERVER" 'cd /var/www/hopkid && ./setup_domain.sh'`. It stops before changing anything if the DNS record is not visible yet.

## State (2026-12-21)

- First version live on all four names over HTTPS. The certificate covers the four names and expires 2027-03-21 (auto-renews).
- Databases `hopkid` and `hopkid_crm` on the shared RDS instance `main-postgresql` (the qbapp instance), each with its own role and generated password. TLS to RDS is verified.
- The unused `users` table in `hopkid` is from the first setup. The CRM schema is applied to `hopkid_crm` by the migration runner on deploy.
- A restricted deploy key is in `ubuntu`'s `authorized_keys` (comment `github-actions-hopkid-deploy`). Remove that line to revoke it.
- The repo secrets `EC2_HOST`, `EC2_USER`, `EC2_SSH_KEY`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` are set in all four repos.
- ECR repositories `hopkid-backend`, `hopkid-ecom-site`, `hopkid-ecom-admin` and `hopkid-crm-admin` have a lifecycle policy: keep 5 tagged images, expire untagged images after 1 day.

## Operating

- Status: `docker ps --filter name=hopkid`. Logs: `docker logs --tail 100 hopkid_backend`.
- Roll back: set the tag in `config.sh` to an older commit, then run that repo's script (for example `./backend.sh`). A rollback does not undo database migrations. Images built before the runner existed skip the migration step.
- After changing `.env`, run `./start_backend.sh`. A plain restart does not re-read the env file.

## Rules

- Never edit the pinned lines by hand except for a rollback. CI rewrites them.
- Never run a seed script on the live database. The first-admin step above is the only data the runner writes.
- The containers publish on `127.0.0.1` only. nginx is the only public entry point.
