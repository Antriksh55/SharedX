# DEPLOYMENT.md — Railway Setup

This app deploys as **two Railway services in one project**: a MySQL database plugin, and the Node/Express backend (which also serves the built React frontend as static files, so only one web service is needed).

---

## 1. Project Structure for Deployment

To serve frontend + backend from a single Railway service:

- `frontend` is built (`npm run build`) into `frontend/dist`.
- `backend/src/server.js` serves `frontend/dist` as static files for any non-`/api` route (SPA fallback).
- Railway runs one build command (builds both) and one start command (runs the backend, which also serves the frontend).

This avoids CORS entirely (frontend and API share an origin) and avoids paying for/configuring two separate web services.

---

## 2. Railway Project Setup (Step by Step)

### Step 1 — Create the project

1. Go to Railway → **New Project** → **Deploy from GitHub repo**.
2. Select the `shared-expenses-app` repository.
3. Railway detects the Node app at the repo root — point it at the correct root directory if the repo has `backend/` and `frontend/` as subfolders (set **Root Directory** to `/` since the build needs both).

### Step 2 — Add MySQL

1. In the same project, click **+ New** → **Database** → **Add MySQL**.
2. Railway provisions a MySQL instance and exposes connection variables: `MYSQLHOST`, `MYSQLPORT`, `MYSQLUSER`, `MYSQLPASSWORD`, `MYSQLDATABASE` (and a combined `MYSQL_URL`).

### Step 3 — Configure environment variables on the web service

In the web service's **Variables** tab, add:

```
DB_HOST=${{MySQL.MYSQLHOST}}
DB_PORT=${{MySQL.MYSQLPORT}}
DB_USER=${{MySQL.MYSQLUSER}}
DB_PASSWORD=${{MySQL.MYSQLPASSWORD}}
DB_NAME=${{MySQL.MYSQLDATABASE}}
JWT_SECRET=<generate a long random string>
NODE_ENV=production
PORT=4000
```

Railway's `${{ServiceName.VARIABLE}}` syntax references the MySQL plugin's variables directly — no need to copy/paste credentials manually, and they stay in sync if the DB is ever redeployed.

### Step 4 — Build & start commands

Set these in the web service's **Settings** tab:

**Build command:**
```bash
cd backend && npm install && cd ../frontend && npm install && npm run build
```

**Start command:**
```bash
cd backend && npm run migrate && npm run seed && npm start
```

> Note: running `migrate` and `seed` on every deploy is fine for this project (both are idempotent-safe — `migrate.js` uses `CREATE TABLE IF NOT EXISTS`, and `seed.js` checks for existing rows before inserting). For a longer-lived production app, migration/seeding would be a separate one-time step, not part of the start command.

### Step 5 — Serve the frontend from Express

`backend/src/server.js` needs a static-file fallback (added as part of the deployment prep):

```js
const path = require('path');

// after all /api routes are mounted:
const frontendPath = path.join(__dirname, '../../frontend/dist');
app.use(express.static(frontendPath));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.sendFile(path.join(frontendPath, 'index.html'));
});
```

### Step 6 — Frontend API base URL

`frontend/.env.production`:

```
VITE_API_URL=/api
```

Since frontend and backend are served from the same origin in production, the frontend calls `/api/...` as a relative path — no hardcoded domain, works automatically whatever Railway assigns as the public URL.

### Step 7 — Deploy

1. Push to the connected branch (e.g., `main`) — Railway auto-deploys on push.
2. Railway assigns a public URL under **Settings → Networking → Generate Domain** (e.g., `shared-expenses-app.up.railway.app`).
3. Visit the URL, confirm `/api/health` responds, then log in with a seeded user and run through the CSV import flow once to verify end-to-end.

---

## 3. Files Added for Deployment

### `backend/railway.json` (optional, explicit config)

```json
{
  "$schema": "https://railway.app/railway.schema.json",
  "build": {
    "builder": "NIXPACKS"
  },
  "deploy": {
    "startCommand": "npm run migrate && npm run seed && npm start",
    "restartPolicyType": "ON_FAILURE",
    "restartPolicyMaxRetries": 3
  }
}
```

### `backend/package.json` — relevant scripts

```json
{
  "scripts": {
    "dev":     "nodemon src/server.js",
    "start":   "node src/server.js",
    "migrate": "node src/db/migrate.js",
    "seed":    "node src/db/seed.js"
  }
}
```

### `.gitignore` (repo root)

```
node_modules/
.env
frontend/dist
*.log
```

---

## 4. Post-Deploy Checklist

- [ ] `GET /api/health` returns 200
- [ ] Can register/login (or use seeded users: Aisha/Rohan/Priya/Meera/Sam, password `password123`)
- [ ] "Flat 4B" group exists with correct membership windows (Meera left 2026-03-31, Sam joined 2026-04-08)
- [ ] CSV import preview shows all 22 anomalies
- [ ] Commit writes expenses, splits, and settlements; import report is viewable
- [ ] Approve/reject on the import batch works
- [ ] Balances page shows correct net balances and a simplified settle-up list
- [ ] Individual drill-down shows the underlying expenses for each person's balance
- [ ] Recording a new settlement updates balances correctly

---

## 5. Why Railway (vs. alternatives)

**Options considered:** Render, Railway, Vercel + PlanetScale, Heroku.

**Decision:** Railway.

**Why:** Railway provides MySQL as a first-class plugin in the same project as the web service, with variable references (`${{MySQL.VARIABLE}}`) that avoid manually copying connection strings. Render's free-tier MySQL options are more limited (primarily Postgres). Vercel is optimized for frontend/serverless and doesn't run a persistent Express server well for this raw-SQL-with-connection-pool setup. Heroku no longer has a meaningful free tier. Railway's single-project model (web service + DB plugin, shared variables) was the best fit for "one app, one relational DB, deploy fast."

---

## 6. Local vs. Production Environment Summary

| Setting | Local | Production (Railway) |
|---------|-------|----------------------|
| DB host | `localhost` | `${{MySQL.MYSQLHOST}}` |
| Frontend URL | `http://localhost:5173` | Same origin as backend |
| API base URL | `http://localhost:4000/api` | `/api` (relative) |
| `NODE_ENV` | `development` | `production` |
| Migrations | Run manually (`npm run migrate`) | Run on each deploy (idempotent) |
