import { useCallback, useEffect, useState } from "react";
import "./App.css";
import { api, getToken, setToken } from "./api";
import Login from "./pages/Login";
import { Overview, SendMoney, Transactions, Insights, Assistant, Activity, Admin } from "./pages/Banking";
import Reminders, { DueBanner } from "./pages/Reminders";

const CUSTOMER_NAV = [
  ["overview", "Overview"],
  ["send", "Send Money"],
  ["transactions", "Transactions"],
  ["insights", "Spending Insights"],
  ["reminders", "Reminders"],
  ["assistant", "AI Assistant"],
  ["activity", "Security"],
];
const ADMIN_NAV = [["admin", "Bank records"], ["activity", "My activity"]];

function App() {
  const [me, setMe] = useState(null);
  const [checking, setChecking] = useState(Boolean(getToken()));
  const [page, setPage] = useState("overview");
  const [prefill, setPrefill] = useState(null);
  const [reminderTick, setReminderTick] = useState(0);
  const bumpReminders = () => setReminderTick((n) => n + 1);
  // Navigate, optionally carrying a prefilled transfer (from a reminder or the assistant).
  const go = (p, data = null) => { setPrefill(data); setPage(p); };

  const refresh = useCallback(async () => {
    try { setMe(await api("/me")); } catch { setMe(null); }
    setChecking(false);
  }, []);

  useEffect(() => {
    // State is set after /me resolves, not synchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (getToken()) refresh();
    const onLogout = () => { sessionStorage.clear(); setMe(null); };
    window.addEventListener("bankmate:logout", onLogout);
    return () => window.removeEventListener("bankmate:logout", onLogout);
  }, [refresh]);

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    setToken(null);
    sessionStorage.clear(); // saved chat and announced reminders belong to this login
    setMe(null);
  }

  if (checking) return <div className="login-page"><p className="muted">Loading…</p></div>;
  if (!me) return <Login onLogin={(user) => { setPage(user.customer_type === "admin" ? "admin" : "overview"); refresh(); }} />;

  const isAdmin = me.user.customer_type === "admin";
  const nav = isAdmin ? ADMIN_NAV : CUSTOMER_NAV;
  const title = nav.find(([k]) => k === page)?.[1] || "";

  return (
    <div className="app">
      <aside className="sidebar">
        <h2>BankMate AI</h2>
        <div className="who">
          <span className={`badge ${me.user.customer_type}`}>{me.user.customer_type}</span>
          <strong>{me.user.business_name || me.user.full_name}</strong>
          <span className="small">{me.user.email}</span>
        </div>
        <nav>
          {nav.map(([key, label]) => (
            <button key={key} className={page === key ? "active" : ""} onClick={() => go(key)}>{label}</button>
          ))}
          <button onClick={logout}>Log out</button>
        </nav>
      </aside>

      <main className="main-content">
        <header className="header"><h3>{title}</h3></header>
        {!isAdmin && <DueBanner go={go} refreshKey={reminderTick + page} />}
        {page === "overview" && <Overview me={me} go={go} />}
        {page === "send" && <SendMoney key={JSON.stringify(prefill)} me={me} prefill={prefill} onDone={() => { refresh(); bumpReminders(); }} />}
        {page === "transactions" && <Transactions />}
        {page === "insights" && <Insights />}
        {page === "assistant" && <Assistant me={me} go={go} onRemindersChanged={bumpReminders} />}
        {page === "reminders" && <Reminders go={go} onChange={bumpReminders} />}
        {page === "activity" && <Activity />}
        {page === "admin" && isAdmin && <Admin />}
      </main>
    </div>
  );
}

export default App;
