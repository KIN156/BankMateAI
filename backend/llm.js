// Local AI understanding for the assistant. A small model running in Ollama on this
// machine reads the question (any wording, typos, follow-ups) and picks WHAT to look up:
// which tool, which person, which period. The answer itself is then produced by the
// tested rule-based code (assistant.js) from the database, so the model never states a
// number or a fact on its own. Nothing is sent to an external AI service.

const nlu = require("./nlu");
const rules = require("./assistant");
const patterns = require("./patterns");

const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const MODEL = process.env.OLLAMA_MODEL || "qwen2.5:3b";
const TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS) || 60000;
const MAX_CALLS = 2;

const day = (d) => new Date(d).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

// ---------- What the model can ask for ----------
const PERIOD = { type: "string", enum: ["last_7_days", "last_30_days", "this_month", "last_month", "last_12_months", "all_time"],
  description: "Time range. Leave out unless the user mentions one." };
const TOOLS = [
  { name: "person", description: "A question about ONE person or business the user pays or gets paid by (how much, most/max, how often, last time, usual amount, or just 'tell me about / am I generous with X').",
    parameters: { name: { type: "string", description: "Name as written, even misspelled. Resolve 'him/her' from the conversation." },
      aspect: { type: "string", enum: ["summary", "max", "how_often", "last", "total", "usual"], description: "What they want to know; summary if unclear or a judgement question" },
      period: PERIOD }, required: ["name"] },
  { name: "sending_pattern", description: "Who the user pays most / most often, habits, top recipients, comparing people.", parameters: { period: PERIOD } },
  { name: "repeat_payments", description: "Regular, recurring, subscription or bill-like payments and when the next ones are due.", parameters: {} },
  { name: "spending", description: "How much was spent and on what categories; trend up/down; where to cut back; saving money.", parameters: { period: PERIOD } },
  { name: "biggest_payment", description: "The single largest payment or expense.", parameters: { period: PERIOD } },
  { name: "income", description: "Money received: salary, deposits, transfers in.", parameters: { period: PERIOD } },
  { name: "balance", description: "How much money the user has now.", parameters: {} },
  { name: "recent_transactions", description: "Latest transactions / history.", parameters: {} },
  { name: "list_reminders", description: "Show upcoming reminders.", parameters: {} },
  { name: "create_reminder", description: "Set a reminder. Copy the user's words for the time.",
    parameters: { what: { type: "string", description: "What to remind about, e.g. 'pay rent', 'call the bank'" }, person: { type: "string", description: "Person to pay, if any" },
      when: { type: "string", description: "The user's own words, e.g. 'tomorrow at 5pm', 'every month on the 1st'" } }, required: ["when"] },
  { name: "cancel_reminder", description: "Cancel a reminder.", parameters: { id: { type: "integer" }, person: { type: "string" } } },
  { name: "prepare_transfer", description: "The user wants to send / pay / transfer money to someone.", parameters: { person: { type: "string" } }, required: ["person"] },
  { name: "can_afford", description: "Whether the user can afford something or has enough money for it.", parameters: {} },
  { name: "security", description: "Logins, failed logins, someone trying to get into the account.", parameters: {} },
  { name: "compare_recent", description: "Whether the user is spending or sending MORE or LESS than usual lately, trends, going up or down, too much / too generous. Give person if it is about one person.",
    parameters: { person: { type: "string", description: "Name if about one person, else leave out" } } },
  { name: "checkup", description: "A general check of the account: anything unusual, anything to worry about, is everything ok, red flags.", parameters: {} },
  { name: "off_topic", description: "The message is NOT about the user's own money or account (general knowledge, jokes, weather, chit-chat).", parameters: {} },
].map((t) => ({ type: "function", function: { name: t.name, description: t.description,
  parameters: { type: "object", properties: t.parameters, required: t.required || [] } } }));

