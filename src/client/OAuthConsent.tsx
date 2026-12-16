import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { accessHost, isMetadataClient, oauthQuery } from "./oauth.ts";

type ClientInfo = { client_id?: string; client_name?: string; name?: string };

// AI-2: the page an AI app sends the user to; the user approves read access or refuses.
export function OAuthConsent() {
  const query = oauthQuery();
  const search = new URLSearchParams(window.location.search);
  const clientId = search.get("client_id");
  // The name is the app's own choice; the host shows where the access really goes.
  const host = clientId ? accessHost(clientId, search.get("redirect_uri")) : null;
  const verified = clientId ? isMetadataClient(clientId) : false;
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
      <p className="consent-target">
        {host && <>Access will be sent to <strong>{host}</strong></>}
        {!verified && <span className="muted">{host ? " · " : ""}Unverified app: it chose this name itself.</span>}
      </p>
      <p>
        wants <strong>read access</strong> to everything you can see in mincio: it can search and read pages and
        databases. It cannot change anything.
      </p>
      <p className="consent-warning">Only allow this if you just started it from your AI app.</p>
      <p className="muted hint">You can end this access any time under Settings, Connected apps.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button className="btn btn-primary" type="button" disabled={busy || !appName} onClick={() => answer(true)}>Allow</button>
        <button className="btn" type="button" disabled={busy} onClick={() => answer(false)}>Deny</button>
      </div>
    </article>
  );
}
