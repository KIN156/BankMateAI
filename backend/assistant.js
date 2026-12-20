// Local, rule-based banking assistant. No external AI service is called:
// each question is matched to an intent and answered from the user's own data.

const money = (cents) =>
  (Number(cents) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

const INTENTS = [
  { name: "help", test: /\b(help|what can you|how do i|commands?)\b/ },
  { name: "balance", test: /\b(balance|how much (money )?(do i have|is in)|funds|total)\b/ },
  { name: "biggest", test: /\b(biggest|largest|highest|most expensive)\b/ },
  { name: "spending", test: /\b(spen[dt]|spending|expenses?|categor)/ },
  { name: "income", test: /\b(income|received|got paid|earn|incoming|deposits?)\b/ },
  { name: "recent", test: /\b(recent|last|latest|history|transactions?)\b/ },
  { name: "send", test: /\b(send|transfer|pay)\b/ },
  { name: "security", test: /\b(login|logins|security|session|suspicious|fraud)\b/ },
  { name: "greeting", test: /^(hi|hello|hey|salam|good (morning|evening|afternoon))\b/ },
];

function detectIntent(text) {
  const t = text.toLowerCase().trim();
  return INTENTS.find((i) => i.test.test(t))?.name || "unknown";
}

// "this month" / "last month" / "this week" / default: last 30 days
function periodFrom(text) {
  const t = text.toLowerCase();
  if (t.includes("last month"))
    return { label: "last month", sql: "created_at >= date_trunc('month', now()) - interval '1 month' AND created_at < date_trunc('month', now())" };
  if (t.includes("this month"))
    return { label: "this month", sql: "created_at >= date_trunc('month', now())" };
  if (t.includes("week"))
    return { label: "in the last 7 days", sql: "created_at >= now() - interval '7 days'" };
  if (t.includes("year"))
    return { label: "in the last 12 months", sql: "created_at >= now() - interval '12 months'" };
  return { label: "in the last 30 days", sql: "created_at >= now() - interval '30 days'" };
}

async function answer(db, user, text) {
  const intent = detectIntent(text);
  const { rows: accts } = await db.query(
    "SELECT id, account_number, account_type, nickname, balance_cents FROM accounts WHERE user_id = $1 ORDER BY id",
    [user.id]
  );
  const ids = accts.map((a) => a.id);
  const period = periodFrom(text);

  switch (intent) {
    case "greeting":
      return `Hi ${user.full_name.split(" ")[0]}! Ask me about your balance, spending, recent transactions or income.`;

    case "help":
      return [
        "Try asking:",
        "• What's my balance?",
        "• Show my recent transactions",
        "• How much did I spend this month?",
        "• What was my biggest expense last month?",
        "• How much income did I receive this week?",
        "• Any recent logins?",
        "To send money, open the Send Money tab.",
      ].join("\n");

    case "balance": {
      const total = accts.reduce((s, a) => s + Number(a.balance_cents), 0);
      const lines = accts.map(
        (a) => `• ${a.nickname || a.account_type} (…${a.account_number.slice(-4)}): ${money(a.balance_cents)}`
      );
      return `You have ${money(total)} across ${accts.length} account${accts.length === 1 ? "" : "s"}:\n${lines.join("\n")}`;
    }

    case "recent": {
      const { rows } = await db.query(
        `SELECT t.amount_cents, t.description, t.created_at, t.from_account_id = ANY($1) AS outgoing
           FROM transactions t
          WHERE t.from_account_id = ANY($1) OR t.to_account_id = ANY($1)
          ORDER BY t.created_at DESC LIMIT 5`,
        [ids]
      );
      if (!rows.length) return "You have no transactions yet.";
      return "Your last 5 transactions:\n" + rows
        .map((r) => `• ${new Date(r.created_at).toLocaleDateString()} ${r.outgoing ? "−" : "+"}${money(r.amount_cents)} ${r.description || ""}`)
        .join("\n");
    }

    case "spending": {
      const { rows } = await db.query(
        `SELECT COALESCE(category, 'Other') AS category, SUM(amount_cents) AS total
           FROM transactions
          WHERE from_account_id = ANY($1) AND NOT to_account_id = ANY($1) AND status = 'completed' AND ${period.sql}
          GROUP BY 1 ORDER BY 2 DESC`,
        [ids]
      );
      if (!rows.length) return `You haven't spent anything ${period.label}.`;
      const total = rows.reduce((s, r) => s + Number(r.total), 0);
      return `You spent ${money(total)} ${period.label}:\n` +
        rows.map((r) => `• ${r.category}: ${money(r.total)}`).join("\n");
    }

    case "biggest": {
      const { rows } = await db.query(
        `SELECT amount_cents, description, category, created_at FROM transactions
          WHERE from_account_id = ANY($1) AND NOT to_account_id = ANY($1) AND status = 'completed' AND ${period.sql}
          ORDER BY amount_cents DESC LIMIT 1`,
        [ids]
      );
      if (!rows.length) return `No expenses found ${period.label}.`;
      const r = rows[0];
      return `Your biggest expense ${period.label} was ${money(r.amount_cents)}: ${r.description || r.category} on ${new Date(r.created_at).toLocaleDateString()}.`;
    }

    case "income": {
      const { rows } = await db.query(
        `SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS total FROM transactions
          WHERE to_account_id = ANY($1) AND NOT (from_account_id = ANY($1) AND from_account_id IS NOT NULL)
            AND status = 'completed' AND ${period.sql}`,
        [ids]
      );
      return `You received ${money(rows[0].total)} in ${rows[0].n} payment${rows[0].n === "1" ? "" : "s"} ${period.label}.`;
    }

    case "send":
      return "For safety I don't move money from chat. Open the Send Money tab, pick the recipient by email or account number, and confirm there.";

    case "security": {
      const { rows } = await db.query(
        `SELECT action, ip, created_at FROM audit_log
          WHERE user_id = $1 AND action IN ('login', 'login_failed')
          ORDER BY created_at DESC LIMIT 5`,
        [user.id]
      );
      if (!rows.length) return "No login activity recorded yet.";
      const failed = rows.filter((r) => r.action === "login_failed").length;
      return (failed ? `⚠️ ${failed} failed login attempt(s) recently.\n` : "No failed logins recently.\n") +
        rows.map((r) => `• ${new Date(r.created_at).toLocaleString()} ${r.action === "login" ? "Login" : "Failed login"} from ${r.ip || "unknown"}`).join("\n");
    }

    default:
      return "I didn't catch that. I can answer questions about your balance, spending, income, recent transactions and logins. Type \"help\" for examples.";
  }
}

module.exports = { answer, detectIntent };
