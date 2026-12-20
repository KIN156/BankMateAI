const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { pool, withTransaction, newReference, newAccountNumber, audit } = require("./db");
const assistant = require("./assistant");

const app = express();
const PORT = Number(process.env.PORT) || 5001;
const SESSION_HOURS = 12;
const MAX_TRANSFER_CENTS = 1_000_000_00; // $1,000,000 per transfer (fake money, but keep it sane)

app.use(cors({ origin: "http://localhost:5173" }));
app.use(express.json({ limit: "100kb" }));

const ipOf = (req) => req.ip;
const hashToken = (t) => crypto.createHash("sha256").update(t).digest("hex");
const publicUser = (u) => ({
  id: u.id, email: u.email, full_name: u.full_name,
  customer_type: u.customer_type, business_name: u.business_name,
});

// ---------- Auth middleware ----------
async function requireAuth(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  if (!token) return res.status(401).json({ error: "Not logged in" });
  const { rows } = await pool.query(
    `SELECT u.* , s.id AS session_id FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [hashToken(token)]
  );
  if (!rows.length) return res.status(401).json({ error: "Session expired, please log in again" });
  req.user = rows[0];
  next();
}

function requireAdmin(req, res, next) {
  if (req.user.customer_type !== "admin") return res.status(403).json({ error: "Admins only" });
  next();
}

async function createSession(user, req) {
  const token = crypto.randomBytes(32).toString("hex");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, ip, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, now() + ($5 || ' hours')::interval)`,
    [user.id, hashToken(token), ipOf(req), req.headers["user-agent"] || null, SESSION_HOURS]
  );
  return token;
}

// ---------- Public routes ----------
app.get("/api/health", async (req, res) => {
  await pool.query("SELECT 1");
  res.json({ status: "success", message: "BankMate AI server and database are healthy" });
});

// Demo accounts shown on the login page (seeded users only, never real ones).
app.get("/api/demo-users", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT email, full_name, customer_type, business_name FROM users
      WHERE email ~ '^[a-z]+@demo\\.bankmate$'   -- the fixed demo users, not the random extras
      ORDER BY id LIMIT 12`
  );
  res.json(rows);
});

app.post("/api/auth/register", async (req, res) => {
  const { email, password, full_name, customer_type, business_name } = req.body || {};
  if (!email || !password || !full_name) return res.status(400).json({ error: "Name, email and password are required" });
  if (!["personal", "business"].includes(customer_type)) return res.status(400).json({ error: "Choose personal or business" });
  if (customer_type === "business" && !business_name) return res.status(400).json({ error: "Business name is required" });
  if (String(password).length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });

  try {
    const user = await withTransaction(async (db) => {
      const hash = await bcrypt.hash(password, 10);
      const { rows: [u] } = await db.query(
        `INSERT INTO users (email, password_hash, full_name, customer_type, business_name)
         VALUES (lower($1), $2, $3, $4, $5) RETURNING *`,
        [email.trim(), hash, full_name.trim(), customer_type, customer_type === "business" ? business_name.trim() : null]
      );
      // Every new customer gets an account with a fake opening deposit.
      const type = customer_type === "business" ? "business" : "checking";
      const opening = customer_type === "business" ? 25_000_00 : 2_500_00;
      const { rows: [acct] } = await db.query(
        `INSERT INTO accounts (user_id, account_number, account_type, nickname, balance_cents)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [u.id, newAccountNumber(), type, type === "business" ? "Business Operating" : "Everyday Checking", opening]
      );
      await db.query(
        `INSERT INTO transactions (reference, to_account_id, amount_cents, kind, category, description, initiated_by)
         VALUES ($1, $2, $3, 'deposit', 'Deposit', 'Opening deposit (demo money)', $4)`,
        [newReference(), acct.id, opening, u.id]
      );
      await audit(db, { userId: u.id, action: "register", details: { customer_type }, ip: ipOf(req) });
      return u;
    });
    const token = await createSession(user, req);
    res.status(201).json({ token, user: publicUser(user) });
  } catch (err) {
    if (err.code === "23505") return res.status(409).json({ error: "An account with that email already exists" });
    throw err;
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: "Email and password are required" });
  const { rows } = await pool.query("SELECT * FROM users WHERE email = lower($1)", [email.trim()]);
  const user = rows[0];
  const ok = user && (await bcrypt.compare(password, user.password_hash));
  if (!ok) {
    await audit(pool, { userId: user?.id ?? null, action: "login_failed", details: { email }, ip: ipOf(req) });
    return res.status(401).json({ error: "Wrong email or password" });
  }
  const token = await createSession(user, req);
  await audit(pool, { userId: user.id, action: "login", ip: ipOf(req) });
  res.json({ token, user: publicUser(user) });
});

