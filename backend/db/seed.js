// Creates the tables and fills them with fake customers, accounts and 6 months of history.
// Usage:  npm run seed          (wipes existing data and re-seeds)
// All logins use the password in DEMO_PASSWORD below. None of this is real money.

const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const { faker } = require("@faker-js/faker");
const { pool, newReference, newAccountNumber } = require("../db");

const DEMO_PASSWORD = "Demo@1234";
const MONTHS = 6;
faker.seed(42); // same fake data every run

// ---- Fixed demo customers (easy to remember on the login page) ----
const FIXED = [
  { email: "admin@demo.bankmate", full_name: "Bank Admin", customer_type: "admin", accounts: [] },
  { email: "ayesha@demo.bankmate", full_name: "Ayesha Khan", customer_type: "personal",
    accounts: [{ type: "checking", nickname: "Everyday Checking", opening: 3_000_00 }, { type: "savings", nickname: "Rainy Day Savings", opening: 12_000_00 }],
    employer: "Pixel Studio", salary: 4_200_00 },
  { email: "omar@demo.bankmate", full_name: "Omar Siddiqui", customer_type: "personal",
    accounts: [{ type: "checking", nickname: "Main Account", opening: 1_500_00 }],
    employer: "Northwind Logistics", salary: 3_100_00 },
  { email: "sara@demo.bankmate", full_name: "Sara Ahmed", customer_type: "personal",
    accounts: [{ type: "checking", nickname: "Checking", opening: 2_200_00 }, { type: "savings", nickname: "Travel Fund", opening: 4_000_00 }],
    employer: "Pixel Studio", salary: 3_800_00 },
  // Employers
  { email: "pixel@demo.bankmate", full_name: "Hamza Ali", customer_type: "business", business_name: "Pixel Studio",
    accounts: [{ type: "business", nickname: "Operating Account", opening: 600_000_00 }], role: "employer" },
  { email: "northwind@demo.bankmate", full_name: "Fatima Noor", customer_type: "business", business_name: "Northwind Logistics",
    accounts: [{ type: "business", nickname: "Operating Account", opening: 800_000_00 }], role: "employer" },
  // Merchants (where people spend money)
  { email: "greenmart@demo.bankmate", full_name: "Bilal Rana", customer_type: "business", business_name: "GreenMart Grocers",
    accounts: [{ type: "business", nickname: "Sales", opening: 20_000_00 }], role: "merchant", category: "Groceries", range: [25, 180] },
  { email: "brewbean@demo.bankmate", full_name: "Zara Malik", customer_type: "business", business_name: "Brew & Bean Café",
    accounts: [{ type: "business", nickname: "Sales", opening: 8_000_00 }], role: "merchant", category: "Dining", range: [4, 45] },
  { email: "cityride@demo.bankmate", full_name: "Usman Tariq", customer_type: "business", business_name: "CityRide Taxi",
    accounts: [{ type: "business", nickname: "Fares", opening: 6_000_00 }], role: "merchant", category: "Transport", range: [6, 40] },
  { email: "brightutil@demo.bankmate", full_name: "Nadia Hussain", customer_type: "business", business_name: "Bright Utilities",
    accounts: [{ type: "business", nickname: "Billing", opening: 50_000_00 }], role: "merchant", category: "Utilities", range: [60, 220] },
  { email: "urbanthreads@demo.bankmate", full_name: "Ali Raza", customer_type: "business", business_name: "Urban Threads",
    accounts: [{ type: "business", nickname: "Store", opening: 15_000_00 }], role: "merchant", category: "Shopping", range: [20, 300] },
];

// ---- Extra random personal customers ----
function randomCustomers(n) {
  return Array.from({ length: n }, () => {
    const first = faker.person.firstName();
    const last = faker.person.lastName();
    return {
      email: `${first}.${last}.${faker.string.alphanumeric(3)}@demo.bankmate`.toLowerCase(),
      full_name: `${first} ${last}`,
      customer_type: "personal",
      phone: faker.phone.number({ style: "international" }),
      accounts: [{ type: "checking", nickname: "Checking", opening: faker.number.int({ min: 500, max: 6000 }) * 100 }],
      employer: faker.helpers.arrayElement(["Pixel Studio", "Northwind Logistics"]),
      salary: faker.number.int({ min: 2200, max: 5500 }) * 100,
    };
  });
}

async function insertMany(client, table, columns, rows) {
  for (let i = 0; i < rows.length; i += 400) {
    const chunk = rows.slice(i, i + 400);
    const values = [];
    const placeholders = chunk.map((row, r) =>
      "(" + row.map((v, c) => { values.push(v); return `$${r * columns.length + c + 1}`; }).join(",") + ")"
    );
    await client.query(`INSERT INTO ${table} (${columns.join(",")}) VALUES ${placeholders.join(",")}`, values);
  }
}