function systemPrompt(user, payees) {
  return [
    `You route questions for a demo banking app. The user is ${user.full_name} (${user.customer_type} customer). Today is ${day(new Date())}.`,
    "Call the ONE tool that best answers the latest message (two only if it clearly asks two things). Do not answer from your own knowledge: the app writes the answer from the tool.",
    payees.length ? `People and businesses this user pays (name: what for): ${payees.join("; ")}. Use these exact names; e.g. a bill maps to the business that category belongs to.` : "",
    "Use earlier messages only to work out who 'him', 'her' or 'them' refers to, and pass the real name.",
    "Examples:",
    "- 'which friends do I pay the most' -> sending_pattern",
    "- 'should I be worried about anything' / 'is everything ok' -> checkup",
    "- 'did anyone try to log in' -> security",
    "- 'am I overdoing it with Sara lately' -> compare_recent {person: Sara}",
    "- 'where can I cut back' -> spending",
    "- 'am I spending too much these days' -> compare_recent",
    "- 'do I still owe Sara' / 'have I paid Sara this month' -> person {name: Sara, aspect: last}",
    "- 'what did the wedding gift cost' -> biggest_payment",
    "- 'ping me friday to pay the electricity bill' -> create_reminder {person: <the utilities business>, when: friday}",
    "- 'is it enough for a 3k laptop' -> can_afford",
    "If the message has nothing to do with the user's own money or account, call off_topic.",
  ].filter(Boolean).join("\n");
}

const OFF_TOPIC = "I can only help with your BankMate account: balances, people you pay, spending, repeat payments and reminders.";

const PRONOUN = /^(him|her|them|they|it|someone|somebody|that person|this person|me|you)$/i;

// ---------- Turn a tool call into a question the rule engine answers exactly ----------
const PERIOD_WORDS = { last_7_days: "this week", last_30_days: "", this_month: "this month", last_month: "last month", last_12_months: "this year", all_time: "so far" };

function toQuestion(name, a, typedAmount) {
  const per = PERIOD_WORDS[a.period] ?? "";
  const amt = typedAmount ? `$${(typedAmount / 100).toFixed(2)}` : "";
  let who = String(a.name || a.person || "").trim();
  // A pronoun is fine for questions (the rule engine remembers who "him" is), but never
  // guess a payee for a reminder or a transfer from one.
  if (PRONOUN.test(who) && ["create_reminder", "prepare_transfer", "cancel_reminder"].includes(name)) who = "";
  switch (name) {
    case "person": {
      const q = { max: `most i have sent to ${who}`, how_often: `how often do i pay ${who}`, last: `when did i last pay ${who}`,
        total: `how much have i sent ${who}`, usual: `how much do i usually send ${who}` }[a.aspect] || `${who}`;
      return `${q} ${per}`.trim();
    }
    case "sending_pattern": return `what is my sending pattern ${per}`.trim();
    case "repeat_payments": return "which payments repeat";
    case "spending": return `how much did i spend ${per}`.trim();
    case "biggest_payment": return `biggest expense ${per}`.trim();
    case "income": return `how much income did i get ${per}`.trim();
    case "balance": return "what is my balance";
    case "recent_transactions": return "recent transactions";
    case "list_reminders": return "show my reminders";
    case "create_reminder": return `remind me to ${who ? `pay ${who}` : a.what || "check my account"} ${amt} ${a.when || ""}`.replace(/\s+/g, " ").trim();
    case "cancel_reminder": return `cancel reminder ${a.id || who || ""}`.trim();
    case "prepare_transfer": return `send ${who} ${amt}`.trim();
    case "can_afford": return `can i afford ${amt}`.trim();
    case "security": return "any failed logins";
    case "compare_recent": return who ? `am i sending ${who} more than usual` : "is my spending going up compared to usual";
    case "checkup": return "anything unusual";
    default: return null;
  }
}

// ---------- Conversation memory for pronouns (per user, in memory) ----------
const history = new Map();
function remember(userId, user, assistant) {
  const h = history.get(userId) || [];
  h.push({ role: "user", content: user }, { role: "assistant", content: assistant.slice(0, 300) });
  history.set(userId, h.slice(-6));
}

