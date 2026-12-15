import { useCallback, useEffect, useState } from "react";
import { api, type Me } from "./api.ts";
import { Settings } from "./Settings.tsx";
import { SignIn } from "./SignIn.tsx";

type State = { status: "loading" } | { status: "signed-out" } | { status: "signed-in"; me: Me };

export function App() {
  const [state, setState] = useState<State>({ status: "loading" });
  // Phone width only: whether the sidebar is open over the page (UI-1).
  const [menuOpen, setMenuOpen] = useState(false);
  // M0 has no router yet; PG-1 brings pages and URLs.
  const [view, setView] = useState<"home" | "settings">("home");

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const load = useCallback(() => {
    api<Me>("/api/me").then(
      (me) => setState({ status: "signed-in", me }),
      () => setState({ status: "signed-out" }),
    );
  }, []);

  useEffect(load, [load]);

  async function signOut() {
    await api("/api/auth/sign-out", { method: "POST", body: "{}" });
    setView("home");
    setState({ status: "signed-out" });
  }

  function show(next: "home" | "settings") {
    setView(next);
    setMenuOpen(false);
  }

  if (state.status === "loading") return null;
  if (state.status === "signed-out") return <SignIn onSignedIn={load} />;

  // M0 shell: the page tree and editor arrive in M1 (see docs/design/page.png).
  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">suction</span>
        <button className="btn" type="button" aria-expanded={menuOpen} aria-controls="sidebar" onClick={() => setMenuOpen(true)}>
          Pages
        </button>
      </header>
      <nav id="sidebar" className={menuOpen ? "sidebar open" : "sidebar"} aria-label="Pages">
        <div className="sidebar-head">
          <button className="brand brand-link" type="button" onClick={() => show("home")}>suction</button>
          <button className="btn sidebar-close" type="button" onClick={() => setMenuOpen(false)}>Close</button>
        </div>
        <span className="sidebar-item muted">No pages yet</span>
        <div className="sidebar-spacer" />
        <button
          className={view === "settings" ? "sidebar-item active" : "sidebar-item"}
          type="button"
          aria-current={view === "settings" ? "page" : undefined}
          onClick={() => show("settings")}
        >
          Settings
        </button>
        <button className="sidebar-item muted" type="button" onClick={signOut}>Sign out</button>
      </nav>
      <main className="content">
        {view === "settings" ? (
          <Settings />
        ) : (
          <article className="page">
            <h1>Welcome, {state.me.name}</h1>
            <p>You are signed in as {state.me.email}. Pages and databases arrive in the next milestones.</p>
          </article>
        )}
      </main>
    </div>
  );
}
