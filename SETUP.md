# BankMate AI: local setup

A demo bank with **fake money**. Personal and business customers log in, see balances, send money to each other, and every action is recorded. The assistant runs locally on your own data. It does not call Claude, OpenAI or any other AI service.

## What you need

| Thing | Why | Notes |
|---|---|---|
| Node.js 20.19+ or 22.12+ | Vite 8 and Faker need it | If your Node is older, prefix commands with `npx -y node@22` |
| A Postgres database | Stores users, accounts, transactions, logs | Neon branch `br-crimson-fire-bmnn48as` in project `cold-water-23143072` |
| `backend/.env` | Holds `DATABASE_URL` | Copy `backend/.env.example`. Never commit `.env` |

## First run

```bash
cd backend
cp .env.example .env          # then paste your Neon connection string into DATABASE_URL
npm install
npm run seed                  # creates tables + fake customers + 6 months of history
npm start                     # API on http://localhost:5001
```

```bash
cd frontend
npm install
npm run dev                   # app on http://localhost:5173
```

`npm run seed` **wipes and rebuilds** all data. Run it again any time you want a clean bank.

## Demo logins (password for all: `Demo@1234`)

| Type | Email | Who |
|---|---|---|
| admin | admin@demo.bankmate | Sees every customer, transaction and audit entry |
| personal | ayesha@demo.bankmate | Ayesha Khan: checking + savings |
| personal | omar@demo.bankmate | Omar Siddiqui |
| personal | sara@demo.bankmate | Sara Ahmed: checking + savings |
| business | pixel@demo.bankmate | Pixel Studio (employer, pays salaries) |
| business | northwind@demo.bankmate | Northwind Logistics (employer) |
| business | greenmart@demo.bankmate | GreenMart Grocers (merchant) |
| business | brewbean@demo.bankmate | Brew & Bean Café (merchant) |

…plus 14 randomly generated personal customers. You can also open new personal or business accounts from the login page.

## What gets recorded (database tables)

| Table | Holds |
|---|---|
| `users` | Customers: name, email, bcrypt password hash, personal/business/admin, business name |
| `accounts` | Account number, type (checking/savings/business), balance in cents, status |
| `transactions` | Every money movement: from, to, amount, kind, category, note, reference, who initiated it |
| `sessions` | Logins: hashed token, IP, browser, expiry, logout time |
| `audit_log` | Append-only log: logins, failed logins, sign-ups, transfers, failed transfers, assistant questions |

Transfers lock both accounts, check the balance and write the transaction and audit entry in one database transaction, so money is never lost or duplicated and balances can't go negative.

## Assistant questions it understands

Balance · recent transactions · spending (this week / this month / last month / year) · biggest expense · income · recent logins · "help". It will not move money from chat; transfers go through the Send Money screen with a confirmation step.