// ---------- Logged-in routes ----------
app.use("/api", requireAuth);

app.post("/api/auth/logout", async (req, res) => {
  await pool.query("UPDATE sessions SET revoked_at = now() WHERE id = $1", [req.user.session_id]);
  await audit(pool, { userId: req.user.id, action: "logout", ip: ipOf(req) });
  res.json({ ok: true });
});

app.get("/api/me", async (req, res) => {
  const { rows: accounts } = await pool.query(
    "SELECT id, account_number, account_type, nickname, balance_cents, currency, status FROM accounts WHERE user_id = $1 ORDER BY id",
    [req.user.id]
  );
  res.json({ user: publicUser(req.user), accounts });
});

// Look up who a transfer would go to, so the user can confirm the name before sending.
app.get("/api/recipients/lookup", async (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  if (!q) return res.status(400).json({ error: "Enter an email or account number" });
  const { rows } = await pool.query(
    `SELECT a.id AS account_id, a.account_number, a.account_type, u.full_name, u.business_name, u.customer_type
       FROM accounts a JOIN users u ON u.id = a.user_id
      WHERE (u.email = $1 OR a.account_number = $1) AND a.status = 'active' AND u.customer_type <> 'admin'
      ORDER BY a.id LIMIT 5`,
    [q]
  );
  if (!rows.length) return res.status(404).json({ error: "No customer found with that email or account number" });
  res.json(rows.map((r) => ({ ...r, account_number: "…" + r.account_number.slice(-4), full_account_id: r.account_id })));
});

app.post("/api/transfers", async (req, res) => {
  const { from_account_id, to_account_id, amount, description, category } = req.body || {};
  const amountCents = Math.round(Number(amount) * 100);
  if (!Number.isFinite(amountCents) || amountCents <= 0) return res.status(400).json({ error: "Enter an amount greater than 0" });
  if (amountCents > MAX_TRANSFER_CENTS) return res.status(400).json({ error: "Amount is over the $1,000,000 transfer limit" });
  if (Number(from_account_id) === Number(to_account_id)) return res.status(400).json({ error: "Choose a different account to send to" });

  try {
    const tx = await withTransaction(async (db) => {
      // Lock both rows in id order so two simultaneous transfers can't deadlock or overdraw.
      const { rows: locked } = await db.query(
        "SELECT * FROM accounts WHERE id = ANY($1) ORDER BY id FOR UPDATE",
        [[Number(from_account_id), Number(to_account_id)]]
      );
      const from = locked.find((a) => a.id === Number(from_account_id));
      const to = locked.find((a) => a.id === Number(to_account_id));
      if (!from || from.user_id !== req.user.id) throw Object.assign(new Error("That isn't your account"), { status: 403 });
      if (!to) throw Object.assign(new Error("Recipient account not found"), { status: 404 });
      if (from.status !== "active" || to.status !== "active") throw Object.assign(new Error("One of the accounts is not active"), { status: 409 });
      if (Number(from.balance_cents) < amountCents) throw Object.assign(new Error("Insufficient funds"), { status: 409 });

      await db.query("UPDATE accounts SET balance_cents = balance_cents - $1 WHERE id = $2", [amountCents, from.id]);
      await db.query("UPDATE accounts SET balance_cents = balance_cents + $1 WHERE id = $2", [amountCents, to.id]);
      const { rows: [t] } = await db.query(
        `INSERT INTO transactions (reference, from_account_id, to_account_id, amount_cents, kind, category, description, initiated_by)
         VALUES ($1, $2, $3, $4, 'transfer', $5, $6, $7) RETURNING *`,
        [newReference(), from.id, to.id, amountCents, category || "Transfer", (description || "").slice(0, 140) || null, req.user.id]
      );
      await audit(db, {
        userId: req.user.id, action: "transfer", ip: ipOf(req),
        details: { reference: t.reference, from: from.account_number, to: to.account_number, amount_cents: amountCents },
      });
      return t;
    });
    res.status(201).json(tx);
  } catch (err) {
    if (err.status) {
      await audit(pool, { userId: req.user.id, action: "transfer_failed", ip: ipOf(req), details: { reason: err.message, amount_cents: amountCents } });
      return res.status(err.status).json({ error: err.message });
    }
    throw err;
  }
});

