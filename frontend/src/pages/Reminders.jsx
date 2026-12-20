import { useCallback, useEffect, useState } from "react";
import { api, money, when } from "../api";

const toLocalInput = (d) => {
  const x = new Date(d);
  x.setMinutes(x.getMinutes() - x.getTimezoneOffset());
  return x.toISOString().slice(0, 16);
};
// Remind a day before the expected payment, but never in the past.
const dayBefore = (next) => new Date(Math.max(new Date(next).getTime() - 864e5, Date.now() + 3600e3));
const tomorrow9 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; };

// Banner shown on every page when a reminder is due within a day (or overdue).
export function DueBanner({ go, refreshKey }) {
  const [due, setDue] = useState([]);
  const load = useCallback(() => api("/reminders").then((rs) => setDue(rs.filter((r) => r.status === "pending" && r.due_soon))).catch(() => {}), []);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load, refreshKey]);
  if (!due.length) return null;
  const act = async (r, action, extra = {}) => { await api(`/reminders/${r.id}`, { method: "PATCH", body: { action, ...extra } }); load(); };
  return (
    <div className="due-banner">
      {due.slice(0, 3).map((r) => {
        const overdue = new Date(r.due_at) < new Date();
        return (
          <div key={r.id} className={`due-item ${overdue ? "overdue" : ""}`}>
            <span>⏰ <strong>{r.title}</strong> · {overdue ? "overdue since" : "due"} {when(r.due_at)}</span>
            <span className="inline">
              {r.recipient_account_id && (
                <button className="primary sm" onClick={() => go("send", { to_account_id: r.recipient_account_id, to_label: r.recipient_name, amount: r.amount_cents ? r.amount_cents / 100 : "" })}>Pay now</button>
              )}
              <button className="secondary sm" onClick={() => act(r, "done")}>Done</button>
              <button className="secondary sm" onClick={() => act(r, "snooze", { minutes: 60 * 24 })}>Snooze 1 day</button>
            </span>
          </div>
        );
      })}
    </div>
  );
}

