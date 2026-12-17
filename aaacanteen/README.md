# AAACanteen

Multi-college smart canteen platform. Backend: Node + Express + TypeScript + Drizzle ORM + PostgreSQL + Socket.IO.

## Setup
```bash
cd backend
npm install
cp .env.example .env            # edit DATABASE_URL and JWT_SECRET
createdb aaacanteen             # or create the DB however you prefer
npm run db:migrate              # applies drizzle/ migrations
npm run seed                    # demo college, 2 canteens, menus, accounts (add -- --reset to wipe first)
npm run dev                     # API on :4000
npm test                        # needs a separate DB: aaacanteen_test (see vitest.config.ts)
```
Demo password for seeded accounts: `Demo@1234` (change `SEED_PASSWORD`). Accounts: superadmin@aaacanteen.local, admin@aaacet.ac.in, counter.oxford@ / kitchen.oxford@ / collect.oxford@aaacet.ac.in (same for cambridge), student@ / teacher@aaacet.ac.in (Faculty).

## Config (.env)
`DATABASE_URL`, `JWT_SECRET` (>=32 chars in production), `CLIENT_ORIGIN`, `PORT`, `APP_TZ` (default Asia/Kolkata), `DEMO_PAYMENTS` (set `false` to disable demo UPI), `UPI_WEBHOOK_SECRET` (enables verified gateway webhook).

## Frontend (React + Vite)
```bash
cd frontend
npm install
npm run dev        # http://localhost:5173, proxies /api, /uploads and /socket.io to the API on :4000
npm run build      # type-checks, then builds to frontend/dist
```
Set `VITE_PROXY_TARGET` if the API is not on localhost:4000. For a separate production host, set `VITE_API_URL` at build time and `CLIENT_ORIGIN` on the API.

## Logins to try (password `Demo@1234`)
- Student `student@aaacet.ac.in` → /home. Counter `counter.oxford@aaacet.ac.in` → /counter. Kitchen `kitchen.oxford@aaacet.ac.in` → /kitchen (use a phone).
- Collection `collect.oxford@aaacet.ac.in` → /collect. College admin `admin@aaacet.ac.in` → /admin. Super admin `superadmin@aaacanteen.local` → /super.
- Guests need no account: browse a canteen, add to cart, check out with a name and phone.

## Deploying (Docker)
1. Copy `docker-compose.yml` and create a `.env` next to it with `DB_PASSWORD`, `JWT_SECRET` (64+ random characters), `PUBLIC_URL` (the address people open, e.g. `https://canteen.yourcollege.edu`).
2. `docker compose up -d --build`. The app runs migrations on start and serves on port 4000. Put it behind HTTPS (a reverse proxy such as Caddy or nginx). Keep `COOKIE_SECURE=true` for HTTPS.
3. Create the platform super admin once: `docker compose exec app npm run create-super-admin -- you@college.edu "Your Name" "a-strong-password"`. Then sign in and create colleges, admins and canteens from `/super` and `/admin`.
4. Health check: `GET /api/health` returns `{"ok":true,"db":true}` when the database is reachable.

## Backups and restore
- Backup: `docker compose exec db pg_dump -U aaa aaacanteen --no-owner | gzip > aaacanteen-$(date +%F).sql.gz`, or run `DATABASE_URL=... npm run backup` from `backend/`. Schedule it daily and keep copies off the server.
- Restore into an empty database: `gunzip -c backup.sql.gz | psql "$DATABASE_URL"`.
- Uploaded food photos live in the `uploads` volume. Back that up too.

## Production notes
- Demo data is not loaded in production (`npm run seed` is for development only). Demo UPI payments are labelled as demo; set `DEMO_PAYMENTS=false` once a real gateway is connected.
- Login is limited to `LOGIN_LIMIT` failures (default 10) per email and IP every 15 minutes, stored in the database.