// ---------- Ollama ----------
async function ollamaChat(messages, tools = TOOLS) {
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: MODEL, messages, tools, stream: false, keep_alive: "30m", options: { temperature: 0, num_ctx: 4096 } }),
  });
  if (!res.ok) throw new Error(`Ollama returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).message;
}

// Load the model into memory when the server starts, so the first question isn't slow.
async function warmUp() {
  const st = await status();
  if (!st.available) return console.log(`[assistant] local AI off: ${st.reason}`);
  const t0 = Date.now();
  try {
    await fetch(`${OLLAMA_URL}/api/chat`, { method: "POST", signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({ model: MODEL, messages: [], keep_alive: "30m", stream: false }) });
    console.log(`[assistant] local AI ready: ${MODEL} loaded in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    console.log(`[assistant] could not warm up ${MODEL}: ${err.message}`);
  }
}

async function status() {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(2000) });
    const { models } = await res.json();
    const installed = models.some((m) => m.name === MODEL || m.model === MODEL);
    return { available: installed, model: MODEL, reason: installed ? null : `Model ${MODEL} is not downloaded (run: ollama pull ${MODEL})` };
  } catch {
    return { available: false, model: MODEL, reason: "Ollama is not running" };
  }
}

// The user's payees and contacts, loaded once per question (or once per eval run).
async function userContext(db, userId) {
  const summary = patterns.summarize(await patterns.outgoing(db, userId));
  const contacts = await rules.loadContacts(db, userId, summary);
  const payees = summary.slice(0, 12)
    .map((p) => `${p.name}: ${[...new Set(p.payments.map((x) => x.category).filter(Boolean))].slice(0, 2).join("/") || "transfers"}`);
  return { summary, contacts, payees };
}

// Questions whose answer is about one person when a person is named in them.
const PERSON_TOOLS = new Set(["person", "create_reminder", "cancel_reminder", "prepare_transfer", "compare_recent"]);
const SWITCH_TO_PERSON = new Set(["sending_pattern", "biggest_payment", "repeat_payments", "spending", "security", "recent_transactions", "income"]);
const MONEY_WORDS = /\b(pay|paid|pays|money|bought|buy|purchase|spend|spent|scheduled|schedule|remind|reminder|reminders|account|balance|bank|send|sent|transfer|salary|bill|bills|owe|cash|saving|savings|budget|afford|income|login|due)\b/;
const LATELY = /\b(lately|these days|than usual|than before|than normal|too much|too generous|generous|overdoing|going up|gone up|trend)\b/;
function aspectOf(lower) {
  if (/\b(most|biggest|largest|highest|max|maximum)\b/.test(lower)) return "max";
  if (/\b(how often|how many times)\b/.test(lower)) return "how_often";
  if (/\b(last time|last paid|when (was|did)|have i paid|did i pay)\b/.test(lower)) return "last";
  if (/\b(normally|usually|typically|average|on average)\b/.test(lower)) return "usual";
  if (/\b(in total|altogether|overall)\b/.test(lower)) return "total";
  return "summary";
}

// The model is good at WHAT kind of question it is, but sloppy about WHO it is about.
// Code knows the user's contacts exactly, so code decides the person.
function correct(calls, text, ctx) {
  const msg = nlu.parse(text);
  const found = rules.findMentioned(msg, ctx.contacts, ctx.summary);
  const label = found && (found.contact.business_name || found.contact.full_name);
  return calls.map((c) => {
    if (c.name === "off_topic") return c;
    // An amount plus "afford / manage / budget / enough" is always an affordability question.
    if (c.name !== "can_afford" && c.name !== "prepare_transfer" && c.name !== "create_reminder"
      && nlu.parseAmount(msg.lower, { loose: true }) && /\b(afford|manage|budget|enough|within)\b/.test(msg.lower)) return { name: "can_afford", args: {} };
    // "...lately / more than usual / too generous" about a person is a trend question.
    if (c.name === "person" && LATELY.test(msg.lower)) c = { name: "compare_recent", args: { ...c.args } };
    // ...and a trend question needs trend words; "how much do I normally give Omar" is a plain person question.
    if (c.name === "compare_recent" && found && !LATELY.test(msg.lower) && !/\b(more|less|increase|decrease|up|down)\b/.test(msg.lower))
      c = { name: "person", args: { name: label, aspect: aspectOf(msg.lower) } };
    if (found && SWITCH_TO_PERSON.has(c.name) && (found.how === "name" || !["spending"].includes(c.name))) {
      return { name: "person", args: { name: label, aspect: aspectOf(msg.lower), period: c.args.period }, corrected: true };
    }
    if (PERSON_TOOLS.has(c.name)) {
      const args = { ...c.args };
      if (found) { args.name = label; args.person = label; } // the real name, not "her" or a garbled one
      if (c.name === "person" && (!args.aspect || args.aspect === "summary")) args.aspect = aspectOf(msg.lower);
      return { ...c, args };
    }
    return c;
  });
}

