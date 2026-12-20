import { useEffect, useRef, useState } from "react";
import { api, money, when } from "../api";

function useLoad(path, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api(path).then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error };
}

const counterparty = (t) =>
  t.outgoing && !t.incoming ? (t.to_business || t.to_name)
  : t.incoming && !t.outgoing ? (t.from_business || t.from_name || "BankMate (deposit)")
  : "Between your accounts";

export function TxTable({ rows }) {
  if (!rows.length) return <p className="muted">No transactions yet.</p>;
  return (
    <table className="table">
      <thead><tr><th>Date</th><th>Description</th><th>Who</th><th>Category</th><th className="num">Amount</th></tr></thead>
      <tbody>
        {rows.map((t) => {
          const out = t.outgoing && !t.incoming;
          const internal = t.outgoing && t.incoming;
          return (
            <tr key={t.id}>
              <td className="nowrap">{when(t.created_at)}</td>
              <td>{t.description || t.kind}<div className="muted small">{t.reference}</div></td>
              <td>{counterparty(t)}</td>
              <td><span className="chip">{t.category || t.kind}</span></td>
              <td className={`num ${internal ? "" : out ? "neg" : "pos"}`}>{internal ? "" : out ? "−" : "+"}{money(t.amount_cents)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function Overview({ me, go }) {
  const { data: txs } = useLoad("/transactions?limit=6", [me]);
  const total = me.accounts.reduce((s, a) => s + Number(a.balance_cents), 0);
  return (
    <div className="page">
      <div className="card hero">
        <p className="muted">Total balance</p>
        <h1>{money(total)}</h1>
        <button className="primary" onClick={() => go("send")}>Send money</button>
      </div>
      <div className="grid">
        {me.accounts.map((a) => (
          <div className="card" key={a.id}>
            <p className="muted small">{a.account_type.toUpperCase()} · {a.account_number}</p>
            <h3>{a.nickname}</h3>
            <p className="big">{money(a.balance_cents)}</p>
          </div>
        ))}
      </div>
      <div className="card">
        <div className="row-between"><h3>Recent activity</h3><button className="link" onClick={() => go("transactions")}>See all</button></div>
        {txs ? <TxTable rows={txs} /> : <p className="muted">Loading…</p>}
      </div>
    </div>
  );
}

export function SendMoney({ me, onDone, prefill }) {
  const [from, setFrom] = useState(me.accounts[0]?.id || "");
  const [q, setQ] = useState("");
  const [matches, setMatches] = useState(null);
  const [to, setTo] = useState(prefill?.to_account_id ? { account_id: prefill.to_account_id, label: prefill.to_label } : null);
  const [amount, setAmount] = useState(prefill?.amount ?? "");
  const [check, setCheck] = useState(null);
  const [description, setDescription] = useState("");
  const [step, setStep] = useState("form");
  const [msg, setMsg] = useState({ error: "", ok: "" });

  const own = me.accounts.filter((a) => String(a.id) !== String(from));
  const fromAcct = me.accounts.find((a) => String(a.id) === String(from));

  async function lookup(e) {
    e.preventDefault();
    setMsg({ error: "", ok: "" }); setTo(null); setMatches(null);
    try { setMatches(await api(`/recipients/lookup?q=${encodeURIComponent(q)}`)); }
    catch (err) { setMsg({ error: err.message, ok: "" }); }
  }

  function review(e) {
    e.preventDefault();
    setMsg({ error: "", ok: "" });
    if (!to) return setMsg({ error: "Choose who to send to", ok: "" });
    if (!(Number(amount) > 0)) return setMsg({ error: "Enter an amount greater than 0", ok: "" });
    if (Number(amount) * 100 > Number(fromAcct.balance_cents)) return setMsg({ error: "Insufficient funds in that account", ok: "" });
    setCheck(null);
    setStep("confirm");
    // Compare with the user's usual payments to this person before they confirm.
    api("/transfers/preview", { method: "POST", body: { from_account_id: Number(from), to_account_id: to.account_id, amount: Number(amount) } })
      .then(setCheck)
      .catch(() => setCheck({ warnings: [], notes: [] }));
  }

  async function send() {
    try {
      const tx = await api("/transfers", {
        method: "POST",
        body: { from_account_id: Number(from), to_account_id: to.account_id, amount: Number(amount), description },
      });
      setMsg({ error: "", ok: `Sent ${money(tx.amount_cents)} to ${to.label}. Reference ${tx.reference}.` });
      setStep("form"); setAmount(""); setDescription(""); setTo(null); setMatches(null); setQ("");
      onDone();
    } catch (err) {
      setMsg({ error: err.message, ok: "" }); setStep("form");
    }
  }

  return (
    <div className="page narrow">
      <div className="card">
        <h3>Send money</h3>
        {msg.ok && <p className="success">{msg.ok}</p>}
        {msg.error && <p className="error">{msg.error}</p>}

        {step === "form" && (
          <>
            <label className="field">From
              <select value={from} onChange={(e) => { setFrom(e.target.value); setTo(null); }}>
                {me.accounts.map((a) => <option key={a.id} value={a.id}>{a.nickname} · {money(a.balance_cents)}</option>)}
              </select>
            </label>

            {own.length > 0 && (
              <div className="field">To one of your accounts
                <div className="pill-row">
                  {own.map((a) => (
                    <button key={a.id} className={to?.account_id === a.id ? "pill active" : "pill"}
                      onClick={() => setTo({ account_id: a.id, label: a.nickname })}>{a.nickname}</button>
                  ))}
                </div>
              </div>
            )}

            <form onSubmit={lookup} className="field">
              <span>To another customer (email or account number)</span>
              <div className="inline">
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. omar@demo.bankmate" />
                <button className="secondary">Find</button>
              </div>
            </form>
            {matches && (
              <div className="pill-row">
                {matches.map((m) => {
                  const label = `${m.business_name || m.full_name} (${m.account_type} ${m.account_number})`;
                  return (
                    <button key={m.account_id} className={to?.account_id === m.account_id ? "pill active" : "pill"}
                      onClick={() => setTo({ account_id: m.account_id, label })}>{label}</button>
                  );
                })}
              </div>
            )}

            {to && <p className="selected-to">Sending to: <strong>{to.label}</strong></p>}
            <form onSubmit={review}>
              <label className="field">Amount (USD)
                <input type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
              </label>
              <label className="field">Note (optional)
                <input value={description} maxLength={140} onChange={(e) => setDescription(e.target.value)} placeholder="Dinner split" />
              </label>
              <button className="primary">Review transfer</button>
            </form>
          </>
        )}

        {step === "confirm" && (
          <div className="confirm">
            <p>Send <strong>{money(Number(amount) * 100)}</strong></p>
            <p>from <strong>{fromAcct.nickname}</strong> to <strong>{to.label}</strong>?</p>
            {description && <p className="muted">“{description}”</p>}
            {!check && <p className="muted small">Checking against your usual payments…</p>}
            {check?.warnings.map((w) => <p key={w} className="warning">⚠️ {w}</p>)}
            {check?.notes.map((n) => <p key={n} className="note">{n}</p>)}
            <div className="inline">
              <button className="primary" onClick={send}>Confirm and send</button>
              <button className="secondary" onClick={() => setStep("form")}>Back</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function Transactions() {
  const { data, error } = useLoad("/transactions?limit=200");
  return (
    <div className="page">
      <div className="card">
        <h3>All transactions</h3>
        {error && <p className="error">{error}</p>}
        {data ? <TxTable rows={data} /> : <p className="muted">Loading…</p>}
      </div>
    </div>
  );
}

function PeopleCard() {
  const { data } = useLoad("/insights/people");
  if (!data) return null;
  return (
    <div className="card">
      <h3>Who you pay, and how</h3>
      <p className="muted">Learned from every payment you've made. Repeat payments are spotted automatically.</p>
      <table className="table">
        <thead><tr><th>Who</th><th className="num">Times</th><th className="num">Total</th><th className="num">Usual</th><th className="num">Most ever</th><th>Last</th><th>Pattern</th></tr></thead>
        <tbody>
          {data.map((p) => (
            <tr key={p.user_id}>
              <td>{p.name}{p.customer_type === "business" && <span className="badge business tiny-badge">business</span>}</td>
              <td className="num">{p.count}</td>
              <td className="num">{money(p.total)}</td>
              <td className="num">{money(p.median)}</td>
              <td className="num">{money(p.max)}<div className="muted small">{new Date(p.max_at).toLocaleDateString()}</div></td>
              <td className="nowrap">{new Date(p.last).toLocaleDateString()}</td>
              <td>{p.recurring
                ? <span className="chip">{p.recurring.kind}, {p.recurring.when.replace("around the ", "~")}</span>
                : p.favourite_day ? <span className="muted small">often {p.favourite_day}s</span> : <span className="muted small">irregular</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Insights() {
  const { data } = useLoad("/insights");
  if (!data) return <div className="page"><p className="muted">Loading…</p></div>;
  const max = Math.max(1, ...data.byCategory.map((c) => Number(c.total)));
  const maxM = Math.max(1, ...data.monthly.flatMap((m) => [Number(m.money_in), Number(m.money_out)]));
  const spent = data.byCategory.reduce((s, c) => s + Number(c.total), 0);
  return (
    <div className="page">
      <div className="card">
        <h3>Spending by category, last 30 days</h3>
        <p className="muted">Total spent: {money(spent)}</p>
        {data.byCategory.length === 0 && <p className="muted">No spending in the last 30 days.</p>}
        {data.byCategory.map((c) => (
          <div className="bar-row" key={c.category}>
            <span className="bar-label">{c.category}</span>
            <div className="bar-track"><div className="bar" style={{ width: `${(Number(c.total) / max) * 100}%` }} /></div>
            <span className="num">{money(c.total)}</span>
          </div>
        ))}
      </div>
      <PeopleCard />
      <div className="card">
        <h3>Money in vs. out by month</h3>
        <div className="legend"><span className="dot in" /> In <span className="dot out" /> Out</div>
        {data.monthly.map((m) => (
          <div className="month-row" key={m.month}>
            <span className="bar-label">{m.month}</span>
            <div className="stack">
              <div className="bar-track"><div className="bar in" style={{ width: `${(Number(m.money_in) / maxM) * 100}%` }} /></div>
              <div className="bar-track"><div className="bar out" style={{ width: `${(Number(m.money_out) / maxM) * 100}%` }} /></div>
            </div>
            <span className="num small">+{money(m.money_in)}<br />−{money(m.money_out)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Assistant({ me, go, onRemindersChanged }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  // The conversation is kept for this browser tab, so it survives switching pages.
  const storeKey = `bankmate_chat_${me.user.id}`;
  const [messages, setMessages] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storeKey));
      if (Array.isArray(saved) && saved.length) return saved;
    } catch { /* start fresh */ }
    return [{ role: "assistant", text: `Hello ${me.user.full_name.split(" ")[0]}! I learn from your payments: ask who you pay most, the most you've sent someone, or have me set reminders. Type "help" for examples.` }];
  });
  useEffect(() => { sessionStorage.setItem(storeKey, JSON.stringify(messages.slice(-60))); }, [messages, storeKey]);

  // Reminders that come due pop up in the chat (checked every 15 seconds while it is open).
  const changed = useRef(onRemindersChanged);
  useEffect(() => { changed.current = onRemindersChanged; });
  useEffect(() => {
    const seenKey = `bankmate_announced_${me.user.id}`;
    const check = async () => {
      const rows = await api("/reminders").catch(() => []);
      const seen = new Set(JSON.parse(sessionStorage.getItem(seenKey) || "[]"));
      // id@due_at: a snoozed or repeating reminder is announced again at its new time.
      const due = rows.filter((r) => r.status === "pending" && new Date(r.due_at) <= new Date() && !seen.has(`${r.id}@${r.due_at}`));
      if (!due.length) return;
      due.forEach((r) => seen.add(`${r.id}@${r.due_at}`));
      sessionStorage.setItem(seenKey, JSON.stringify([...seen].slice(-200)));
      setMessages((m) => [...m, ...due.map((r) => ({
        role: "assistant", reminder: true,
        text: `⏰ Reminder: ${r.title}${r.amount_cents && !r.title.includes("$") ? ` (${money(r.amount_cents)})` : ""}\nDue ${when(r.due_at)}${r.repeat !== "none" ? `, repeats ${r.repeat}` : ""}.`,
        actions: [
          ...(r.recipient_account_id ? [{ label: "Pay now", type: "prefill_transfer", to_account_id: r.recipient_account_id, to_label: r.recipient_name, amount: r.amount_cents ? r.amount_cents / 100 : "" }] : []),
          { label: "Done", type: "reminder_done", id: r.id },
          { label: "Snooze 1 hour", type: "reminder_snooze", id: r.id, minutes: 60 },
        ],
      }))]);
      changed.current?.();
    };
    check();
    const t = setInterval(check, 15000);
    return () => clearInterval(t);
  }, [me.user.id]);

  // Buttons attached to an assistant reply.
  async function runAction(a, msgIndex) {
    const markUsed = (note) => setMessages((m) => m.map((x, i) => (i === msgIndex ? { ...x, used: { ...(x.used || {}), [a.label]: note } } : x)));
    try {
      if (a.type === "open") return go(a.page);
      if (a.type === "prefill_transfer") return go("send", { to_account_id: a.to_account_id, to_label: a.to_label, amount: a.amount });
      if (a.type === "reminder_done") {
        await api(`/reminders/${a.id}`, { method: "PATCH", body: { action: "done" } });
        markUsed("Done ✓");
      }
      if (a.type === "reminder_snooze") {
        const r = await api(`/reminders/${a.id}`, { method: "PATCH", body: { action: "snooze", minutes: a.minutes } });
        markUsed(`Snoozed until ${when(r.due_at)} ✓`);
      }
      if (a.type === "cancel_reminder") {
        await api(`/reminders/${a.id}`, { method: "PATCH", body: { action: "cancel" } });
        markUsed("Cancelled ✓");
      }
      if (a.type === "create_reminder") {
        const r = await api("/reminders", { method: "POST", body: { ...a.reminder, source: "suggested" } });
        markUsed(`Reminder set for ${when(r.due_at)} ✓`);
      }
      onRemindersChanged?.();
    } catch (err) {
      markUsed(err.message);
    }
  }
  const [aiStatus, setAiStatus] = useState(null);
  useEffect(() => { api("/assistant/status").then(setAiStatus).catch(() => {}); }, []);
  const end = useRef(null);
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages]);

  async function send(e, preset) {
    e?.preventDefault();
    const text = (preset || message).trim();
    if (!text || busy) return;
    setMessages((m) => [...m, { role: "user", text }]);
    setMessage(""); setBusy(true);
    try {
      const { reply, actions, suggestions, engine, understood_as } = await api("/chat", { method: "POST", body: { message: text } });
      setMessages((m) => [...m, { role: "assistant", text: reply, actions, suggestions, engine, understoodAs: understood_as }]);
      if (actions?.some((a) => a.type === "cancel_reminder") || /reminder|remind you/i.test(reply)) onRemindersChanged?.();
    } catch (err) {
      setMessages((m) => [...m, { role: "assistant", text: err.message }]);
    } finally { setBusy(false); }
  }

  return (
    <section className="chat-container">
      <div className="chat-heading">
        <h1>Your Personal Banking Assistant</h1>
        <p>Runs locally on your own data. No external AI service.</p>
        {aiStatus && (
          <p className={`engine-status ${aiStatus.available ? "on" : "off"}`}>
            {aiStatus.available ? `Local AI on (${aiStatus.model}, via Ollama)` : `Local AI off: ${aiStatus.reason}. Using built-in answers.`}
          </p>
        )}
      </div>
      <div className="pill-row center">
        {["What's my sending pattern?", "Which payments repeat?", "Remind me to pay Omar $50 on Friday", "Show my reminders", "Can I afford $500?"].map((s) => (
          <button key={s} className="pill" onClick={() => send(null, s)}>{s}</button>
        ))}
      </div>
      <div className="chat-messages" aria-live="polite">
        {messages.map((m, i) => (
          <div key={i} className={`message ${m.role}${m.reminder ? " reminder" : ""}`}>
            {m.text}
            {m.engine && m.engine !== "rules" && (
              <div className="engine-tag" title={m.understoodAs?.length ? `Understood as: ${m.understoodAs.join(" + ")}` : "Answered by the local model"}>
                Local AI{m.understoodAs?.length ? ` · understood as “${m.understoodAs.join("” + “")}”` : ""}
              </div>
            )}
            {(m.actions?.length > 0 || m.suggestions?.length > 0) && (
              <div className="msg-actions">
                {m.actions?.map((a) =>
                  m.used?.[a.label]
                    ? <span key={a.label} className="chip">{m.used[a.label]}</span>
                    : <button key={a.label} className="pill" onClick={() => runAction(a, i)}>{a.label}</button>)}
                {m.suggestions?.map((s) => <button key={s} className="pill" onClick={() => send(null, s)}>{s}</button>)}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="message assistant">Looking that up…</div>}
        <div ref={end} />
      </div>
      <form className="chat-input" onSubmit={send}>
        <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Type your message..." aria-label="Your banking question" />
        <button type="submit" disabled={!message.trim() || busy}>{busy ? "Sending..." : "Send"}</button>
      </form>
    </section>
  );
}

const ACTION_LABELS = {
  login: "Logged in", login_failed: "Failed login", logout: "Logged out", register: "Opened account",
  transfer: "Sent money", transfer_failed: "Transfer failed", assistant_query: "Asked assistant", seed: "Demo data created",
  reminder_created: "Reminder added", reminder_done: "Reminder done", reminder_cancel: "Reminder cancelled", reminder_snooze: "Reminder snoozed", reminder_auto_done: "Reminder ticked off by payment",
};

function detailText(a) {
  const d = a.details || {};
  if (a.action === "transfer") return `${money(d.amount_cents)} from …${d.from?.slice(-4)} to …${d.to?.slice(-4)} (${d.reference})`;
  if (a.action === "transfer_failed") return `${d.reason}${d.amount_cents ? ` (${money(d.amount_cents)})` : ""}`;
  if (a.action === "assistant_query") return `“${d.message}”`;
  if (a.action === "login_failed") return d.email || "";
  if (a.action.startsWith("reminder")) return d.title || "";
  return "";
}

export function Activity() {
  const { data } = useLoad("/activity");
  return (
    <div className="page">
      <div className="card">
        <h3>Security and activity log</h3>
        <p className="muted">Every login, transfer and assistant question on your profile is recorded here.</p>
        {!data ? <p className="muted">Loading…</p> : (
          <table className="table">
            <thead><tr><th>When</th><th>Event</th><th>Details</th><th>IP</th></tr></thead>
            <tbody>{data.map((a) => (
              <tr key={a.id} className={a.action.endsWith("failed") ? "warn" : ""}>
                <td className="nowrap">{when(a.created_at)}</td><td>{ACTION_LABELS[a.action] || a.action}</td>
                <td>{detailText(a)}</td><td className="muted small">{a.ip || "—"}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function Admin() {
  const { data, error } = useLoad("/admin/overview");
  if (error) return <div className="page"><p className="error">{error}</p></div>;
  if (!data) return <div className="page"><p className="muted">Loading…</p></div>;
  const t = data.totals;
  return (
    <div className="page">
      <div className="grid">
        <div className="card"><p className="muted small">Customers</p><p className="big">{t.customers}</p></div>
        <div className="card"><p className="muted small">Money in the bank</p><p className="big">{money(t.money_in_bank)}</p></div>
        <div className="card"><p className="muted small">Transactions</p><p className="big">{t.transactions}</p></div>
        <div className="card"><p className="muted small">Failed logins (24h)</p><p className="big">{t.failed_logins_24h}</p></div>
      </div>
      <div className="card">
        <h3>Customers</h3>
        <table className="table">
          <thead><tr><th>Name</th><th>Email</th><th>Type</th><th>Accounts</th><th className="num">Balance</th></tr></thead>
          <tbody>{data.users.map((u) => (
            <tr key={u.id}>
              <td>{u.business_name || u.full_name}{u.business_name && <div className="muted small">{u.full_name}</div>}</td>
              <td>{u.email}</td><td><span className={`badge ${u.customer_type}`}>{u.customer_type}</span></td>
              <td>{u.accounts}</td><td className="num">{money(u.balance_cents)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="card">
        <h3>Latest transactions (all customers)</h3>
        <table className="table">
          <thead><tr><th>Date</th><th>From</th><th>To</th><th>Category</th><th className="num">Amount</th></tr></thead>
          <tbody>{data.transactions.map((x) => (
            <tr key={x.reference}>
              <td className="nowrap">{when(x.created_at)}</td><td>{x.from_name || "Deposit"}</td><td>{x.to_name}</td>
              <td><span className="chip">{x.category || x.kind}</span></td><td className="num">{money(x.amount_cents)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="card">
        <h3>Audit log (all customers)</h3>
        <table className="table">
          <thead><tr><th>When</th><th>User</th><th>Event</th><th>Details</th></tr></thead>
          <tbody>{data.audit.map((a) => (
            <tr key={a.id} className={a.action.endsWith("failed") ? "warn" : ""}>
              <td className="nowrap">{when(a.created_at)}</td><td>{a.email || "—"}</td>
              <td>{ACTION_LABELS[a.action] || a.action}</td><td>{detailText(a)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}
