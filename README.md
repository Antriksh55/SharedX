# Shared Expenses App

A shared-expenses tracker built for a group of flatmates with changing membership, mixed currencies, and a messy spreadsheet history. Built as a take-home assignment.

## Stack

- **Backend:** Node.js + Express, raw SQL via `mysql2` (no ORM)
- **Database:** MySQL
- **Frontend:** React (Vite) + Tailwind CSS
- **Auth:** JWT (bcrypt-hashed passwords)
- **Deployment:** Railway (Node app + MySQL plugin)

## AI Used

This project was built with **Claude (Anthropic)** as a development collaborator, used conversationally throughout — schema design, route implementation, the CSV import pipeline, and documentation. See `AI_USAGE.md` for prompts used and specific cases where Claude's output was wrong and had to be corrected.

---

## Project Structure

```
shared-expenses-app/
├── backend/
│   ├── src/
│   │   ├── db/
│   │   │   ├── schema.sql        # all table definitions
│   │   │   ├── pool.js           # mysql2 connection pool
│   │   │   ├── migrate.js        # creates DB + applies schema.sql
│   │   │   └── seed.js           # seeds 5 users, 1 group, exchange rate
│   │   ├── middleware/
│   │   │   └── auth.js           # JWT auth middleware
│   │   ├── routes/
│   │   │   ├── auth.js           # register/login
│   │   │   ├── groups.js         # groups + membership (join/leave)
│   │   │   ├── expenses.js       # expenses CRUD, splits, balances
│   │   │   ├── settlements.js    # record payments between members
│   │   │   └── import.js         # CSV import (preview/commit/report/approve)
│   │   ├── utils/
│   │   │   ├── membership.js     # wasActiveMember(), getActiveMembersOnDate()
│   │   │   ├── splitCalculator.js   # equal/unequal/percentage/share split math
│   │   │   ├── balanceCalculator.js # net balances + simplified settle-up
│   │   │   ├── dateParser.js     # handles mixed date formats in CSV
│   │   │   ├── amountParser.js   # cleans commas/whitespace/decimals
│   │   │   ├── nameMatcher.js    # case/whitespace/prefix name normalization
│   │   │   └── csvImporter.js    # core anomaly-detection + import pipeline
│   │   └── server.js             # Express entry point
│   ├── package.json
│   └── .env.example
├── frontend/
│   └── (React + Vite app — login, groups, expenses, balances, import UI)
├── README.md
├── SCOPE.md          # anomaly log + DB schema
├── DECISIONS.md      # decision log
├── AI_USAGE.md       # AI tool usage, prompts, and corrections
└── DEPLOYMENT.md     # Railway deployment guide
```

---

## Setup (Local)

### Prerequisites

- Node.js 18+
- MySQL 8+ running locally (or a MySQL instance you can connect to)

### 1. Clone and install

```bash
git clone <repo-url>
cd shared-expenses-app/backend
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
```

Edit `.env`:

```
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=<your-mysql-password>
DB_NAME=shared_expenses
JWT_SECRET=<any-long-random-string>
PORT=4000
```

### 3. Create the database and apply schema

```bash
npm run migrate
```

This creates the `shared_expenses` database (if it doesn't exist) and runs `db/schema.sql`.

### 4. Seed initial data

```bash
npm run seed
```

This creates:
- 5 users: Aisha, Rohan, Priya, Meera, Sam (all with password `password123`)
- 1 group: "Flat 4B", with membership windows matching the assignment (Meera left 2026-03-31, Sam joined 2026-04-08)
- 1 exchange rate: USD → INR at 85, effective from 2026-01-01

### 5. Run the backend

```bash
npm run dev
```

Backend runs on `http://localhost:4000`. Health check: `GET /api/health`.

### 6. Run the frontend

```bash
cd ../frontend
npm install
npm run dev
```

Frontend runs on `http://localhost:5173` (Vite default), pointed at the backend via `VITE_API_URL` in `frontend/.env`.

---

## Using the App

1. **Login** as any seeded user (e.g., `Aisha` / `password123`).
2. Open the **Flat 4B** group.
3. Go to **Import** → upload `expenses_export.csv` → review the anomaly preview → **Commit**.
4. View the **Import Report** for the full list of detected anomalies and actions taken.
5. As Meera, **approve** the import batch.
6. View **Balances** — group-wide net balances + simplified "who pays whom" list (Aisha's request), and individual drill-downs showing every expense behind a balance (Rohan's request).
7. Record a **settlement** (e.g., mark a debt as paid).

---

## API Overview

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/register` | Create a user |
| POST | `/api/auth/login` | Get a JWT |
| POST | `/api/groups` | Create a group (creator auto-joins) |
| GET | `/api/groups` | List the current user's groups |
| GET | `/api/groups/:id` | Group details + membership history |
| POST | `/api/groups/:id/members` | Add a member (with `joined_at`) |
| DELETE | `/api/groups/:id/members/:userId` | Remove a member (sets `left_at`) |
| POST | `/api/groups/:id/expenses` | Create an expense (any split type) |
| GET | `/api/groups/:id/expenses` | List group expenses |
| GET | `/api/groups/:id/expenses/:expenseId` | Expense detail + per-person splits |
| DELETE | `/api/groups/:id/expenses/:expenseId` | Soft-delete (voids) an expense |
| GET | `/api/groups/:id/balances` | Net balances + simplified settle-up list |
| GET | `/api/groups/:id/balances/:userId` | Individual balance + contributing expenses |
| POST | `/api/groups/:id/settlements` | Record a payment between members |
| GET | `/api/groups/:id/settlements` | List settlements |
| POST | `/api/groups/:id/import/preview` | Upload CSV, get anomaly preview (no writes) |
| POST | `/api/groups/:id/import/commit` | Re-analyze + write everything transactionally |
| GET | `/api/groups/:id/import/:batchId/report` | Import report (anomalies + actions) |
| GET | `/api/groups/:id/import` | List import batches |
| PATCH | `/api/groups/:id/import/:batchId/approve` | Approve/reject a batch |

---

## Deployment

Deployed on Railway (Node app + MySQL plugin). See `DEPLOYMENT.md` for the full step-by-step guide.

**Live URL:** `<add deployed URL here>`  
**Repo:** `<add GitHub repo URL here>`

---

## Known Limitations / Future Work

- Exchange rate is a single fixed value (₹85/USD) for the whole dataset, not date-specific historical rates (see DECISIONS.md, D3).
- Rejected CSV imports don't auto-roll-back settlements vs. expenses consistently (see DECISIONS.md, D13) — flagged as a known asymmetry.
- Currency conversion logic is duplicated between `routes/expenses.js` and `routes/settlements.js` — candidate for extraction into a shared `utils/currency.js`.
- Name-matching uses prefix matching, which is safe for this 5-user dataset but would need a stricter strategy (e.g., explicit alias table) at larger scale (see DECISIONS.md, D10).
