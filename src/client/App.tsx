import { useCallback, useEffect, useState } from "react";
import { api, type Me } from "./api.ts";
import { SignIn } from "./SignIn.tsx";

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

  async function signOut() {
    await api("/api/auth/sign-out", { method: "POST", body: "{}" });
    setState({ status: "signed-out" });
  }

  if (state.status === "loading") return null;
  if (state.status === "signed-out") return <SignIn onSignedIn={load} />;

  // M0 shell: the page tree and editor arrive in M1 (see docs/design/page.png).
  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Pages">
        <div className="sidebar-head">
          <span className="brand">suction</span>
        </div>
        <span className="sidebar-item muted">No pages yet</span>
        <div className="sidebar-spacer" />
        <button className="sidebar-item muted" type="button" onClick={signOut}>Sign out</button>
      </nav>
      <main className="content">
        <article className="page">
          <h1>Welcome, {state.me.name}</h1>
          <p>You are signed in as {state.me.email}. Pages and databases arrive in the next milestones.</p>
        </article>
      </main>
    </div>
  );
}
