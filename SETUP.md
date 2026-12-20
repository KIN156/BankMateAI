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
| `audit_log` | Append-only log: logins, failed logins, sign-ups, transfers, failed transfers, assistant questions, reminder changes |
| `reminders` | Title, amount, who to pay, due time, repeat (none/weekly/monthly), status, and whether it came from chat or a suggestion |

Transfers lock both accounts, check the balance and write the transaction and audit entry in one database transaction, so money is never lost or duplicated and balances can't go negative.

## The assistant (runs locally, no external AI)

It reads your own transactions and understands names even when misspelled ("omer" → Omar), amounts ("$50", "1.5k", "50 bucks"), dates ("Friday", "tomorrow at 5pm", "on the 1st", "every month") and follow-ups ("how often do I pay **him**?").

| Ask | It answers with |
|---|---|
| What's the most I've sent to Omar? | The max amount, its date and note, plus your usual amount |
| How often do I pay Sara? / When did I last pay her? | Count, payments per month, favourite day, next expected payment |
| What's my sending pattern? / Who do I pay most? | Top people and businesses by total, count and max; your busiest day |
| Which payments repeat? | Detected weekly and monthly habits, with one-click reminders |
| Remind me to pay Omar $50 on Friday | Creates a reminder (asks "when?" if you leave the date out) |
| Remind me every month on the 1st to pay rent | A repeating reminder |
| Show my reminders / Cancel reminder 2 | Lists or cancels them |
| Send Sara 1.5k | Prepares the transfer and warns if it's unusual. It never sends money from chat |
| Can I afford $500? | Balance minus reminders due in 30 days, compared with your monthly spending |
| Spending last month / Biggest expense / Income this week / Any failed logins? | Answers with the trend against the previous period |

Repeat payments need at least 3 evenly spaced payments (within 20%) to the same person, and either a steady amount or 6+ payments, so one-off payments aren't mistaken for habits.

## Reminders

- Create them from chat, from the **Reminders** page, or from **suggestions** based on detected repeat payments.
- A banner shows reminders due within a day, with **Pay now** (opens Send Money prefilled), **Done** and **Snooze**.
- Paying the person ticks off a matching reminder due within 7 days. Repeating reminders roll to the next week or month.

## Smart checks before sending

The confirm screen compares the transfer with your history and warns about a first payment to someone, an amount far above the most you've ever sent them, or a transfer that uses over half the account.