app.get("/api/transactions", async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const { rows } = await pool.query(
    `SELECT t.id, t.reference, t.amount_cents, t.kind, t.category, t.description, t.status, t.created_at,
            fa.account_number AS from_account, fu.full_name AS from_name, fu.business_name AS from_business,
            ta.account_number AS to_account, tu.full_name AS to_name, tu.business_name AS to_business,
            (fa.user_id = $1) AS outgoing, (ta.user_id = $1) AS incoming
       FROM transactions t
       LEFT JOIN accounts fa ON fa.id = t.from_account_id
       LEFT JOIN users fu ON fu.id = fa.user_id
       JOIN accounts ta ON ta.id = t.to_account_id
       JOIN users tu ON tu.id = ta.user_id
      WHERE fa.user_id = $1 OR ta.user_id = $1
      ORDER BY t.created_at DESC LIMIT $2`,
    [req.user.id, limit]
  );
  res.json(rows);
});

app.get("/api/insights", async (req, res) => {
  const { rows: byCategory } = await pool.query(
    `SELECT COALESCE(t.category, 'Other') AS category, SUM(t.amount_cents)::bigint AS total
       FROM transactions t JOIN accounts fa ON fa.id = t.from_account_id JOIN accounts ta ON ta.id = t.to_account_id
      WHERE fa.user_id = $1 AND ta.user_id <> $1 AND t.created_at >= now() - interval '30 days'
      GROUP BY 1 ORDER BY 2 DESC`,
    [req.user.id]
  );
  const { rows: monthly } = await pool.query(
    `SELECT to_char(date_trunc('month', t.created_at), 'Mon YYYY') AS month,
            SUM(CASE WHEN ta.user_id = $1 AND (fa.user_id IS DISTINCT FROM $1) THEN t.amount_cents ELSE 0 END)::bigint AS money_in,
            SUM(CASE WHEN fa.user_id = $1 AND ta.user_id <> $1 THEN t.amount_cents ELSE 0 END)::bigint AS money_out
       FROM transactions t LEFT JOIN accounts fa ON fa.id = t.from_account_id JOIN accounts ta ON ta.id = t.to_account_id
      WHERE (fa.user_id = $1 OR ta.user_id = $1) AND t.created_at >= date_trunc('month', now()) - interval '5 months'
      GROUP BY date_trunc('month', t.created_at), 1 ORDER BY date_trunc('month', t.created_at)`,
    [req.user.id]
  );
  res.json({ byCategory, monthly });
});

app.get("/api/activity", async (req, res) => {
  const { rows } = await pool.query(
    "SELECT id, action, details, ip, created_at FROM audit_log WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100",
    [req.user.id]
  );
  res.json(rows);
});

app.post("/api/chat", async (req, res) => {
  const { message } = req.body || {};
  if (typeof message !== "string" || !message.trim()) return res.status(400).json({ error: "A valid message is required" });
  const reply = await assistant.answer(pool, req.user, message.slice(0, 500));
  await audit(pool, { userId: req.user.id, action: "assistant_query", details: { message: message.slice(0, 200) }, ip: ipOf(req) });
  res.json({ reply });
});

// ---------- Admin: the full record of everything ----------
app.get("/api/admin/overview", requireAdmin, async (req, res) => {
  const [users, totals, txs, log] = await Promise.all([
    pool.query(
      `SELECT u.id, u.email, u.full_name, u.customer_type, u.business_name, u.created_at,
              COUNT(a.id) AS accounts, COALESCE(SUM(a.balance_cents), 0)::bigint AS balance_cents
         FROM users u LEFT JOIN accounts a ON a.user_id = u.id
        GROUP BY u.id ORDER BY u.id`
    ),
    pool.query(
      `SELECT (SELECT COUNT(*) FROM users WHERE customer_type <> 'admin') AS customers,
              (SELECT COALESCE(SUM(balance_cents), 0) FROM accounts)::bigint AS money_in_bank,
              (SELECT COUNT(*) FROM transactions) AS transactions,
              (SELECT COUNT(*) FROM audit_log WHERE action = 'login_failed' AND created_at > now() - interval '24 hours') AS failed_logins_24h`
    ),
    pool.query(
      `SELECT t.reference, t.amount_cents, t.kind, t.category, t.description, t.created_at,
              fu.full_name AS from_name, tu.full_name AS to_name
         FROM transactions t LEFT JOIN accounts fa ON fa.id = t.from_account_id LEFT JOIN users fu ON fu.id = fa.user_id
         JOIN accounts ta ON ta.id = t.to_account_id JOIN users tu ON tu.id = ta.user_id
        ORDER BY t.created_at DESC LIMIT 50`
    ),
    pool.query(
      `SELECT l.id, l.action, l.details, l.ip, l.created_at, u.email
         FROM audit_log l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.created_at DESC LIMIT 100`
    ),
  ]);
  res.json({ totals: totals.rows[0], users: users.rows, transactions: txs.rows, audit: log.rows });
});

// ---------- Errors ----------
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Something went wrong on the server" });
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(`BankMate AI server running at http://localhost:${PORT}`);
});
