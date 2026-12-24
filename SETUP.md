# BankMate AI: local setup

A demo bank with **fake money**. Personal and business customers log in, see balances, send money to each other, and every action is recorded. The assistant runs locally on your own data. It does not call Claude, OpenAI or any other AI service.

## What you need

| Thing | Why | Notes |
|---|---|---|
| Node.js 20.19+ or 22.12+ | Vite 8 and Faker need it | If your Node is older, prefix commands with `npx -y node@22` |
| A Postgres database | Stores users, accounts, transactions, logs | Neon branch `br-crimson-fire-bmnn48as` in project `cold-water-23143072` |
| `backend/.env` | Holds `DATABASE_URL` | Copy `backend/.env.example`. Never commit `.env` |
| Ollama + `qwen2.5:3b` (optional) | Local AI that understands any wording | `brew install ollama`, then `ollama serve` and `ollama pull qwen2.5:3b` (1.9 GB). Without it, the built-in answers still work |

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

## Local AI (Ollama, optional)

The assistant can use a small AI model running **on this Mac** through [Ollama](https://ollama.com). Nothing is sent to Claude, OpenAI or any other cloud AI.

How it decides who answers:

1. Every question goes to the built-in rules (`backend/assistant.js`) first. They answer the question types they know, exactly and instantly.
2. Only when the rules don't understand a question (or recognise the person but not the question) does the local model (`backend/llm.js`) see it. The model doesn't write the answer: it picks which lookup to run (balance, a person, spending, reminders and so on), and the rules code answers from the database. So the model can't make up amounts.
3. Code double-checks the model's pick: the person comes from your real contact list (not the model's spelling), "lately / more than usual" means a trend question, an amount plus "afford / manage / budget" means an affordability check, and money words are never treated as off-topic.
4. If Ollama isn't running, or the model fails, you get the built-in answer instead. The server loads the model when it starts, so the first question isn't slow.

In the chat, answers the model routed show "Local AI · understood as …", and the page header says whether local AI is on.

### Judgement questions

These are worked out by code from your data, never guessed by the model:

- **Trend for a person** ("am I too generous with Omar lately?"): the last 30 days against your monthly average for the 3 months before, with a verdict (more, less or about your usual), their share of everything you paid out, and the most you've ever sent them.
- **Spending trend** ("is my spending going up?"): the same comparison overall, plus the categories that moved most.
- **Account checkup** ("anything unusual?", "should I worry?"): failed logins in the last 7 days, payments in the last 30 days that are far above what you usually send that payee (or a big first payment to someone new), spending against usual, overdue reminders, and whether your balance covers the next month.

### Measuring it

`npm run eval:ai` (in `backend`, with Ollama running and the demo data seeded) asks the model 42 questions and scores whether it picked the right lookup and person. 12 of them are a held-out set that was never used to tune the prompts. With `qwen2.5:3b` the last run scored 41/42 (30/30 tuned, 11/12 held-out). It went from 80% to 98% with the changes above. Scores can move by about one question between runs.

Optional settings in `backend/.env`:

| Setting | Default | Meaning |
|---|---|---|
| `ASSISTANT_ENGINE` | `auto` | `auto`: rules first, model for the rest. `rules`: never use the model. `llm`: model first for every question |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Where Ollama runs |
| `OLLAMA_MODEL` | `qwen2.5:3b` | Any Ollama model that supports tool calling. Bigger ones (`qwen2.5:7b`, `llama3.1:8b`) understand more but want about 16 GB of RAM |

Examples the model handles that the rules alone don't: "yo how loaded am i rn", "give me a quick health check on my finances", "which of my friends do I pay back the most", "move 50 bucks to omar", "what subscriptions do I have".

## Reminders

- Create them from chat, from the **Reminders** page, or from **suggestions** based on detected repeat payments. Saying just "set a reminder" makes the assistant ask what it is for and when.
- When a reminder comes due it **pops up in the assistant chat** (checked every 15 seconds while the chat is open) with Pay now, Done and Snooze buttons, and in the banner on every page. The chat keeps its history while you switch pages, until you log out.
- Resetting the demo data adds a few reminders. Ayesha and Omar each have one that is already due, so you can see the pop-up straight away.
- A banner shows reminders due within a day, with **Pay now** (opens Send Money prefilled), **Done** and **Snooze**.
- Paying the person ticks off a matching reminder due within 7 days. Repeating reminders roll to the next week or month.

## Smart checks before sending

The confirm screen compares the transfer with your history and warns about a first payment to someone, an amount far above the most you've ever sent them, or a transfer that uses over half the account.
