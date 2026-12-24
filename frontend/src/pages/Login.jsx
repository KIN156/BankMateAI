import { useEffect, useState } from "react";
import { api, setToken } from "../api";

const DEMO_PASSWORD = "Demo@1234";

export default function Login({ onLogin }) {
  const [mode, setMode] = useState("login");
  const [form, setForm] = useState({ email: "", password: "", full_name: "", customer_type: "personal", business_name: "" });
  const [demoUsers, setDemoUsers] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [serverDown, setServerDown] = useState(false);

  useEffect(() => {
    // If the backend is not running, say so instead of quietly showing no demo customers.
    const load = () => api("/demo-users").then((u) => { setDemoUsers(u); setServerDown(false); }).catch(() => setServerDown(true));
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, 10000);
    return () => clearInterval(t);
  }, []);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e, override) {
    e?.preventDefault();
    setError("");
    setBusy(true);
    try {
      const body = override || (mode === "login" ? { email: form.email, password: form.password } : form);
      const data = await api(mode === "login" || override ? "/auth/login" : "/auth/register", { method: "POST", body });
      setToken(data.token);
      onLogin(data.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <h1>BankMate AI</h1>
        <p className="muted">Demo bank with fake money. Nothing here is real.</p>

        <div className="tabs">
          <button className={mode === "login" ? "active" : ""} onClick={() => setMode("login")}>Log in</button>
          <button className={mode === "register" ? "active" : ""} onClick={() => setMode("register")}>Open an account</button>
        </div>

        <form onSubmit={submit} className="form">
          {mode === "register" && (
            <>
              <div className="segmented">
                {["personal", "business"].map((t) => (
                  <label key={t} className={form.customer_type === t ? "active" : ""}>
                    <input type="radio" name="type" value={t} checked={form.customer_type === t} onChange={set("customer_type")} />
                    {t === "personal" ? "Personal" : "Business"}
                  </label>
                ))}
              </div>
              <label>Full name<input value={form.full_name} onChange={set("full_name")} required /></label>
              {form.customer_type === "business" && (
                <label>Business name<input value={form.business_name} onChange={set("business_name")} required /></label>
              )}
            </>
          )}
          <label>Email<input type="email" value={form.email} onChange={set("email")} required autoComplete="username" /></label>
          <label>Password<input type="password" value={form.password} onChange={set("password")} required minLength={mode === "register" ? 8 : undefined} autoComplete={mode === "login" ? "current-password" : "new-password"} /></label>
          {error && <p className="error">{error}</p>}
          <button className="primary" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}</button>
          {mode === "register" && <p className="muted small">New accounts start with demo money: $2,500 personal, $25,000 business.</p>}
        </form>

        {serverDown && (
          <p className="error" role="alert">
            Can't reach the BankMate server, so logins and demo customers aren't available. Start it with <code>npm start</code> in the <code>backend</code> folder. This page retries every 10 seconds.
          </p>
        )}
        {demoUsers.length > 0 && mode === "login" && (
          <div className="demo-users">
            <p className="muted small">Or log in as a demo customer (password <code>{DEMO_PASSWORD}</code>):</p>
            <div className="demo-grid">
              {demoUsers.map((u) => (
                <button key={u.email} disabled={busy} onClick={() => submit(null, { email: u.email, password: DEMO_PASSWORD })}>
                  <span className={`badge ${u.customer_type}`}>{u.customer_type}</span>
                  <strong>{u.business_name || u.full_name}</strong>
                  <span className="muted small">{u.email}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