// Ask the model which lookup(s) answer the message. Returns { calls: [{name, args}], content }.
async function route(db, user, text, { ctx } = {}) {
  ctx = ctx || (await userContext(db, user.id));
  const messages = [{ role: "system", content: systemPrompt(user, ctx.payees) }, ...(history.get(user.id) || []), { role: "user", content: text }];
  let msg = await ollamaChat(messages);
  if (!msg.tool_calls?.length && !(msg.content || "").trim()) {
    // Some wordings make the small model reply with nothing at all; framing it as a bank question fixes that.
    const framed = messages.slice(0, -1).concat({ role: "user", content: `Question from a bank customer about their own account: "${text}"` });
    msg = await ollamaChat(framed);
  }
  if (!msg.tool_calls?.length) {
    // Greetings and "help" never reach the model, so give it one more chance to pick a lookup.
    messages.push({ role: "assistant", content: msg.content || "" }, { role: "user", content: "If my message is about my money or account in any way, call the closest tool now. Otherwise just reply briefly." });
    msg = await ollamaChat(messages);
  }
  // Money words mean it is about their account: never let that be "off topic".
  const offTopic = msg.tool_calls?.length && msg.tool_calls.every((c) => c.function?.name === "off_topic");
  if (offTopic && MONEY_WORDS.test(text.toLowerCase())) {
    messages.push({ role: "assistant", content: "" }, { role: "user", content: "That message IS about my bank account (my payments, purchases, reminders or money). Call the closest tool." });
    msg = await ollamaChat(messages, TOOLS.filter((t) => t.function.name !== "off_topic"));
  }
  // Small models sometimes write the tool name as plain text instead of calling it.
  const named = TOOLS.find((t) => (msg.content || "").trim().replace(/[`"().]/g, "") === t.function.name);
  if (!msg.tool_calls?.length && named) msg.tool_calls = [{ function: { name: named.function.name, arguments: {} } }];
  const calls = (msg.tool_calls || []).slice(0, MAX_CALLS).map((c) => {
    let args = c.function?.arguments || {};
    if (typeof args === "string") { try { args = JSON.parse(args); } catch { args = {}; } }
    return { name: c.function?.name, args };
  });
  return { calls: correct(calls, text, ctx), content: msg.content || "" };
}

async function answer(db, user, text) {
  const routed = await route(db, user, text);
  const calls = routed.calls.filter((c) => c.name !== "off_topic");
  const msg = { content: routed.calls.length && !calls.length ? OFF_TOPIC : routed.content };

  if (!calls.length) {
    const reply = (msg.content || "").replace(/\*\*|__/g, "").trim();
    // Without a tool the model may only chat, never state facts about the account.
    if (!reply || /\d|\$/.test(reply)) throw new Error("Model answered without looking anything up");
    remember(user.id, text, reply);
    return { reply, engine: MODEL, understood_as: [] };
  }

  // Only trust an amount the user actually typed; small models sometimes invent one.
  const typedAmount = nlu.parseAmount(text.toLowerCase(), { loose: true });
  const parts = [];
  const actions = [];
  const understood = [];
  for (const { name, args } of calls) {
    const q = toQuestion(name, args, typedAmount);
    if (!q) continue;
    const r = await rules.answer(db, user, q);
    if (r.understood === false) continue;
    understood.push(q);
    parts.push(r.reply);
    for (const a of r.actions || []) if (!actions.some((x) => x.label === a.label)) actions.push(a);
  }
  if (!parts.length) throw new Error("Model picked a lookup the app could not answer");
  const reply = parts.join("\n\n");
  remember(user.id, text, reply);
  return { reply, actions, engine: MODEL, understood_as: understood };
}

module.exports = { answer, route, status, warmUp, userContext, MODEL };
