// Small, dependency-free language helpers for the local assistant:
// typo-tolerant keyword matching, amounts, dates/times and people's names.

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
        i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? dp[i - 2][j - 2] + 1 : 99);
  return dp[a.length][b.length];
}

// Words of 5+ letters may be off by one typo ("remnd", "spedning", "smaRt").
const close = (word, target) =>
  word === target || (target.length >= 5 && word.length >= 4 && editDistance(word, target) <= 1);

function tokenize(text) {
  return text.toLowerCase().replace(/[’']/g, "").match(/[a-z0-9]+/g) || [];
}

// True if any entry matches: phrases (with a space) as substrings, single words fuzzily, /regex/ as-is.
function has(msg, list) {
  return list.some((k) =>
    k instanceof RegExp ? k.test(msg.lower)
      : k.includes(" ") ? msg.lower.includes(k)
      : msg.tokens.some((t) => close(t, k) || (k.length >= 5 && t.startsWith(k))));
}

function parse(text) {
  const lower = text.toLowerCase().trim();
  return { text, lower, tokens: tokenize(text) };
}

// ---------- Amounts ----------
// "$50", "50 dollars", "1.5k", "$1,200.50", "rs 500", "50 bucks"
function parseAmount(lower, { loose = false } = {}) {
  let m =
    lower.match(/(?:\$|usd\s?|rs\.?\s?)\s?(\d[\d,]*(?:\.\d{1,2})?)\s?(k)?\b/) ||
    lower.match(/\b(\d[\d,]*(?:\.\d{1,2})?)\s?(k)?\s?(?:dollars?|usd|bucks|rupees|rs)\b/) ||
    lower.match(/\b(?:pay|send|transfer|of|for|amount)\s+(\d[\d,]*(?:\.\d{1,2})?)\s?(k)?\b/);
  if (!m) {
    const k = lower.match(/\b(\d+(?:\.\d+)?)\s?k\b/);
    if (k) return Math.round(Number(k[1]) * 1000 * 100);
  }
  if (!m && loose) {
    // strip dates/times, then take the first remaining number
    const rest = lower
      .replace(/\b\d{1,2}(:\d{2})?\s*(am|pm)\b|\bat\s+\d{1,2}(:\d{2})?\b/g, " ")
      .replace(/\b\d{1,2}(st|nd|rd|th)\b/g, " ")
      .replace(/\bin\s+\d+\s+\w+/g, " ")
      .replace(new RegExp("\\b(" + MONTHS.map((x) => x.slice(0, 3)).join("|") + ")[a-z]*\\.?\\s+\\d{1,2}\\b|\\b\\d{1,2}\\s+(of\\s+)?(" + MONTHS.map((x) => x.slice(0, 3)).join("|") + ")[a-z]*", "g"), " ")
      .replace(/\b\d{9,}\b/g, " "); // account numbers
    m = rest.match(/\b(\d[\d,]*(?:\.\d{1,2})?)\b/);
  }
  if (!m) return null;
  let n = Number(m[1].replace(/,/g, ""));
  if (m[2]) n *= 1000;
  return n > 0 ? Math.round(n * 100) : null;
}

// ---------- Dates ----------
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function atTime(d, lower) {
  const t = lower.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/) || lower.match(/\bat\s+(\d{1,2}):(\d{2})\b/);
  if (t) {
    let h = Number(t[1]) % 12;
    if (t[3] === "pm" || (!t[3] && Number(t[1]) >= 12)) h += 12;
    if (!t[3] && Number(t[1]) === 12) h = 12;
    d.setHours(h, Number(t[2] || 0), 0, 0);
  } else if (/\btonight\b/.test(lower)) d.setHours(20, 0, 0, 0);
  else if (/\bmorning\b/.test(lower)) d.setHours(9, 0, 0, 0);
  else if (/\b(afternoon|noon)\b/.test(lower)) d.setHours(14, 0, 0, 0);
  else if (/\bevening\b/.test(lower)) d.setHours(18, 0, 0, 0);
  else d.setHours(9, 0, 0, 0);
  return d;
}

function nextDayOfMonth(day, now) {
  const clampDay = (y, m) => Math.min(day, new Date(y, m + 1, 0).getDate());
  let d = new Date(now.getFullYear(), now.getMonth(), clampDay(now.getFullYear(), now.getMonth()));
  if (atTime(new Date(d), "") <= now) {
    const y = now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear();
    const mo = (now.getMonth() + 1) % 12;
    d = new Date(y, mo, clampDay(y, mo));
  }
  return d;
}

// Returns { due: Date, repeat: 'none'|'weekly'|'monthly', found: bool }
function parseWhen(lower, now = new Date()) {
  let repeat = "none";
  if (/\b(every|each)\s+(month|1st|\d{1,2}(st|nd|rd|th))\b|\bmonthly\b/.test(lower)) repeat = "monthly";
  else if (/\b(every|each)\s+(week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|\bweekly\b/.test(lower)) repeat = "weekly";

  let d = null;
  let m;
  if (/\btoday\b|\btonight\b/.test(lower)) d = new Date(now);
  else if (/\btomorrow\b|\btmrw?\b/.test(lower)) { d = new Date(now); d.setDate(d.getDate() + 1); }
  else if ((m = lower.match(/\bin\s+(\d+|a|an|one|two|three)\s+(minute|hour|day|week|month)s?\b/))) {
    const n = { a: 1, an: 1, one: 1, two: 2, three: 3 }[m[1]] ?? Number(m[1]);
    d = new Date(now);
    if (m[2] === "minute") return { due: new Date(now.getTime() + n * 60000), repeat, found: true };
    if (m[2] === "hour") return { due: new Date(now.getTime() + n * 3600000), repeat, found: true };
    if (m[2] === "day") d.setDate(d.getDate() + n);
    if (m[2] === "week") d.setDate(d.getDate() + 7 * n);
    if (m[2] === "month") d.setMonth(d.getMonth() + n);
  } else if (/\bnext week\b/.test(lower)) { d = new Date(now); d.setDate(d.getDate() + 7); }
  else if (/\bnext month\b/.test(lower)) { d = new Date(now); d.setMonth(d.getMonth() + 1, 1); }
  else if ((m = lower.match(new RegExp(`\\b(${MONTHS.map((x) => x.slice(0, 3)).join("|")})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`))) ||
           (m = lower.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTHS.map((x) => x.slice(0, 3)).join("|")})[a-z]*\\b`)))) {
    const monthStr = isNaN(m[1]) ? m[1] : m[2];
    const day = Number(isNaN(m[1]) ? m[2] : m[1]);
    const mon = MONTHS.findIndex((x) => x.startsWith(monthStr.slice(0, 3)));
    d = new Date(now.getFullYear(), mon, day);
    if (atTime(new Date(d), lower) < now) d.setFullYear(d.getFullYear() + 1);
  } else if ((m = lower.match(/\b(?:on\s+)?(?:the\s+)?(\d{1,2})(st|nd|rd|th)\b/))) {
    d = nextDayOfMonth(Number(m[1]), now);
  } else if ((m = lower.match(new RegExp(`\\b(next\\s+|this\\s+|on\\s+|every\\s+)?(${DAYS.join("|")}|${DAYS.map((x) => x.slice(0, 3)).join("|")})\\b`)))) {
    const target = DAYS.findIndex((x) => x.startsWith(m[2].slice(0, 3)));
    d = new Date(now);
    const add = (target - now.getDay() + 7) % 7 || 7; // the coming weekday, never today
    d.setDate(d.getDate() + add);
  } else if (repeat === "monthly") d = nextDayOfMonth(1, now);
  else if (repeat === "weekly") { d = new Date(now); d.setDate(d.getDate() + 7); }

  const hasTime = /\b\d{1,2}(:\d{2})?\s*(am|pm)\b|\bat\s+\d{1,2}(:\d{2})?\b|\b(tonight|morning|afternoon|noon|evening)\b/.test(lower);
  if (!d && hasTime) d = new Date(now);
  if (d && /\btoday\b/.test(lower) && !hasTime) return { due: new Date(now.getTime() + 3600000), repeat, found: true };
  if (!d) return { due: null, repeat, found: false };
  atTime(d, lower);
  if (d <= now) d.setDate(d.getDate() + (repeat === "weekly" ? 7 : 1));
  return { due: d, repeat, found: true };
}

// ---------- People ----------
// contacts: [{ user_id, full_name, business_name, email, ... }]
// Everyday words that are one letter away from a name ("been" ~ "Bean", "bill" ~ "Bilal")
// and so must never fuzzy-match a person or business.
const COMMON_WORDS = new Set(("been seen when then than that what with have more most much many some same time times sent rent went want "
  + "into onto from over your mine this them they their there here were where much make made back pack paid said sale bill fill will "
  + "week weak month year last next soon done gone give gave take took lend owed owes plan once ever even only also just like love life "
  + "good food card cash bank fund funds safe save less lost left help need sort ping").split(" "));

function findPerson(msg, contacts) {
  const scored = [];
  for (const c of contacts) {
    // A business is paid by its business name; the owner name behind it would cause false matches ("bill" ~ "Bilal").
    const names = (c.business_name ? [c.business_name] : [c.full_name]).filter(Boolean).map((s) => s.toLowerCase());
    let score = 0;
    for (const n of names) if (msg.lower.includes(n)) score = Math.max(score, 100);
    if (c.email && msg.lower.includes(c.email.toLowerCase())) score = Math.max(score, 100);
    const parts = names.flatMap((n) => tokenize(n)).filter((p) => p.length >= 3 && !["the", "and", "co", "inc", "ltd"].includes(p));
    for (const p of parts) for (const t of msg.tokens) {
      if (t === p) score = Math.max(score, 60 + p.length);
      else if (p.length >= 4 && t.length >= 4 && !COMMON_WORDS.has(t) && editDistance(t, p) <= 1) score = Math.max(score, 40 + p.length);
    }
    if (score) scored.push({ c, score: score + Math.min(Number(c.sent_count || 0), 20) / 10 });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.c || null;
}

module.exports = { parse, has, parseAmount, parseWhen, findPerson, editDistance, DAYS };