export default function Reminders({ go, onChange }) {
  const [rows, setRows] = useState(null);
  const [people, setPeople] = useState([]);
  const [form, setForm] = useState({ title: "", amount: "", due_at: toLocalInput(tomorrow9()), repeat: "none", recipient: "" });
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const [r, p] = await Promise.all([api("/reminders"), api("/insights/people")]);
    setRows(r); setPeople(p);
  }, []);
  // State is set after the request resolves, not synchronously.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load().catch((e) => setError(e.message)); }, [load]);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const changed = () => { load(); onChange?.(); };

  async function add(e) {
    e.preventDefault();
    setError("");
    try {
      const person = people.find((p) => String(p.account_id) === form.recipient);
      await api("/reminders", {
        method: "POST",
        body: {
          title: form.title || (person ? `Pay ${person.name}` : ""),
          amount: form.amount || null,
          recipient_account_id: person?.account_id || null,
          due_at: new Date(form.due_at).toISOString(),
          repeat: form.repeat,
        },
      });
      setForm({ ...form, title: "", amount: "", recipient: "" });
      changed();
    } catch (err) { setError(err.message); }
  }

  const act = async (r, action) => { await api(`/reminders/${r.id}`, { method: "PATCH", body: { action } }); changed(); };

  async function addSuggested(p) {
    await api("/reminders", {
      method: "POST",
      body: {
        title: `Pay ${p.name}${p.recurring.steadyAmount ? " " + money(p.recurring.typical) : ""}`,
        amount_cents: p.recurring.steadyAmount ? p.recurring.typical : null,
        recipient_account_id: p.account_id,
        due_at: dayBefore(p.recurring.next).toISOString(),
        repeat: p.recurring.kind === "weekly" ? "weekly" : p.recurring.kind === "monthly" ? "monthly" : "none",
        source: "suggested",
      },
    });
    changed();
  }

  if (!rows) return <div className="page"><p className="muted">{error || "Loading…"}</p></div>;
  const pending = rows.filter((r) => r.status === "pending");
  const past = rows.filter((r) => r.status !== "pending");
  const covered = new Set(pending.map((r) => r.recipient_account_id));
  const suggestions = people.filter((p) => p.recurring && !covered.has(p.account_id));

  return (
    <div className="page">
      {suggestions.length > 0 && (
        <div className="card suggest">
          <h3>Suggested from your payment patterns</h3>
          {suggestions.map((p) => (
            <div className="row-between suggest-row" key={p.user_id}>
              <span>You pay <strong>{p.name}</strong> {p.recurring.kind}, {p.recurring.when}
                {p.recurring.steadyAmount ? `, about ${money(p.recurring.typical)}` : ""}. Next expected {new Date(p.recurring.next).toLocaleDateString()}.</span>
              <button className="secondary sm" onClick={() => addSuggested(p)}>Add reminder</button>
            </div>
          ))}
        </div>
      )}

      <div className="card">
        <h3>Upcoming reminders</h3>
        {!pending.length && <p className="muted">Nothing scheduled. Add one below or ask the assistant: “Remind me to pay Omar $50 on Friday”.</p>}
        {pending.length > 0 && (
          <table className="table">
            <thead><tr><th>Due</th><th>Reminder</th><th>Repeats</th><th></th></tr></thead>
            <tbody>
              {pending.map((r) => {
                const overdue = new Date(r.due_at) < new Date();
                return (
                  <tr key={r.id} className={overdue ? "warn" : ""}>
                    <td className="nowrap">{when(r.due_at)}{overdue && <div className="neg small">overdue</div>}</td>
                    <td>{r.title}{r.source !== "manual" && <span className="chip tiny">{r.source === "chat" ? "from chat" : "suggested"}</span>}</td>
                    <td>{r.repeat === "none" ? "—" : r.repeat}</td>
                    <td className="actions">
                      {r.recipient_account_id && <button className="primary sm" onClick={() => go("send", { to_account_id: r.recipient_account_id, to_label: r.recipient_name, amount: r.amount_cents ? r.amount_cents / 100 : "" })}>Pay</button>}
                      <button className="secondary sm" onClick={() => act(r, "done")}>Done</button>
                      <button className="link sm" onClick={() => act(r, "cancel")}>Cancel</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h3>New reminder</h3>
        {error && <p className="error">{error}</p>}
        <form onSubmit={add} className="reminder-form">
          <label className="field">Pay someone (optional)
            <select value={form.recipient} onChange={set("recipient")}>
              <option value="">No one, just a note</option>
              {people.map((p) => <option key={p.account_id} value={p.account_id}>{p.name}</option>)}
            </select>
          </label>
          <label className="field">What to remind you about
            <input value={form.title} onChange={set("title")} placeholder={form.recipient ? "Pay …" : "e.g. Pay rent"} />
          </label>
          <label className="field">Amount (optional)
            <input type="number" min="0.01" step="0.01" value={form.amount} onChange={set("amount")} placeholder="0.00" />
          </label>
          <label className="field">When
            <input type="datetime-local" value={form.due_at} onChange={set("due_at")} required />
          </label>
          <label className="field">Repeat
            <select value={form.repeat} onChange={set("repeat")}>
              <option value="none">Don't repeat</option>
              <option value="weekly">Every week</option>
              <option value="monthly">Every month</option>
            </select>
          </label>
          <div className="field"><span>&nbsp;</span><button className="primary">Add reminder</button></div>
        </form>
      </div>

      {past.length > 0 && (
        <div className="card">
          <h3>Done or cancelled (last 30 days)</h3>
          <table className="table">
            <tbody>{past.map((r) => (
              <tr key={r.id}><td className="nowrap">{when(r.completed_at || r.due_at)}</td><td>{r.title}</td><td className="muted">{r.status}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
