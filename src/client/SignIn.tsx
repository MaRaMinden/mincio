import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api.ts";
import { oauthQuery } from "./oauth.ts";

// AC-1 and AC-2: email and password, plus "Sign in with Authentik" when the server has OIDC set up.
export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [oidc, setOidc] = useState(false);

  useEffect(() => {
    // AC-2: Better Auth sends the user back here with ?error=… when an OIDC sign-in is refused.
    const code = new URLSearchParams(window.location.search).get("error");
    if (code === "account_not_linked") {
      setError("Authentik has not verified this email, so it can't be linked to a mincio account.");
    } else if (code) {
      setError("Sign-in with Authentik failed.");
    }
  }, []);

  useEffect(() => {
    api<{ oidc: boolean }>("/api/config").then((c) => setOidc(c.oidc), () => setOidc(false));
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      // AI-2: when an AI app sent the user here, Better Auth answers with the page to continue on (consent).
      const result = await api<{ redirect?: boolean; url?: string }>("/api/auth/sign-in/email", {
        method: "POST",
        body: JSON.stringify({ email, password, oauth_query: oauthQuery() }),
      });
      if (result?.redirect && result.url) window.location.href = result.url;
      else onSignedIn();
    } catch {
      setError("Email or password is wrong.");
    } finally {
      setBusy(false);
    }
  }

  async function signInWithAuthentik() {
    // Better Auth registers OIDC providers as social providers (generic-oauth plugin).
    const { url } = await api<{ url: string }>("/api/auth/sign-in/social", {
      method: "POST",
      body: JSON.stringify({ provider: "authentik", callbackURL: "/", errorCallbackURL: "/" }),
    });
    window.location.href = url;
  }

  return (
    <main className="signin">
      <form className="signin-box" onSubmit={submit}>
        <span className="brand">mincio</span>
        <h1>Sign in</h1>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>Sign in</button>
        {oidc && (
          <>
            <span className="divider">or</span>
            <button className="btn" type="button" onClick={signInWithAuthentik}>Sign in with Authentik</button>
          </>
        )}
      </form>
    </main>
  );
}
