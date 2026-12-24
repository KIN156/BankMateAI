// Local banking assistant. No external AI service: it understands people, amounts,
// dates and typos (nlu.js), learns sending habits (patterns.js) and answers from the
// customer's own data. Replies are { reply, actions?, suggestions? }; actions become buttons.

const nlu = require("./nlu");
const patterns = require("./patterns");

const money = (cents) =>
  (Number(cents) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const dateStr = (d) => new Date(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const dateTime = (d) => new Date(d).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const ago = (d) => {
  const days = Math.round((Date.now() - new Date(d)) / 86400000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 45 ? `${days} days ago` : `${Math.round(days / 30)} months ago`;
};
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

// Remembers the last person and any half-finished reminder per user (in memory).
const memory = new Map();
const ctxFor = (userId) => {
  if (!memory.has(userId)) memory.set(userId, {});
  return memory.get(userId);
};

// ---------- Periods ----------
function periodFrom(lower, fallback = "30d") {
  const now = new Date();
  const som = new Date(now.getFullYear(), now.getMonth(), 1);
  if (/\blast month\b/.test(lower)) return { label: "last month", from: new Date(som.getFullYear(), som.getMonth() - 1, 1), to: som };
  if (/\bthis month\b/.test(lower)) return { label: "this month", from: som, to: now };
  if (/\b(this|past|last) week\b|\b7 days\b/.test(lower)) return { label: "in the last 7 days", from: new Date(Date.now() - 7 * 864e5), to: now };
  if (/\b(this|past|last) year\b|\b12 months\b/.test(lower)) return { label: "in the last 12 months", from: new Date(Date.now() - 365 * 864e5), to: now };
  if (/\b(ever|all time|overall|in total|so far)\b/.test(lower) || fallback === "all") return { label: "so far", from: new Date(0), to: now };
  return { label: "in the last 30 days", from: new Date(Date.now() - 30 * 864e5), to: now };
}
const hasPeriod = (lower) => /\b(last month|this month|this week|past week|last week|7 days|this year|past year|last year|12 months)\b/.test(lower);

// ---------- Intent words (single words tolerate one typo) ----------
const W = {
  help: ["help", "what can you", "how do i", "commands", "what do you do"],
  greeting: [/^(hi|hello|hey|salam|assalam|good (morning|evening|afternoon))\b/],
  remind: ["remind", "reminder", "alert me", "dont let me forget", "don't let me forget", "notify me", "ping me", "nudge me", "tell me to", "set an alarm"],
  cancel: ["cancel", "delete", "remove", "stop", "clear"],
  pay: [/\b(send|pay|transfer|give)\b/],
  afford: ["afford", "enough money", "enough to", "enough for", "can i spend", "could i manage", "can i manage", "within budget", "within my budget"],
  pattern: ["pattern", "habit", "habits", "behaviour", "behavior", "who do i", "top people", "most often", "frequently", "who did i", "who i send", "who i pay", "contacts"],
  recurring: ["recurring", "regular", "subscription", "subscriptions", "repeat", "repeats", "every month", "bills", "upcoming payments", "due soon", "predict"],
  max: ["max", "maximum", "most", "biggest", "largest", "highest"],
  last: ["last time", "last payment", "latest", "when did", "most recent", "recently"],
  often: ["how often", "how many times", "frequency", "times"],
  total: ["how much", "total", "altogether", "sum", "spent on", "sent to"],
  avg: ["average", "usually", "typical", "normally", "avg"],
  balance: [/\b(balance|how much (money )?(do i have|is in|is left)|funds|money left)\b/],
  spending: ["spend", "spent", "spending", "expense", "expenses", "category", "categories", "cut back", "save money", "saving", "budget", "where does my money go"],
  income: ["income", "received", "got paid", "earn", "earned", "incoming", "deposit", "deposits", "salary"],
  recent: ["recent", "history", "transactions", "latest"],
  security: ["login", "logins", "security", "session", "suspicious", "fraud", "hacked"],
  lately: ["lately", "these days", "overdoing", "overdo", "overdid", "than usual", "than before", "than normal", "more than i", "too much", "too generous", "generous", "going up", "gone up",
    "go up", "going down", "gone down", "increase", "increasing", "trend", "compared", "compare", "overspending"],
  checkup: ["anything unusual", "unusual", "anything wrong", "should i worry", "worried", "worry", "everything ok", "everything okay",
    "everything alright", "checkup", "check up", "health check", "red flags", "red flag", "anything odd", "anything strange"],
};

const CATEGORY_WORDS = {
  Utilities: ["electric", "electricity", "power bill", "utility", "utilities", "gas bill", "water bill"],
  Groceries: ["grocer", "groceries", "supermarket"],
  Transport: ["taxi", "cab", "ride", "uber"],
  Dining: ["coffee", "cafe", "café"],
  Rent: ["rent", "the flat", "apartment"],
};

// Who a message is about: a name ("omer" → Omar), or a category word ("the electricity
// bill" → the business this customer actually pays for utilities). Shared with llm.js.
function findMentioned(msg, contacts, summary) {
  const named = nlu.findPerson(msg, contacts);
  if (named) return { contact: named, how: "name" };
  const cat = Object.entries(CATEGORY_WORDS).find(([, words]) => words.some((w) => new RegExp(`\\b${w}\\b`).test(msg.lower)))?.[0];
  if (!cat) return null;
  const top = summary.find((s) => s.payments.some((p) => p.category === cat));
  const contact = top && contacts.find((c) => c.user_id === top.user_id);
  return contact ? { contact, how: "category" } : null;
}

// ---------- Data helpers ----------
async function loadContacts(db, userId, summary) {
  const { rows } = await db.query(
    `SELECT DISTINCT ON (u.id) u.id AS user_id, u.full_name, u.business_name, u.email, u.customer_type, a.id AS account_id
       FROM users u JOIN accounts a ON a.user_id = u.id
      WHERE u.id <> $1 AND u.customer_type <> 'admin' AND a.status = 'active'
      ORDER BY u.id, a.id`,
    [userId]
  );
  const stats = new Map(summary.map((s) => [s.user_id, s]));
  return rows.map((r) => ({ ...r, ...(stats.get(r.user_id) || {}), sent_count: stats.get(r.user_id)?.count || 0 }));
}

async function createReminder(db, user, { title, amount, person, due, repeat, source = "chat" }) {
  const { rows: [r] } = await db.query(
    `INSERT INTO reminders (user_id, title, amount_cents, recipient_account_id, due_at, repeat, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [user.id, title, amount || null, person?.account_id || null, due, repeat || "none", source]
  );
  return r;
}

function reminderTitle(msg, person, amount) {
  if (person) return `Pay ${person.business_name || person.full_name}${amount ? " " + money(amount) : ""}`;
  const t = msg.text
    .replace(/^\s*(please\s+)?(\w{4,8})\s+me\b\s*(to|about|that)?\s*/i, (m, _p, w) => (nlu.editDistance(w.toLowerCase(), "remind") <= 2 ? "" : m))
    .replace(/^(please\s+)?(can you\s+)?((set|add|create|make)\s+(a\s+|an\s+)?(reminder|alert)\s*(to|for|about)?|remind\s+me\b\s*(to|about|that)?|alert me (to|about)?|don'?t let me forget (to)?)\s*/i, "")
    .replace(/\b(today|tonight|tomorrow|next (week|month)|in \d+ \w+|on (the )?\d{1,2}(st|nd|rd|th)?|every (week|month|\w+day)|(on |next |this )?(mon|tues|wednes|thurs|fri|satur|sun)day|at \d{1,2}(:\d{2})?\s*(am|pm)?|\d{1,2}(:\d{2})?\s*(am|pm)|monthly|weekly)\b/gi, "")
    .replace(/\s{2,}/g, " ").trim().replace(/[.!?,]+$/, "")
    .replace(/^(to|about|that|for)\s+/i, "");
  // Nothing left but filler ("set a reminder", "remind me", "please") → no title yet.
  if (!t || /^(please|a|an|the|one|something|reminder|for me|pls|plz)?$/i.test(t)) return null;
  return t[0].toUpperCase() + t.slice(1);
}

function reminderAction(p, name) {
  return {
    label: `Remind me before next payment to ${name}`, type: "create_reminder",
    reminder: {
      title: `Pay ${name}${p.recurring.steadyAmount ? " " + money(p.recurring.typical) : ""}`,
      amount_cents: p.recurring.steadyAmount ? p.recurring.typical : null,
      recipient_account_id: p.account_id,
      due_at: new Date(Math.max(p.recurring.next.getTime() - 864e5, Date.now() + 3600e3)),
      repeat: p.recurring.kind === "weekly" ? "weekly" : p.recurring.kind === "monthly" ? "monthly" : "none",
    },
  };
}

function personLine(p) {
  const lines = [
    `You've sent ${p.name} ${money(p.total)} over ${plural(p.count, "payment")} (since ${dateStr(p.first)}).`,
    `• Average ${money(p.avg)}, typical ${money(p.median)}, smallest ${money(p.min)}`,
    `• Most you've ever sent: ${money(p.max)} on ${dateStr(p.max_at)}${p.max_note ? ` (“${p.max_note}”)` : ""}`,
    `• Last payment: ${money(p.last_amount)} ${ago(p.last)}`,
    `• About ${p.per_month} ${Number(p.per_month) === 1 ? "payment" : "payments"} a month${p.favourite_day ? `, often on ${p.favourite_day}s` : ""}`,
  ];
  if (p.recurring) lines.push(`• Looks ${p.recurring.kind}: ${p.recurring.when}${p.recurring.steadyAmount ? `, usually ${money(p.recurring.typical)}` : ""}. Next expected ${dateStr(p.recurring.next)}.`);
  return lines.join("\n");
}

const listReminders = (db, userId) => db.query(
  `SELECT r.*, COALESCE(u.business_name, u.full_name) AS recipient FROM reminders r
     LEFT JOIN accounts a ON a.id = r.recipient_account_id LEFT JOIN users u ON u.id = a.user_id
    WHERE r.user_id = $1 AND r.status = 'pending' ORDER BY r.due_at`, [userId]).then((r) => r.rows);

// ---------- Main ----------
// ---------- Judgement answers: recent vs usual, and an account checkup ----------
// "Recent" is the last 30 days; "usual" is the monthly average of the 90 days before that.
const DAY = 864e5;
function recentVsUsual(list, now = Date.now()) {
  const recent = list.filter((p) => p.created_at > now - 30 * DAY);
  const before = list.filter((p) => p.created_at <= now - 30 * DAY && p.created_at > now - 120 * DAY);
  const sum = (l) => l.reduce((s, p) => s + p.amount, 0);
  const r = sum(recent), u = Math.round(sum(before) / 3);
  const ratio = u ? r / u : null;
  const verdict = ratio === null ? (r ? "new" : "none") : ratio > 1.5 ? "more" : ratio < 0.67 ? "less" : "usual";
  return { recent, recentTotal: r, usualMonthly: u, ratio, verdict };
}
const verdictText = (v) => ({ more: "more than usual", less: "less than usual", usual: "about your usual", new: "all of it recent (nothing in the 3 months before)", none: "nothing recently" })[v];
const pct = (ratio) => `${Math.abs(Math.round((ratio - 1) * 100))}% ${ratio >= 1 ? "above" : "below"}`;

function personTrend(p, name, allPayments) {
  const t = recentVsUsual(p.payments);
  const spentRecently = allPayments.filter((x) => x.created_at > Date.now() - 30 * DAY).reduce((s, x) => s + x.amount, 0);
  const lines = [
    t.recentTotal
      ? `In the last 30 days you sent ${name} ${money(t.recentTotal)} (${plural(t.recent.length, "payment")}). Before that you averaged ${money(t.usualMonthly)} a month.`
      : `You haven't sent ${name} anything in the last 30 days. Before that you averaged ${money(t.usualMonthly)} a month.`,
  ];
  if (t.verdict === "more" || t.verdict === "less") lines.push(`So that's ${verdictText(t.verdict)}: ${pct(t.ratio)} your normal.`);
  else lines.push(`So that's ${verdictText(t.verdict)}.`);
  if (t.recentTotal && spentRecently) lines.push(`${name} got ${Math.round((t.recentTotal / spentRecently) * 100)}% of everything you paid out in the last 30 days.`);
  lines.push(`Most you've ever sent them: ${money(p.max)}${p.max_note ? ` (“${p.max_note}”)` : ""}.`);
  return lines.join("\n");
}

function spendingTrend(allPayments) {
  const t = recentVsUsual(allPayments);
  if (!t.usualMonthly) return `You spent ${money(t.recentTotal)} in the last 30 days. There isn't enough history before that to compare.`;
  const lines = [`You spent ${money(t.recentTotal)} in the last 30 days, against a usual ${money(t.usualMonthly)} a month: ${verdictText(t.verdict)}${t.verdict === "more" || t.verdict === "less" ? ` (${pct(t.ratio)})` : ""}.`];
  const cats = [...new Set(allPayments.map((p) => p.category || "Other"))].map((c) => {
    const ct = recentVsUsual(allPayments.filter((p) => (p.category || "Other") === c));
    return { c, diff: ct.recentTotal - ct.usualMonthly, ...ct };
  }).filter((x) => Math.abs(x.diff) >= 3000 && (x.verdict === "more" || x.verdict === "less" || x.verdict === "new"));
  const up = cats.filter((x) => x.diff > 0).sort((a, b) => b.diff - a.diff).slice(0, 3);
  const down = cats.filter((x) => x.diff < 0).sort((a, b) => a.diff - b.diff).slice(0, 3);
  if (up.length) lines.push("Up:\n" + up.map((x) => `• ${x.c}: ${money(x.recentTotal)} vs usual ${money(x.usualMonthly)}`).join("\n"));
  if (down.length) lines.push("Down:\n" + down.map((x) => `• ${x.c}: ${money(x.recentTotal)} vs usual ${money(x.usualMonthly)}`).join("\n"));
  if (!up.length && !down.length) lines.push("No category moved much.");
  return lines.join("\n");
}

async function checkup(db, user, { allPayments, summary, totalBalance }) {
  const now = Date.now();
  const flags = [], fine = [];
  // 1. Failed logins in the last 7 days
  const { rows: [lg] } = await db.query(
    `SELECT COUNT(*) FILTER (WHERE action = 'login_failed')::int AS failed FROM audit_log
      WHERE user_id = $1 AND created_at > now() - interval '7 days'`, [user.id]);
  (lg.failed ? flags : fine).push(lg.failed ? `${plural(lg.failed, "failed login attempt")} in the last 7 days. If that wasn't you, change your password.` : "No failed logins in the last 7 days.");
  // 2. Payments in the last 30 days far above what you normally send that payee, or big first payments
  const odd = [];
  for (const p of allPayments.filter((x) => x.created_at > now - 30 * DAY)) {
    const earlier = allPayments.filter((x) => x.user_id === p.user_id && x.created_at < p.created_at).map((x) => x.amount).sort((a, b) => a - b);
    const mid = Math.floor(earlier.length / 2);
    const med = earlier.length ? (earlier.length % 2 ? earlier[mid] : Math.round((earlier[mid - 1] + earlier[mid]) / 2)) : null;
    if (med === null && p.amount >= 10000) odd.push(`${money(p.amount)} to ${p.business_name || p.full_name} on ${dateStr(p.created_at)}: first ever payment to them`);
    else if (med !== null && earlier.length >= 2 && p.amount >= 5000 && p.amount > med * 2.5) odd.push(`${money(p.amount)} to ${p.business_name || p.full_name} on ${dateStr(p.created_at)}: you usually send ${money(med)}`);
  }
  if (odd.length) flags.push("Payments that stand out:\n" + odd.slice(0, 4).map((o) => `  – ${o}`).join("\n"));
  else fine.push("No unusual payments in the last 30 days.");
  // 3. Spending vs usual
  const t = recentVsUsual(allPayments);
  if (t.verdict === "more") flags.push(`Spending is ${pct(t.ratio)} usual: ${money(t.recentTotal)} in 30 days vs ${money(t.usualMonthly)} a month normally.`);
  else fine.push(`Spending is ${verdictText(t.verdict)} (${money(t.recentTotal)} in the last 30 days).`);
  // 4. Reminders overdue, and whether the balance covers what's coming
  const { rows: [rm] } = await db.query(
    `SELECT COUNT(*) FILTER (WHERE due_at < now())::int AS overdue,
            COALESCE(SUM(amount_cents) FILTER (WHERE due_at < now() + interval '30 days'), 0)::bigint AS due
       FROM reminders WHERE user_id = $1 AND status = 'pending'`, [user.id]);
  if (rm.overdue) flags.push(`${plural(rm.overdue, "reminder")} overdue.`);
  const upcomingRepeats = summary.filter((p) => p.recurring && p.recurring.next < new Date(now + 30 * DAY)).reduce((s, p) => s + p.recurring.typical, 0);
  const needed = Math.max(Number(rm.due), upcomingRepeats) + t.usualMonthly;
  if (totalBalance < needed) flags.push(`Your balance (${money(totalBalance)}) may not cover the next month: about ${money(needed)} of usual spending and upcoming payments.`);
  else fine.push(`Your balance covers the next month (about ${money(needed)} expected).`);

  const reply = (flags.length ? `Account checkup: ${plural(flags.length, "thing")} to look at.\n` + flags.map((f) => `⚠️ ${f}`).join("\n") + "\n" : "Account checkup: all clear.\n")
    + fine.map((f) => `✅ ${f}`).join("\n");
  const actions = [{ label: "Open Security log", type: "open", page: "activity" }];
  if (rm.overdue) actions.push({ label: "Open Reminders", type: "open", page: "reminders" });
  return { reply, actions };
}

async function answer(db, user, text) {
  const msg = nlu.parse(text);
  const lower = msg.lower;
  const ctx = ctxFor(user.id);
  const first = user.full_name.split(" ")[0];

  const { rows: accts } = await db.query(
    "SELECT id, account_number, account_type, nickname, balance_cents FROM accounts WHERE user_id = $1 ORDER BY id",
    [user.id]
  );
  const ids = accts.map((a) => a.id);
  const totalBalance = accts.reduce((s, a) => s + Number(a.balance_cents), 0);
  const allPayments = await patterns.outgoing(db, user.id);
  const summary = patterns.summarize(allPayments);
  const contacts = await loadContacts(db, user.id, summary);

  const mentioned = findMentioned(msg, contacts, summary)?.contact || null;
  const pronoun = /\b(him|her|them|they|that person|same person|what about|and the|how about)\b/.test(lower);
  const person = mentioned || (pronoun && ctx.person ? contacts.find((c) => c.user_id === ctx.person) : null);
  if (mentioned) ctx.person = mentioned.user_id;
  const amount = nlu.parseAmount(lower, { loose: nlu.has(msg, W.remind) || nlu.has(msg, W.pay) || nlu.has(msg, W.afford) });
  const when = nlu.parseWhen(lower);

  // --- Finish a reminder we asked "what?" about ---
  if (ctx.pending?.needsWhat && !nlu.has(msg, W.cancel)) {
    const p = ctx.pending;
    ctx.pending = null;
    const title = reminderTitle(msg, person, amount) || msg.text.trim().replace(/^./, (c) => c.toUpperCase()).slice(0, 120);
    const due = when.found ? when.due : p.due;
    const repeat = when.found && when.repeat !== "none" ? when.repeat : p.repeat;
    if (!due) {
      ctx.pending = { title, amount, person, repeat };
      return { reply: `Got it: “${title}”. When should I remind you? (e.g. in 30 minutes, tomorrow at 9am, Friday, every month on the 1st)` };
    }
    const r = await createReminder(db, user, { title, amount, person, due, repeat });
    return {
      reply: `Done. I'll remind you to “${r.title}” on ${dateTime(r.due_at)}${r.repeat !== "none" ? `, repeating ${r.repeat}` : ""}. It will pop up here in the chat when it's due.`,
      actions: [{ label: "Undo", type: "cancel_reminder", id: r.id }, { label: "See reminders", type: "open", page: "reminders" }],
    };
  }

  // --- Finish a reminder we asked "when?" about ---
  if (ctx.pending && when.found && !nlu.has(msg, W.cancel)) {
    const p = ctx.pending;
    ctx.pending = null;
    const r = await createReminder(db, user, { ...p, due: when.due, repeat: when.repeat !== "none" ? when.repeat : p.repeat });
    return {
      reply: `Done. I'll remind you to “${r.title}” on ${dateTime(r.due_at)}${r.repeat !== "none" ? `, repeating ${r.repeat}` : ""}. It will pop up here in the chat when it's due.`,
      actions: [{ label: "Undo", type: "cancel_reminder", id: r.id }, { label: "See reminders", type: "open", page: "reminders" }],
    };
  }
  ctx.pending = null;

  // --- Greeting / help ---
  if (nlu.has(msg, W.greeting) && msg.tokens.length <= 4)
    return { reply: `Hi ${first}! I can track who you pay and how much, spot repeat payments, set reminders, and answer questions about your balance and spending. Type "help" for ideas.` };
  if (nlu.has(msg, W.help) && !person)
    return {
      reply: [
        "Here's what I can do:",
        "People & patterns",
        "• What's the most I've sent to Omar?",
        "• How often do I pay Sara? / When did I last pay her?",
        "• What's my sending pattern? / Who do I pay the most?",
        "• Which payments repeat every month?",
        "Reminders",
        "• Remind me to pay Omar $50 on Friday",
        "• Remind me every month on the 1st to pay rent $400",
        "• Show my reminders / Cancel reminder 2",
        "Money",
        "• What's my balance? / Can I afford $500?",
        "• How much did I spend last month? / Biggest expense this month",
        "• Income this week / Recent transactions / Any failed logins?",
      ].join("\n"),
    };

  // --- Reminders: cancel ---
  if (nlu.has(msg, W.remind) && nlu.has(msg, W.cancel)) {
    const pending = await listReminders(db, user.id);
    const idMatch = lower.match(/#?\b(\d{1,6})\b/);
    let target = idMatch ? pending.find((r) => r.id === Number(idMatch[1])) : null;
    if (!target && person) target = pending.find((r) => r.recipient === (person.business_name || person.full_name));
    if (!target && /\b(all|every)\b/.test(lower)) {
      await db.query("UPDATE reminders SET status = 'cancelled' WHERE user_id = $1 AND status = 'pending'", [user.id]);
      return { reply: `Cancelled all ${plural(pending.length, "reminder")}.` };
    }
    if (!target && pending.length === 1) target = pending[0];
    if (!target)
      return {
        reply: pending.length ? "Which one? Tap to cancel:" : "You have no reminders to cancel.",
        actions: pending.slice(0, 6).map((r) => ({ label: `✕ ${r.title} (${dateStr(r.due_at)})`, type: "cancel_reminder", id: r.id })),
      };
    await db.query("UPDATE reminders SET status = 'cancelled' WHERE id = $1 AND user_id = $2", [target.id, user.id]);
    return { reply: `Cancelled the reminder “${target.title}” (${dateStr(target.due_at)}).` };
  }

  // --- Reminders: create or list ---
  // "remnd me", "remid me", "reminde me" still count as "remind me"
  const typoRemindMe = msg.tokens.some((t, i) => msg.tokens[i + 1] === "me" && t.length >= 4 && nlu.editDistance(t, "remind") <= 2);
  const createAsk = typoRemindMe || /\b(remind me|set (a |an )?(reminder|alert)|alert me|notify me|don'?t let me forget|add (a )?reminder)\b/.test(lower) ||
    (nlu.has(msg, W.remind) && when.found && !/\b(show|list|my reminders|what reminders)\b/.test(lower));
  if (nlu.has(msg, W.remind) && !createAsk) {
    const rows = (await listReminders(db, user.id)).slice(0, 10);
    if (!rows.length) return { reply: "You have no upcoming reminders. Try “Remind me to pay Omar $50 on Friday”.", actions: [{ label: "Open Reminders", type: "open", page: "reminders" }] };
    return {
      reply: "Your upcoming reminders:\n" + rows.map((r) => `#${r.id} ${r.title}: ${dateTime(r.due_at)}${r.repeat !== "none" ? ` (${r.repeat})` : ""}${new Date(r.due_at) < new Date() ? " ⚠️ overdue" : ""}`).join("\n"),
      actions: [{ label: "Open Reminders", type: "open", page: "reminders" }],
    };
  }
  if (createAsk) {
    const draft = { title: reminderTitle(msg, person, amount), amount, person, repeat: when.repeat };
    if (!draft.title) {
      ctx.pending = { needsWhat: true, due: when.found ? when.due : null, repeat: when.repeat };
      return { reply: `Sure. What should I remind you about${when.found ? ` on ${dateTime(when.due)}` : ", and when"}? For example “pay Omar $50 on Friday” or “call the bank tomorrow at 10am”.` };
    }
    if (person && !amount && person.recurring?.steadyAmount) {
      draft.amount = person.recurring.typical; // suggest their usual amount
      draft.title = reminderTitle(msg, person, draft.amount);
    }
    if (!when.found) {
      ctx.pending = draft;
      return { reply: `Sure. When should I remind you to “${draft.title}”? (e.g. tomorrow at 9am, Friday, on the 1st, every month on the 5th)` };
    }
    const r = await createReminder(db, user, { ...draft, due: when.due });
    const extra = person && person.count
      ? `\nFor reference: you usually send ${person.name} ${money(person.median)} (most ever ${money(person.max)}).`
      : person ? `\nNote: you haven't sent money to ${person.business_name || person.full_name} before.` : "";
    return {
      reply: `Done. I'll remind you to “${r.title}” on ${dateTime(r.due_at)}${r.repeat !== "none" ? `, repeating ${r.repeat}` : ""}. It will pop up here in the chat when it's due.${extra}`,
      actions: [{ label: "Undo", type: "cancel_reminder", id: r.id }, { label: "See reminders", type: "open", page: "reminders" }],
    };
  }

  // --- "Send Omar $50": prepare, never execute from chat ---
  if (nlu.has(msg, W.pay) && !nlu.has(msg, W.max) && !/\b(how|when|did|do i|have i|often|times|much|average|pattern|who)\b/.test(lower) && (person || amount)) {
    if (!person) return { reply: `Who should I send ${money(amount)} to? Say their name, or use the Send Money screen.` };
    const name = person.business_name || person.full_name;
    const notes = [];
    if (person.count) notes.push(`You usually send ${name} ${money(person.median)}; the most was ${money(person.max)}.`);
    else notes.push(`You've never sent money to ${name} before.`);
    if (amount && person.count && amount > person.max * 1.5) notes.push(`⚠️ ${money(amount)} is well above your usual for ${name}.`);
    return {
      reply: `I've prepared ${amount ? money(amount) + " " : "a payment "}to ${name}. For safety I don't send money from chat. Review and confirm it on the Send Money screen.\n${notes.join("\n")}`,
      actions: [{ label: `Review transfer to ${name}`, type: "prefill_transfer", to_account_id: person.account_id, to_label: name, amount: amount ? amount / 100 : "" }],
    };
  }

  // --- Can I afford ---
  if (nlu.has(msg, W.afford)) {
    const { rows: [up] } = await db.query(
      `SELECT COALESCE(SUM(amount_cents),0)::bigint AS due FROM reminders WHERE user_id = $1 AND status='pending' AND due_at < now() + interval '30 days'`, [user.id]);
    const last30 = allPayments.filter((p) => p.created_at > Date.now() - 30 * 864e5).reduce((s, p) => s + p.amount, 0);
    const due = Number(up.due);
    const spare = totalBalance - due;
    if (!amount) return { reply: `You have ${money(totalBalance)}. ${due ? `${money(due)} is set aside for reminders due in the next 30 days, leaving ${money(spare)}. ` : ""}You spent ${money(last30)} in the last 30 days.` };
    const left = spare - amount;
    return {
      reply: left >= last30
        ? `Yes. After ${money(amount)} you'd still have ${money(left)}${due ? " (after upcoming reminders)" : ""}, which covers a typical month of spending (${money(last30)}).`
        : left >= 0
          ? `You can, but it's tight: you'd have ${money(left)} left, less than your typical monthly spending of ${money(last30)}${due ? ` (and ${money(due)} of reminders are due soon)` : ""}.`
          : `Not right now. You'd be ${money(-left)} short${due ? ` once your upcoming reminders (${money(due)}) are counted` : ""}.`,
    };
  }

  // --- Recurring / predicted payments ---
  if (nlu.has(msg, W.recurring) && !person) {
    const rec = summary.filter((p) => p.recurring);
    if (!rec.length) return { reply: "I haven't spotted any regular payments yet. I need at least 3 payments to the same person at a steady rhythm." };
    const existing = await listReminders(db, user.id);
    const have = new Set(existing.map((r) => r.recipient_account_id).filter(Boolean));
    return {
      reply: "Payments that repeat:\n" + rec.map((p) =>
        `• ${p.name}: ${p.recurring.kind}, ${p.recurring.when}, ${p.recurring.steadyAmount ? `about ${money(p.recurring.typical)}` : `${money(p.min)}–${money(p.max)}`}. Next expected ${dateStr(p.recurring.next)}.`).join("\n"),
      actions: rec.filter((p) => !have.has(p.account_id)).slice(0, 4).map((p) => reminderAction(p, p.name)),
    };
  }

  // --- Overall sending pattern ---
  if (nlu.has(msg, W.pattern) && !person) {
    const period = periodFrom(lower, "all");
    const inRange = patterns.summarize(allPayments.filter((p) => p.created_at >= period.from && p.created_at <= period.to));
    if (!inRange.length) return { reply: `You haven't sent any money ${period.label}.` };
    const people = inRange.filter((p) => p.customer_type === "personal");
    const shops = inRange.filter((p) => p.customer_type !== "personal");
    const byCount = [...inRange].sort((a, b) => b.count - a.count)[0];
    const byMax = [...inRange].sort((a, b) => b.max - a.max)[0];
    const dayCounts = new Map();
    allPayments.forEach((p) => dayCounts.set(p.created_at.getDay(), (dayCounts.get(p.created_at.getDay()) || 0) + 1));
    const busiest = [...dayCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const lines = [
      `Your sending pattern (${period.label}):`,
      `• Most money to: ${inRange[0].name} (${money(inRange[0].total)})`,
      `• Most often: ${byCount.name} (${byCount.count} payments)`,
      `• Single biggest payment: ${money(byMax.max)} to ${byMax.name}`,
      `• You send money most on ${patterns.WEEKDAYS[busiest]}s`,
    ];
    if (people.length) lines.push("People:\n" + people.slice(0, 5).map((p) => `  – ${p.name}: ${p.count}× · total ${money(p.total)} · avg ${money(p.avg)} · max ${money(p.max)}`).join("\n"));
    if (shops.length) lines.push("Businesses:\n" + shops.slice(0, 5).map((p) => `  – ${p.name}: ${p.count}× · total ${money(p.total)} · avg ${money(p.avg)}`).join("\n"));
    const rec = inRange.filter((p) => p.recurring);
    if (rec.length) lines.push(`Repeat payments spotted: ${rec.map((p) => `${p.name} (${p.recurring.kind})`).join(", ")}. Ask “which payments repeat?” to set reminders.`);
    return { reply: lines.join("\n"), actions: [{ label: "See people in Insights", type: "open", page: "insights" }] };
  }

  // --- Account checkup: "anything unusual?", "should I worry?" ---
  if (nlu.has(msg, W.checkup) && !person) return checkup(db, user, { allPayments, summary, totalBalance });

  // --- Questions about one person ---
  if (person) {
    const name = person.business_name || person.full_name;
    const p = summary.find((s) => s.user_id === person.user_id);
    const { rows: [inc] } = await db.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(t.amount_cents),0)::bigint AS total, MAX(t.created_at) AS last
         FROM transactions t JOIN accounts fa ON fa.id = t.from_account_id JOIN accounts ta ON ta.id = t.to_account_id
        WHERE fa.user_id = $1 AND ta.user_id = $2 AND t.status = 'completed'`, [person.user_id, user.id]);
    if (!p) {
      return {
        reply: `You haven't sent any money to ${name}.${inc.n ? ` They've sent you ${money(inc.total)} over ${plural(inc.n, "payment")} (last ${ago(inc.last)}).` : ""}`,
        actions: [{ label: `Send money to ${name}`, type: "prefill_transfer", to_account_id: person.account_id, to_label: name, amount: "" }],
      };
    }
    let list = p.payments, lbl = "";
    if (hasPeriod(lower)) {
      const per = periodFrom(lower);
      list = p.payments.filter((x) => x.created_at >= per.from && x.created_at <= per.to);
      lbl = ` ${per.label}`;
      if (!list.length) return { reply: `You didn't send ${name} anything${lbl}.` };
    }
    const sum = list.reduce((s, x) => s + x.amount, 0);
    const maxP = list.reduce((a, b) => (b.amount > a.amount ? b : a));

    let reply;
    if (nlu.has(msg, W.lately) && !lbl) reply = personTrend(p, name, allPayments);
    else if (nlu.has(msg, W.max))
      reply = `The most you've sent ${name}${lbl} is ${money(maxP.amount)}, on ${dateStr(maxP.created_at)}${maxP.description ? ` (“${maxP.description}”)` : ""}. Your typical payment to them is ${money(p.median)}.`;
    else if (nlu.has(msg, W.often))
      reply = `You've paid ${name} ${plural(list.length, "time")}${lbl || " so far"}, about ${p.per_month} a month${p.favourite_day ? `, most often on ${p.favourite_day}s` : ""}.${p.recurring ? ` It looks ${p.recurring.kind} (${p.recurring.when}).` : ""}`;
    else if (nlu.has(msg, W.last))
      reply = `Your last payment to ${name} was ${money(p.last_amount)} on ${dateStr(p.last)} (${ago(p.last)}).${p.recurring ? ` Based on your pattern the next one is due around ${dateStr(p.recurring.next)}.` : ""}`;
    else if (nlu.has(msg, W.avg))
      reply = `You usually send ${name} ${money(p.median)} (average ${money(p.avg)}, range ${money(p.min)}–${money(p.max)}).`;
    else if (nlu.has(msg, W.total) || lbl)
      reply = person.customer_type === "business"
        ? `You've spent ${money(sum)} at ${name}${lbl || " in total"} across ${plural(list.length, "payment")}.`
        : `You've sent ${name} ${money(sum)}${lbl || " in total"} across ${plural(list.length, "payment")}.`;
    else reply = personLine(p);
    // A bare summary means we recognised the person but not the question ("am I too generous with Omar?").
    const generic = !lbl && !nlu.has(msg, [...W.max, ...W.often, ...W.last, ...W.avg, ...W.total, ...W.lately]) && msg.tokens.length > 3
      && !/\b(tell me about|what about|how about|info on|details on|summary|overview)\b/.test(lower);
    if (inc.n && !lbl && !nlu.has(msg, W.max)) reply += `\n${name} has sent you ${money(inc.total)} over ${plural(inc.n, "payment")}.`;

    const actions = [];
    if (p.recurring) actions.push(reminderAction(p, name));
    actions.push({ label: `Send money to ${name}`, type: "prefill_transfer", to_account_id: p.account_id, to_label: name, amount: "" });
    return { reply, actions, ...(generic ? { confidence: "low" } : {}) };
  }

  // --- Account-level questions ---
  if (nlu.has(msg, W.lately) && !hasPeriod(lower)) return { reply: spendingTrend(allPayments), actions: [{ label: "Open Insights", type: "open", page: "insights" }] };

  if (nlu.has(msg, W.balance)) {
    const lines = accts.map((a) => `• ${a.nickname || a.account_type} (…${a.account_number.slice(-4)}): ${money(a.balance_cents)}`);
    return { reply: `You have ${money(totalBalance)} across ${plural(accts.length, "account")}:\n${lines.join("\n")}` };
  }

  if (nlu.has(msg, W.max) && nlu.has(msg, ["expense", "expenses", "payment", "spend", "spent", "purchase", "transaction", "bought", "buy"])) {
    const per = periodFrom(lower);
    const list = allPayments.filter((p) => p.created_at >= per.from && p.created_at <= per.to);
    if (!list.length) return { reply: `No payments found ${per.label}.` };
    const top = list.reduce((a, b) => (b.amount > a.amount ? b : a));
    return { reply: `Your biggest payment ${per.label} was ${money(top.amount)} to ${top.business_name || top.full_name}${top.description && top.description !== top.business_name ? ` (“${top.description}”)` : ""} on ${dateStr(top.created_at)}.` };
  }

  if (nlu.has(msg, W.spending)) {
    const per = periodFrom(lower);
    const list = allPayments.filter((p) => p.created_at >= per.from && p.created_at <= per.to);
    if (!list.length) return { reply: `You haven't spent anything ${per.label}.` };
    const cats = new Map();
    list.forEach((p) => cats.set(p.category || "Other", (cats.get(p.category || "Other") || 0) + p.amount));
    const total = list.reduce((s, p) => s + p.amount, 0);
    const prevFrom = new Date(per.from.getTime() - (per.to - per.from));
    const prev = allPayments.filter((p) => p.created_at >= prevFrom && p.created_at < per.from).reduce((s, p) => s + p.amount, 0);
    const trend = prev ? ` That's ${total > prev ? "up" : "down"} ${Math.abs(Math.round(((total - prev) / prev) * 100))}% on the period before (${money(prev)}).` : "";
    return {
      reply: `You spent ${money(total)} ${per.label}.${trend}\n` +
        [...cats.entries()].sort((a, b) => b[1] - a[1]).map(([c, v]) => `• ${c}: ${money(v)} (${Math.round((v / total) * 100)}%)`).join("\n"),
    };
  }

  if (nlu.has(msg, W.income)) {
    const per = periodFrom(lower);
    const { rows } = await db.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(t.amount_cents), 0)::bigint AS total FROM transactions t
         LEFT JOIN accounts fa ON fa.id = t.from_account_id
        WHERE t.to_account_id = ANY($1) AND (fa.user_id IS NULL OR fa.user_id <> $2)
          AND t.status = 'completed' AND t.created_at >= $3 AND t.created_at <= $4`,
      [ids, user.id, per.from, per.to]
    );
    return { reply: `You received ${money(rows[0].total)} in ${plural(rows[0].n, "payment")} ${per.label}.` };
  }

  if (nlu.has(msg, W.recent)) {
    const { rows } = await db.query(
      `SELECT t.amount_cents, t.description, t.created_at, t.from_account_id = ANY($1) AS outgoing
         FROM transactions t WHERE t.from_account_id = ANY($1) OR t.to_account_id = ANY($1)
        ORDER BY t.created_at DESC LIMIT 5`, [ids]);
    if (!rows.length) return { reply: "You have no transactions yet." };
    return { reply: "Your last 5 transactions:\n" + rows.map((r) => `• ${dateStr(r.created_at)} ${r.outgoing ? "−" : "+"}${money(r.amount_cents)} ${r.description || ""}`).join("\n") };
  }

  if (nlu.has(msg, W.security)) {
    const { rows } = await db.query(
      `SELECT action, ip, created_at FROM audit_log WHERE user_id = $1 AND action IN ('login', 'login_failed')
        ORDER BY created_at DESC LIMIT 5`, [user.id]);
    if (!rows.length) return { reply: "No login activity recorded yet." };
    const failed = rows.filter((r) => r.action === "login_failed").length;
    return {
      reply: (failed ? `⚠️ ${failed} failed login attempt(s) recently.\n` : "No failed logins recently.\n") +
        rows.map((r) => `• ${dateTime(r.created_at)} ${r.action === "login" ? "Login" : "Failed login"} from ${r.ip || "unknown"}`).join("\n"),
      actions: [{ label: "Open Security log", type: "open", page: "activity" }],
    };
  }

  const friend = summary.find((s) => s.customer_type === "personal");
  return {
    understood: false,
    reply: "I didn't quite get that. Try one of these, or type “help”:",
    suggestions: ["What's my sending pattern?", friend ? `Most I've sent to ${friend.full_name.split(" ")[0]}` : "What's my balance?", "Which payments repeat?", "Show my reminders"],
  };
}

module.exports = { answer, loadContacts, createReminder, listReminders, reminderAction, findMentioned };