async function main() {
  const client = await pool.connect();
  try {
    console.log("Creating tables…");
    await client.query(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
    console.log("Clearing old data…");
    await client.query("TRUNCATE reminders, audit_log, sessions, transactions, accounts, users RESTART IDENTITY CASCADE");

    const people = [...FIXED, ...randomCustomers(14)];
    const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
    const start = new Date();
    start.setMonth(start.getMonth() - MONTHS, 1);
    start.setHours(9, 0, 0, 0);

    await client.query("BEGIN");
    // Users + accounts
    for (const p of people) {
      const { rows: [u] } = await client.query(
        `INSERT INTO users (email, password_hash, full_name, customer_type, business_name, phone, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [p.email, hash, p.full_name, p.customer_type, p.business_name || null, p.phone || null, start]
      );
      p.id = u.id;
      p.accts = [];
      for (const a of p.accounts) {
        const { rows: [acct] } = await client.query(
          `INSERT INTO accounts (user_id, account_number, account_type, nickname, balance_cents, created_at)
           VALUES ($1,$2,$3,$4,0,$5) RETURNING id`,
          [p.id, newAccountNumber(), a.type, a.nickname, start]
        );
        p.accts.push({ id: acct.id, balance: 0, opening: a.opening, type: a.type });
      }
    }

    // Build history in memory, in time order, only applying a payment if the payer can afford it.
    const events = [];
    const at = (d) => new Date(d.getTime());
    for (const p of people) for (const a of p.accts)
      events.push({ when: at(start), from: null, to: a, amount: a.opening, kind: "deposit", category: "Deposit", description: "Opening deposit (demo money)", by: p.id });

    const byName = Object.fromEntries(people.filter((p) => p.business_name).map((p) => [p.business_name, p]));
    const merchants = people.filter((p) => p.role === "merchant");
    const personal = people.filter((p) => p.customer_type === "personal");
    const now = new Date();

    for (let m = 0; m < MONTHS + 1; m++) {
      const monthStart = new Date(start.getFullYear(), start.getMonth() + m, 1, 9);
      const payday = new Date(monthStart.getFullYear(), monthStart.getMonth(), 25, 10);
      for (const p of personal) {
        const checking = p.accts[0];
        // Salary
        if (payday < now) {
          const employer = byName[p.employer];
          events.push({ when: payday, from: employer.accts[0], to: checking, amount: p.salary, kind: "payroll", category: "Salary",
            description: `Salary from ${p.employer}`, by: employer.id });
        }
        // Spending at merchants
        const purchases = faker.number.int({ min: 10, max: 22 });
        for (let i = 0; i < purchases; i++) {
          const when = faker.date.between({ from: monthStart, to: new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0, 22) });
          if (when > now) continue;
          const merchant = faker.helpers.weightedArrayElement([
            { weight: 4, value: merchants[0] }, { weight: 6, value: merchants[1] }, { weight: 4, value: merchants[2] },
            { weight: 2, value: merchants[4] },
          ]);
          const amount = faker.number.int({ min: merchant.range[0] * 100, max: merchant.range[1] * 100 });
          events.push({ when, from: checking, to: merchant.accts[0], amount, kind: "payment", category: merchant.category,
            description: merchant.business_name, by: p.id });
        }
        // Occasional transfer to a friend, and moving money into savings
        if (faker.datatype.boolean(0.6)) {
          const friend = faker.helpers.arrayElement(personal.filter((f) => f !== p));
          const when = faker.date.between({ from: monthStart, to: new Date(Math.min(now, new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0))) });
          events.push({ when, from: checking, to: friend.accts[0], amount: faker.number.int({ min: 10, max: 150 }) * 100, kind: "transfer",
            category: "Transfer", description: faker.helpers.arrayElement(["Dinner split", "Rent share", "Movie tickets", "Birthday gift", "Paying you back"]), by: p.id });
        }
        if (p.accts[1] && payday < now) {
          events.push({ when: new Date(payday.getTime() + 3600_000), from: checking, to: p.accts[1], amount: 300_00, kind: "transfer",
            category: "Savings", description: "Monthly savings", by: p.id });
        }
      }
    }

    // ---- Repeating patterns the assistant can learn ----
    const who = (email) => people.find((p) => p.email === email);
    const ayesha = who("ayesha@demo.bankmate"), omar = who("omar@demo.bankmate"), sara = who("sara@demo.bankmate");
    const utilities = who("brightutil@demo.bankmate");
    const jitter = (d, days) => new Date(d.getTime() + faker.number.int({ min: -days, max: days }) * 864e5);
    const monthly = (from, to, day, cents, desc, category, spread = 1, vary = 0) => {
      for (let m = 0; m < MONTHS + 1; m++) {
        const when = jitter(new Date(start.getFullYear(), start.getMonth() + m, day, 11), spread);
        if (when > now || when < start) continue;
        const amt = vary ? cents + faker.number.int({ min: -vary, max: vary }) : cents;
        events.push({ when, from: from.accts[0], to: to.accts[0], amount: amt, kind: from.customer_type === "personal" && to.customer_type === "personal" ? "transfer" : "payment", category, description: desc, by: from.id });
      }
    };
    monthly(ayesha, sara, 1, 450_00, "Rent share", "Rent", 1);
    monthly(omar, sara, 10, 200_00, "Car loan repayment", "Loan", 1);
    for (const p of personal) monthly(p, utilities, 15, 110_00, "Electricity & gas bill", "Utilities", 2, 35_00);
    // Friday lunch: Sara pays Ayesha back most weeks
    for (let d = new Date(start); d < now; d.setDate(d.getDate() + 1)) {
      if (d.getDay() === 5 && faker.datatype.boolean(0.85))
        events.push({ when: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 13, 30), from: sara.accts[0], to: ayesha.accts[0],
          amount: faker.number.int({ min: 15, max: 28 }) * 100, kind: "transfer", category: "Dining", description: "Friday lunch", by: sara.id });
    }
    // One-off big payments so "max sent to" is interesting
    events.push({ when: new Date(now.getTime() - 75 * 864e5), from: ayesha.accts[0], to: omar.accts[0], amount: 600_00, kind: "transfer", category: "Gift", description: "Wedding gift", by: ayesha.id });
    events.push({ when: new Date(now.getTime() - 40 * 864e5), from: ayesha.accts[0], to: omar.accts[0], amount: 85_00, kind: "transfer", category: "Transfer", description: "Concert tickets", by: ayesha.id });
    events.push({ when: new Date(now.getTime() - 12 * 864e5), from: ayesha.accts[0], to: omar.accts[0], amount: 40_00, kind: "transfer", category: "Transfer", description: "Dinner split", by: ayesha.id });

    events.sort((a, b) => a.when - b.when);
    const txRows = [];
    let skipped = 0;
    for (const e of events) {
      if (e.from && e.from.balance < e.amount) { skipped++; continue; }
      if (e.from) e.from.balance -= e.amount;
      e.to.balance += e.amount;
      txRows.push([newReference(), e.from?.id ?? null, e.to.id, e.amount, e.kind, e.category, e.description, "completed", e.by, e.when]);
    }
    await insertMany(client,
      "transactions",
      ["reference", "from_account_id", "to_account_id", "amount_cents", "kind", "category", "description", "status", "initiated_by", "created_at"],
      txRows);

    for (const p of people) for (const a of p.accts)
      await client.query("UPDATE accounts SET balance_cents = $1 WHERE id = $2", [a.balance, a.id]);

    // A few reminders so the feature isn't empty after a reset. One is already due, so it
    // pops up in the assistant chat (and the banner) as soon as that customer logs in.
    {
    const byEmail = (email) => people.find((p) => p.email === email);
    const at = (days, hour = 9) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d; };
    const firstOfNextMonth = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() + 1, 1, 9); };
    const tenthNext = () => { const d = new Date(); const t = new Date(d.getFullYear(), d.getMonth(), 10, 9); return t > d ? t : new Date(d.getFullYear(), d.getMonth() + 1, 10, 9); };
    const ayesha = byEmail("ayesha@demo.bankmate"), omar = byEmail("omar@demo.bankmate"), sara = byEmail("sara@demo.bankmate"), bright = byEmail("brightutil@demo.bankmate");
    const reminders = [
      [ayesha, "Pay Omar Siddiqui $40.00", 4000, omar, new Date(Date.now() - 10 * 60000), "none", "chat"],
      [ayesha, "Pay Sara Ahmed $450.00", 45000, sara, firstOfNextMonth(), "monthly", "suggested"],
      [ayesha, "Call the bank about my new card", null, null, at(2, 11), "none", "manual"],
      [omar, "Pay Sara Ahmed $200.00", 20000, sara, tenthNext(), "monthly", "suggested"],
      [omar, "Pay Bright Utilities", null, bright, new Date(Date.now() - 5 * 60000), "none", "chat"],
      [sara, "Split dinner with Ayesha", null, ayesha, at(1, 19), "none", "chat"],
    ];
    for (const [u, title, cents, to, due, repeat, source] of reminders)
      await client.query(
        `INSERT INTO reminders (user_id, title, amount_cents, recipient_account_id, due_at, repeat, source) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [u.id, title, cents, to ? to.accts[0].id : null, due, repeat, source]);
    }

    await client.query(
      `INSERT INTO audit_log (user_id, action, details) VALUES (NULL, 'seed', $1)`,
      [{ customers: people.length, transactions: txRows.length }]
    );
    await client.query("COMMIT");

    console.log(`\nSeeded ${people.length} users, ${people.reduce((s, p) => s + p.accts.length, 0)} accounts, ${txRows.length} transactions (${skipped} skipped for insufficient funds).`);
    console.log(`\nAll demo logins use password: ${DEMO_PASSWORD}`);
    for (const p of FIXED) console.log(`  ${p.customer_type.padEnd(9)} ${p.email.padEnd(28)} ${p.business_name || p.full_name}`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
