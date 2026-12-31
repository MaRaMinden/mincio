# Accounts and access

Part of the [mincio spec](../../SPEC.md), which has the scope, the list of all requirements and how checks work.

**AC-1 · Password sign-in** (M1). Users sign in with email and password. There is no sign-up page and no email sending. Server commands manage accounts:

- `user add <email>` creates an account and prints a generated password.
- `user reset-password <email>` prints a new password and ends that user's sessions.
- `user remove <email>` deletes the account, its sessions and its API keys; the user's pages stay.

Users can change their own password in settings; it must have at least 12 characters, and their other browsers and devices are signed out while this one stays signed in. "Sign out" is in the sidebar. When a session ends (it expired, or `reset-password` ended it), the next request shows the sign-in page instead of the app, and signing in returns to the same address; a change refused that way says "You were signed out. The change was not saved." Open pages end with their session too: within 10 s the server closes the live connection of a tab whose session has ended, so nothing typed there is stored any more, and it sends that tab no further change events.

- unit: each command does what it says, and a removed user's pages still exist.
- unit: after `reset-password`, `remove`, a password change on another device or expiry, the open pages of the ended session close and nothing typed there is stored; the device that changed the password stays connected.
- unit: the change-event stream of an ended session ends and sends nothing more.
- e2e: changing the password keeps this browser signed in, also when the page tree reloads at that moment.
- e2e: an open page shows the sign-in page within 15 s of its session ending, without a click.
- e2e: a user changes their password in settings; the old one stops working, and a new password under 12 characters is refused.
- e2e: when the session ends, the app shows the sign-in page and keeps the address, a refused change says it was not saved, and signing in returns to the page.
- e2e: Settings has a "Source" link to the repository that opens in a new tab (AGPL-3.0 §13).

**AC-2 · Authentik sign-in (OIDC)** (M0). Setting three environment variables (issuer URL, client ID, client secret) adds a "Sign in with Authentik" button. A first sign-in creates an account automatically; if an account with the same email exists and Authentik reports that email as verified (`email_verified: true`), the two are linked; an unverified email is never linked and the sign-in page says so. Two rules in Authentik keep this safe, and the setup docs state them: the mincio application is bound to a group, so only members of that group can sign in at all, and users cannot change their own email address (self-service email changes are off in the user settings flow), so nobody can claim a teammate's address.

- e2e, against a mock OIDC provider: a first sign-in creates an account, a sign-in with an existing email links to that account, and a sign-in whose email Authentik has not verified does not link and signs nobody in.

**AC-3 · Access** (M0). Everyone who is signed in can read and edit everything. Every HTTP, WebSocket and MCP request without a valid session, API key or OAuth token gets status 401 and no data, with these exceptions, which hold no workspace data:

- `/health` (REL-1);
- `/api/config`, which tells the sign-in page whether to show the Authentik button;
- `/api/auth/*`: sign-in and the OAuth endpoints, where Better Auth itself checks what needs a session;
- `/.well-known/*`: OAuth discovery for AI apps (AI-2);
- the files of the web app itself (HTML, scripts, styles, fonts), which any other GET outside `/api`, `/mcp` and `/files` returns.

Checks:

- unit: every route in the route list, apart from these exceptions, returns 401 without credentials.
- unit: a connection that drops while its session is checked does not stop the server.
