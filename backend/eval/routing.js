// Scores how well the local model picks the right lookup for a question.
// Run: npm run eval:ai   (needs Ollama running and the demo data seeded)
// The questions are worded differently from the examples in llm.js on purpose,
// so the score shows real understanding rather than copying.

require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const { pool } = require("../db");
const llm = require("../llm");

// [question, expected tool(s), expected person (lower-case part of the name) or null]
const CASES = [
  ["how much cash have i got", ["balance"], null],
  ["am i broke", ["balance"], null],
  ["what's sitting in my savings", ["balance"], null],
  ["has omar been getting a lot of money from me", ["person", "compare_recent"], "omar"],
  ["biggest amount i ever gave sara", ["person"], "sara"],
  ["when was the last time i paid the taxi people", ["person"], "cityride"],
  ["how much do i normally give omar", ["person"], "omar"],
  ["what do i blow most of my money on", ["spending"], null],
  ["am i spending more than before", ["spending", "compare_recent"], null],
  ["did my spending go up this month", ["spending", "compare_recent"], null],
  ["how much went on coffee", ["spending", "person"], null],
  ["who gets most of my money", ["sending_pattern"], null],
  ["who do i pay all the time", ["sending_pattern"], null],
  ["what payments come out every month", ["repeat_payments"], null],
  ["any bills coming up i should know about", ["repeat_payments", "list_reminders"], null],
  ["what's my priciest purchase lately", ["biggest_payment"], null],
  ["how much salary came in", ["income"], null],
  ["what came into my account last month", ["income"], null],
  ["show me what i did recently", ["recent_transactions"], null],
  ["what have i got scheduled", ["list_reminders"], null],
  ["nudge me on the 3rd to pay omar back", ["create_reminder"], "omar"],
  ["get rid of the omar reminder", ["cancel_reminder"], "omar"],
  ["wire sara 75", ["prepare_transfer"], "sara"],
  ["i want to give omar some money", ["prepare_transfer"], "omar"],
  ["could i manage a 1200 holiday", ["can_afford"], null],
  ["is a 400 phone within budget", ["can_afford"], null],
  ["has anyone been trying to get into my account", ["security"], null],
  ["is everything ok with my account", ["checkup", "security"], null],
  ["anything unusual going on with my money", ["checkup", "compare_recent", "security"], null],
  ["whats the capital of france", [], null],
];

// Held out: written after the tuning above, never used to adjust prompts or code.
const HELD_OUT = [
  ["what am i worth right now", ["balance"], null],
  ["did i overdo it with sara this month", ["compare_recent", "person"], "sara"],
  ["how much has the grocery store taken off me", ["person", "spending"], "greenmart"],
  ["what was the biggest thing i bought", ["biggest_payment"], null],
  ["give me a quick health check on my finances", ["checkup"], null],
  ["did my pay come in", ["income"], null],
  ["can you remind me next friday to transfer rent to sara", ["create_reminder"], "sara"],
  ["move 50 bucks to omar", ["prepare_transfer"], "omar"],
  ["am i overspending these days", ["compare_recent", "spending"], null],
  ["what subscriptions do i have", ["repeat_payments"], null],
  ["who do i send cash to the most often", ["sending_pattern"], null],
  ["write me a poem", [], null],
];

(async () => {
  const { rows: [user] } = await pool.query("SELECT * FROM users WHERE email = 'ayesha@demo.bankmate'");
  const ctx = await llm.userContext(pool, user.id);
  let ok = 0;
  const t0 = Date.now();
  const all = [...CASES.map((c) => [...c, "tuned"]), ...HELD_OUT.map((c) => [...c, "held-out"])];
  const score = { tuned: 0, "held-out": 0 };
  for (const [q, tools, who, set] of all) {
    let got;
    try {
      got = await llm.route(pool, { ...user, id: -1 }, q, { ctx }); // id -1: no chat memory between cases
    } catch (err) {
      got = { calls: [], content: "ERROR " + err.message };
    }
    const c = got.calls.find((x) => x.name !== "off_topic");
    const toolOk = tools.length ? c && tools.includes(c.name) : !c;
    const name = String(c?.args?.name || c?.args?.person || "").toLowerCase();
    const whoOk = !who || name.includes(who) || (who === "cityride" && /city|taxi|ride/.test(name)) || (c?.name === "spending" && !name);
    const pass = toolOk && whoOk;
    if (pass) { ok++; score[set]++; }
    console.log(`${pass ? "PASS" : "FAIL"}  ${q.padEnd(52)} → ${c ? `${c.name} ${JSON.stringify(c.args)}` : `(no lookup) ${got.content.slice(0, 50)}`}`);
  }
  console.log(`\nTuned set: ${score.tuned}/${CASES.length}   Held-out set: ${score["held-out"]}/${HELD_OUT.length}`);
  console.log(`Score: ${ok}/${all.length} (${Math.round((ok / all.length) * 100)}%) in ${((Date.now() - t0) / 1000).toFixed(0)}s with ${llm.MODEL}`);
  await pool.end();
})();
