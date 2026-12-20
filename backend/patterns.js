// Learns a customer's sending habits from their transaction history:
// who they pay, how much (avg / max / typical), how often, and which payments repeat.

const DAY_MS = 86400000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mode = (xs) => {
  const c = new Map();
  xs.forEach((x) => c.set(x, (c.get(x) || 0) + 1));
  return [...c.entries()].sort((a, b) => b[1] - a[1])[0];
};
const ordinal = (n) => n + (["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10] || "th");

// Every outgoing payment to someone else, newest last.
async function outgoing(db, userId, sinceDays = 400) {
  const { rows } = await db.query(
    `SELECT t.id, t.amount_cents::bigint AS amount, t.created_at, t.category, t.description,
            tu.id AS user_id, tu.full_name, tu.business_name, tu.email, tu.customer_type, ta.id AS account_id
       FROM transactions t
       JOIN accounts fa ON fa.id = t.from_account_id
       JOIN accounts ta ON ta.id = t.to_account_id
       JOIN users tu ON tu.id = ta.user_id
      WHERE fa.user_id = $1 AND ta.user_id <> $1 AND t.status = 'completed'
        AND t.created_at >= now() - ($2 || ' days')::interval
      ORDER BY t.created_at`,
    [userId, sinceDays]
  );
  return rows.map((r) => ({ ...r, amount: Number(r.amount), created_at: new Date(r.created_at) }));
}

// Detects a regular rhythm in a list of payment dates.
function detectRecurring(payments) {
  if (payments.length < 3) return null;
  const dates = payments.map((p) => p.created_at.getTime());
  const gaps = dates.slice(1).map((d, i) => (d - dates[i]) / DAY_MS);
  const g = median(gaps);
  let kind = null;
  if (g >= 5.5 && g <= 8.5) kind = "weekly";
  else if (g >= 12 && g <= 16) kind = "every two weeks";
  else if (g >= 26 && g <= 35) kind = "monthly";
  if (!kind) return null;
  const consistent = gaps.filter((x) => Math.abs(x - g) <= Math.max(2, g * 0.2)).length / gaps.length;
  if (consistent < 0.7) return null;

  const amounts = payments.map((p) => p.amount);
  const typical = median(amounts);
  const steadyAmount = amounts.filter((a) => Math.abs(a - typical) <= typical * 0.15).length / amounts.length >= 0.6;
  // Varying amounts only count as a habit with plenty of evidence (e.g. a utility bill).
  if (!steadyAmount && payments.length < 6) return null;
  const last = payments[payments.length - 1].created_at;
  const next = new Date(last.getTime() + g * DAY_MS);
  let when;
  if (kind === "monthly") {
    const [day] = mode(payments.map((p) => p.created_at.getDate()));
    when = `around the ${ordinal(day)} of each month`;
    next.setDate(day);
    while (next - last < 15 * DAY_MS) next.setMonth(next.getMonth() + 1);
  } else {
    const [wd] = mode(payments.map((p) => p.created_at.getDay()));
    when = `usually on ${WEEKDAYS[wd]}s`;
  }
  return { kind, when, typical, steadyAmount, next, confidence: Math.round(consistent * 100) };
}

// Per-recipient summary, most-paid first.
function summarize(payments) {
  const byUser = new Map();
  for (const p of payments) {
    if (!byUser.has(p.user_id)) byUser.set(p.user_id, { user_id: p.user_id, account_id: p.account_id, name: p.business_name || p.full_name,
      full_name: p.full_name, business_name: p.business_name, email: p.email, customer_type: p.customer_type, payments: [] });
    byUser.get(p.user_id).payments.push(p);
  }
  const out = [];
  for (const u of byUser.values()) {
    const amounts = u.payments.map((p) => p.amount);
    const maxP = u.payments.reduce((a, b) => (b.amount > a.amount ? b : a));
    const [wd, wdCount] = mode(u.payments.map((p) => p.created_at.getDay()));
    out.push({
      ...u,
      count: amounts.length,
      sent_count: amounts.length,
      total: amounts.reduce((a, b) => a + b, 0),
      avg: Math.round(amounts.reduce((a, b) => a + b, 0) / amounts.length),
      median: Math.round(median(amounts)),
      max: maxP.amount,
      max_at: maxP.created_at,
      max_note: maxP.description,
      min: Math.min(...amounts),
      first: u.payments[0].created_at,
      last: u.payments[u.payments.length - 1].created_at,
      last_amount: u.payments[u.payments.length - 1].amount,
      favourite_day: wdCount / amounts.length >= 0.35 && amounts.length >= 4 ? WEEKDAYS[wd] : null,
      per_month: +(amounts.length / Math.max(1, (Date.now() - u.payments[0].created_at) / (30 * DAY_MS))).toFixed(1),
      recurring: detectRecurring(u.payments),
    });
  }
  return out.sort((a, b) => b.total - a.total);
}

async function people(db, userId) {
  return summarize(await outgoing(db, userId));
}

// Extra context for a transfer that is about to be sent.
async function checkTransfer(db, userId, toAccountId, amountCents, fromBalance) {
  const { rows: [to] } = await db.query(
    `SELECT u.id AS user_id, COALESCE(u.business_name, u.full_name) AS name FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.id = $1`,
    [toAccountId]
  );
  if (!to) return { warnings: [], notes: [] };
  if (to.user_id === userId) return { warnings: [], notes: ["Moving money between your own accounts."] };
  const all = await people(db, userId);
  const p = all.find((x) => x.user_id === to.user_id);
  const warnings = [], notes = [];
  const fmt = (c) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  if (!p) warnings.push(`You have never sent money to ${to.name} before. Double-check it's the right person.`);
  else {
    notes.push(`You've paid ${to.name} ${p.count} time${p.count === 1 ? "" : "s"}, ${fmt(p.avg)} on average, ${fmt(p.max)} at most.`);
    if (amountCents > p.max * 1.5 && amountCents - p.max > 2000)
      warnings.push(`This is ${(amountCents / p.max).toFixed(1)}× more than you've ever sent ${to.name} (previous max ${fmt(p.max)}).`);
    if (p.recurring) {
      const daysToNext = Math.round((p.recurring.next - Date.now()) / DAY_MS);
      if (Math.abs(daysToNext) <= 5) notes.push(`This matches your ${p.recurring.kind} payment to ${to.name} (${p.recurring.when}).`);
    }
  }
  if (fromBalance != null && amountCents > fromBalance * 0.5)
    warnings.push(`This uses ${Math.round((amountCents / fromBalance) * 100)}% of the money in that account.`);
  return { warnings, notes };
}

module.exports = { people, outgoing, summarize, detectRecurring, checkTransfer, ordinal, WEEKDAYS };
