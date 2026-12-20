# Hopkid Centralized Logging & Audit Architecture

## Overview
All Hopkid applications share a single centralized logging and audit architecture anchored in `Hopkid-Backend`.

- **Central Backend Diagnostics (`src/common/logging/`):**
  - `logContext.js` – `AsyncLocalStorage` correlation ID (`X-Request-Id`) and source application context.
  - `logger.js` – Structured JSON logger with configurable `LOG_LEVEL` and recursive sensitive-field redaction.
  - `auditLogger.js` – Append-only PostgreSQL audit persistence into `"CrmAuditLog"` (`hopkid_crm`).
  - `requestLogger.js` – Express middleware setting/validating `X-Request-Id` and recording method, path, status, duration, and source application.
  - `errorLogger.js` – Express error logger (stack traces suppressed from client responses in production).
  - `securityLogger.js` – Security/authentication event helper writing both structured logs and audit records.
  - `performanceLogger.js` – Slow-request warning logger (`SLOW_REQUEST_THRESHOLD_MS`, default `1500`).
  - `index.js` – Unified exports.

## API Contracts
- `POST /api/v1/logs/client-events`
  - Accepts single event or `{ events: [...] }` batch (max 25 events per request).
  - Rate-limited (`60` requests/min/IP).
  - Redacts sensitive fields (`password`, `token`, `accessToken`, `refreshToken`, `secret`, `authorization`, `card`, `cvv`, `pin`, `otp`, etc.).
  - Marks events with `clientDiagnostic: true` and derives `actorUserId` strictly from verified JWTs (never trusts client-submitted actor IDs).
- `GET /api/v1/crm/activity-logs`
- `GET /api/v1/crm/activity-logs/:id`
- `GET /api/v1/crm/activity-logs/stats`

## Request Correlation
Every client request sends `X-Request-Id` and `X-Source-App` (`CRM_ADMIN`, `POS_TERMINAL`, `ECOM_WEB`, `ECOM_APP`, `DELIVERY_AGENT_APP`, `CRM_MOBILE_APP`). `requestLogger` validates the ID (or generates a UUID), propagates it via `AsyncLocalStorage`, echoes it in the `X-Request-Id` response header, and stores it on `"CrmAuditLog"."requestId"`.

## Frontend Integration (`CRM/admin-pannel`)
- `src/services/logging/logger.ts` – Batched, redacted client diagnostic transport to `/api/v1/logs/client-events`.
- `src/services/logging/apiLogger.ts` – Logs API failures without blocking UI.
- `src/services/logging/errorLogger.ts` – Global `error` and `unhandledrejection` handlers installed in `src/main.tsx`.
- `src/services/logging/auditLogger.ts` – Diagnostic hints for admin actions (backend remains authoritative).
