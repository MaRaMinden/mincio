import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "./api.ts";

const MIN_PASSWORD_LENGTH = 12;

// AC-1: users change their own password here; it must have at least 12 characters.
export function Settings() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setMessage({ ok: false, text: `The new password needs at least ${MIN_PASSWORD_LENGTH} characters.` });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      // Other browsers and devices are signed out; this one stays signed in.
      await api("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword, revokeOtherSessions: true }),
      });
      setCurrentPassword("");
      setNewPassword("");
      setMessage({ ok: true, text: "Your password has been changed." });
    } catch (error) {
      const wrong = error instanceof ApiError && error.status === 400 && /invalid password/i.test(error.message);
      setMessage({ ok: false, text: wrong ? "The current password is wrong." : "The password could not be changed." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="page">
      <h1>Settings</h1>
      <form className="settings-form" onSubmit={submit}>
        <h2>Change password</h2>
        <div className="field">
          <label htmlFor="current-password">Current password</label>
          <input id="current-password" type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="new-password">New password</label>
          <input id="new-password" type="password" autoComplete="new-password" required value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
        </div>
        <p className="muted hint">At least {MIN_PASSWORD_LENGTH} characters. Other devices are signed out.</p>
        {message && (
          <p className={message.ok ? "success" : "error"} role={message.ok ? "status" : "alert"}>
            {message.text}
          </p>
        )}
        <button className="btn btn-primary" type="submit" disabled={busy}>Change password</button>
      </form>
      <ApiKeys />
      <ConnectedApps />
      {/* AGPL-3.0 §13: people using mincio over the network can get its source. */}
      <p className="muted hint">
        mincio is open source (AGPL-3.0). <a href="https://github.com/MaRaMinden/mincio" target="_blank" rel="noopener noreferrer">Source</a>
      </p>
    </article>
  );
}

type KeyRow = {
  id: string;
  name: string | null;
  start: string | null;
  createdAt: string;
  lastRequest: string | null;
  permissions: Record<string, string[]> | null;
};

/** AI-6: whether a key may write, as the server decided when the key was made. */
const canWrite = (key: KeyRow) => key.permissions?.workspace?.includes("write") ?? false;

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString() : "never");

// AI-2: personal API keys for Claude Code, local models and scripts. A key is shown once.
function ApiKeys() {
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [name, setName] = useState("");
  const [write, setWrite] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const result = await api<{ apiKeys: KeyRow[] }>("/api/auth/api-key/list");
    setKeys(result.apiKeys);
  }, []);
  useEffect(() => void load().catch(() => setError("The keys could not be loaded.")), [load]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      // AI-6: "Allow writing" decides the key's permissions once, on the server.
      const body = write ? { name: name.trim(), metadata: { write: true } } : { name: name.trim() };
      const result = await api<{ key: string }>("/api/auth/api-key/create", { method: "POST", body: JSON.stringify(body) });
      setCreated(result.key);
      setCopied(false);
      setName("");
      setWrite(false);
      await load();
    } catch {
      setError("The key could not be created. Names have 1 to 32 characters.");
    }
  }

  async function revoke(id: string) {
    setError("");
    try {
      await api("/api/auth/api-key/delete", { method: "POST", body: JSON.stringify({ keyId: id }) });
      await load();
    } catch {
      setError("The key could not be revoked.");
    }
  }

  async function copy() {
    if (!created) return;
    await navigator.clipboard?.writeText(created).catch(() => {});
    setCopied(true);
  }

  return (
    <section className="settings-form" aria-labelledby="api-keys-heading">
      <h2 id="api-keys-heading">API keys</h2>
      <p className="muted hint">
        For Claude Code, local models and scripts: send the key as <code>Authorization: Bearer &lt;key&gt;</code> to{" "}
        <code>{window.location.origin}/mcp</code>. A key can only read, unless you allow writing when you create it:
        then the AI can also create and change pages and rows and move them to the trash. Its changes show “Edited by AI”.
      </p>
      <form className="settings-form" onSubmit={create}>
        <div className="field">
          <label htmlFor="key-name">Key name</label>
          <input id="key-name" required maxLength={32} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <label className="checkbox">
          <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} /> Allow writing
        </label>
        <button className="btn btn-primary" type="submit">Create key</button>
      </form>
      {created && (
        <section className="new-key" aria-label="New key">
          <p>Copy this key now. You won’t see it again.</p>
          <input aria-label="Your new key" readOnly value={created} onFocus={(e) => e.currentTarget.select()} />
          <button className="btn" type="button" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
        </section>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <ul className="key-list" aria-label="API keys">
        {keys.map((key) => (
          <li key={key.id}>
            <span className="key-info">
              <span>{key.name || "Unnamed key"}</span>
              <span className="muted hint">
                {key.start}… · {canWrite(key) ? "can write" : "read only"} · created {formatDate(key.createdAt)} · last used {formatDate(key.lastRequest)}
              </span>
            </span>
            <button className="btn" type="button" onClick={() => revoke(key.id)}>Revoke</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

type Consent = { id: string; clientId: string; scopes: string[] | string };

// AI-2: the AI apps the user approved through OAuth; revoking ends their access on the next request.
function ConnectedApps() {
  const [apps, setApps] = useState<{ id: string; name: string; write: boolean }[]>([]);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const consents = await api<Consent[]>("/api/auth/oauth2/get-consents");
    const named = await Promise.all(
      consents.map(async (consent) => {
        const client = await api<{ client_name?: string; name?: string }>(
          `/api/auth/oauth2/public-client?client_id=${encodeURIComponent(consent.clientId)}`,
        ).catch(() => null);
        const scopes = Array.isArray(consent.scopes) ? consent.scopes : String(consent.scopes ?? "").split(" ");
        return { id: consent.id, name: client?.client_name ?? client?.name ?? "An AI app", write: scopes.includes("write") };
      }),
    );
    setApps(named);
  }, []);
  useEffect(() => void load().catch(() => setError("The apps could not be loaded.")), [load]);

  async function revoke(id: string) {
    setError("");
    try {
      await api("/api/auth/oauth2/delete-consent", { method: "POST", body: JSON.stringify({ id }) });
      await load();
    } catch {
      setError("The app could not be revoked.");
    }
  }

  return (
    <section className="settings-form" aria-labelledby="apps-heading">
      <h2 id="apps-heading">Connected apps</h2>
      <p className="muted hint">AI apps you approved with “Allow”. They can read what you can see; those you also allowed changes can write.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <ul className="key-list" aria-label="Connected apps">
        {apps.map((app) => (
          <li key={app.id}>
            <span className="key-info">
              <span>{app.name}</span>
              <span className="muted hint">{app.write ? "can write" : "read only"}</span>
            </span>
            <button className="btn" type="button" onClick={() => revoke(app.id)}>Revoke</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
