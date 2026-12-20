# Hopkid-backend

Centralized Node.js, Express.js, and PostgreSQL backend for Hopkid.

## Tech Stack
- **Runtime:** Node.js (JavaScript ES6+)
- **Framework:** Express.js
- **Database:** PostgreSQL (`pg` connection pool)
- **Auth & Security:** JWT (`jsonwebtoken`), `bcryptjs`, `helmet`, `cors`

## Setup

```bash
npm install
cp .env.example .env
# Update DATABASE_URL and JWT_SECRET in .env
npm run dev
```

## API Endpoints
- `GET /api/v1/health` – Server & PostgreSQL health check
- `POST /api/v1/auth/register` – Register a user in PostgreSQL
- `POST /api/v1/auth/login` – Authenticate and receive a JWT access token
- `GET /api/v1/auth/me` – Fetch authenticated user profile
