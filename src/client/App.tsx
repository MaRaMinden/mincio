import { useCallback, useEffect, useState } from "react";
import { BrowserRouter, Route, Routes, useLocation, useMatch, useNavigate } from "react-router";
import { api, onSessionEnded, type Me } from "./api.ts";
import { OAuthConsent } from "./OAuthConsent.tsx";
import { PageView } from "./PageView.tsx";
import { Search } from "./Search.tsx";
import { Settings } from "./Settings.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { SignIn } from "./SignIn.tsx";
import { Trash } from "./Trash.tsx";
import { TrashedNotice } from "./TrashedNotice.tsx";
import { connectEvents, dismissError, reloadTree, useTree } from "./tree.ts";

type State = { status: "loading" } | { status: "signed-out" } | { status: "signed-in"; me: Me };

export function App() {
  const [state, setState] = useState<State>({ status: "loading" });

  const load = useCallback(() => {
    api<Me>("/api/me").then(
      (me) => setState({ status: "signed-in", me }),
      () => setState({ status: "signed-out" }),
    );
  }, []);

  useEffect(load, [load]);

  // Any 401 means the session is gone: show sign-in at the current URL, which sign-in returns to.
  useEffect(
    () =>
      onSessionEnded(() => {
        setState((s) => (s.status === "signed-in" ? { status: "signed-out" } : s));
      }),
    [],
  );

  if (state.status === "loading") return null;
  if (state.status === "signed-out") return <SignIn onSignedIn={load} />;
  return (
    <BrowserRouter>
      <Shell me={state.me} onSignedOut={() => setState({ status: "signed-out" })} />
    </BrowserRouter>
  );
}

function Shell({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const currentId = useMatch("/p/:id")?.params.id;
  const { error } = useTree();
  // Phone width only: whether the sidebar is open over the page (UI-1).
  const [menuOpen, setMenuOpen] = useState(false);
  // SE-1: the search box (Ctrl/Cmd+K or the sidebar's button).
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // PG-8: the drawing editor covers the app, which is out of reach until it closes.
      if (document.getElementById("root")?.inert) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        e.stopPropagation();
        setSearching(true);
      }
    };
    // Capture phase: the editor must not take the shortcut first.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // PG-1: load the tree and keep it current through change events.
  useEffect(() => {
    void reloadTree().catch(() => {});
    return connectEvents();
  }, []);

  // UI-1: opening a page hides the phone sidebar again.
  useEffect(() => setMenuOpen(false), [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  async function signOut() {
    await api("/api/auth/sign-out", { method: "POST", body: "{}" });
    navigate("/");
    onSignedOut();
  }

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">mincio</span>
        <button className="btn" type="button" aria-expanded={menuOpen} aria-controls="sidebar" onClick={() => setMenuOpen(true)}>
          Pages
        </button>
      </header>
      <Sidebar open={menuOpen} currentId={currentId} onClose={() => setMenuOpen(false)} onSearch={() => setSearching(true)} onSignOut={signOut} />
      {searching && <Search onClose={() => setSearching(false)} />}
      <main className="content">
        {error && (
          <div className="banner" role="alert">
            <span>{error}</span>
            <button type="button" className="btn" onClick={dismissError}>Dismiss</button>
          </div>
        )}
        <Routes>
          <Route path="/p/:id" element={<PageView me={me} />} />
          <Route path="/trash" element={<Trash />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/oauth/consent" element={<OAuthConsent />} />
          <Route
            path="*"
            element={
              <article className="page">
                <h1>Welcome, {me.name}</h1>
                <p>You are signed in as {me.email}. Create a page with “+ New page” in the sidebar.</p>
              </article>
            }
          />
        </Routes>
      </main>
      <TrashedNotice />
    </div>
  );
}
