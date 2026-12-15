import { useState, type FormEvent } from "react";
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
    </article>
  );
}
