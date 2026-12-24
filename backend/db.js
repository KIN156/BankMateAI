const { Pool } = require("pg");
const crypto = require("crypto");
require("dotenv").config();

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is missing. Copy .env.example to .env and paste your Neon connection string.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Neon requires TLS with a valid certificate; a local Postgres usually has none.
  ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : true,
  max: 10,
  // Neon closes idle connections and laptops sleep or change networks: don't keep
  // idle connections around long, and give up quickly on a dead network.
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000,
  keepAlive: true,
});

// A pooled connection that drops while idle (sleep, Wi-Fi change, Neon suspending the
// compute) raises an error on the pool. Without this handler Node treats it as unhandled
// and the whole server crashes. The pool discards that connection and opens a new one
// for the next query, so logging it is enough.
pool.on("error", (err) => {
  console.warn(`[db] idle database connection dropped (${err.code || err.message}); a new one will be opened when needed`);
});

// Run fn(client) inside BEGIN/COMMIT, rolling back on any error.
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

function newReference() {
  return "TX" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(3).toString("hex").toUpperCase();
}

function newAccountNumber() {
  // 10-digit fake account number
  return String(1000000000 + crypto.randomInt(0, 8999999999));
}

async function audit(db, { userId = null, action, details = {}, ip = null }) {
  await db.query(
    "INSERT INTO audit_log (user_id, action, details, ip) VALUES ($1, $2, $3, $4)",
    [userId, action, details, ip]
  );
}

module.exports = { pool, withTransaction, newReference, newAccountNumber, audit };
