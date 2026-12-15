import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { oauthQuery } from "./oauth.ts";

type ClientInfo = { client_id?: string; client_name?: string; name?: string };

// AI-2: the page an AI app sends the user to; the user approves read access or refuses.
export function OAuthConsent() {
  const query = oauthQuery();
  const clientId = new URLSearchParams(window.location.search).get("client_id");
  const [appName, setAppName] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!clientId) return;
    api<ClientInfo>(`/api/auth/oauth2/public-client?client_id=${encodeURIComponent(clientId)}`).then(
      (client) => setAppName(client.client_name ?? client.name ?? "An AI app"),
      () => setAppName("An AI app"),
    );
  }, [clientId]);

  async function answer(accept: boolean) {
    setBusy(true);
    setError("");
    try {
      const { url } = await api<{ url: string }>("/api/auth/oauth2/consent", {
        method: "POST",
        body: JSON.stringify({ accept, oauth_query: query }),
      });
      window.location.href = url;
    } catch {
      setError("This request has expired. Start again in the app.");
      setBusy(false);
    }
  }

  if (!query || !clientId) {
    return (
      <article className="page">
        <h1>Nothing to approve</h1>
        <p>Start the connection from your AI app.</p>
      </article>
    );
  }
  return (
    <article className="page consent">
      <h1>{appName ?? "…"}</h1>
      <p>
        wants <strong>read access</strong> to everything you can see in suction: it can search and read pages and
        databases. It cannot change anything.
      </p>
      <p className="muted hint">You can end this access any time under Settings, Connected apps.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button className="btn btn-primary" type="button" disabled={busy || !appName} onClick={() => answer(true)}>Allow</button>
        <button className="btn" type="button" disabled={busy} onClick={() => answer(false)}>Deny</button>
      </div>
    </article>
  );
}
