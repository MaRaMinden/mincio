// A minimal OpenID Connect provider standing in for Authentik in the e2e tests (AC-2).
// Its sign-in page asks for an email and a name and signs in as whoever you type; an
// "Email verified" checkbox (ticked by default) sets the email_verified claim.
// ID tokens are signed with RS256 by a key made at startup; no dependency needed.
// Test use only: it checks nothing beyond what the tests need.
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";

export const MOCK_CLIENT_ID = "mincio-e2e";
export const MOCK_CLIENT_SECRET = "mincio-e2e-secret";

type Person = { email: string; name: string; verified: boolean };
type Grant = Person & { nonce?: string };

export async function startOidcMock(port: number): Promise<string> {
  const issuer = `http://localhost:${port}`;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "mock-key";
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };
  const codes = new Map<string, Grant>();
  const accessTokens = new Map<string, Person>();

  const base64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");
  const sub = (email: string) => `mock-${email}`;

  function idToken(grant: Grant): string {
    const now = Math.floor(Date.now() / 1000);
    const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
    const payload = base64url(
      JSON.stringify({
        iss: issuer,
        aud: MOCK_CLIENT_ID,
        sub: sub(grant.email),
        email: grant.email,
        email_verified: grant.verified,
        name: grant.name,
        nonce: grant.nonce,
        iat: now,
        exp: now + 300,
      }),
    );
    const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(privateKey);
    return `${header}.${payload}.${base64url(signature)}`;
  }

  const readBody = async (req: IncomingMessage) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    return new URLSearchParams(body);
  };
  const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    const json = (data: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };

    if (url.pathname === "/.well-known/openid-configuration") {
      return json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        scopes_supported: ["openid", "email", "profile"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      });
    }
    if (url.pathname === "/jwks") return json({ keys: [jwk] });

    if (url.pathname === "/authorize" && req.method === "GET") {
      // The sign-in page: the authorize parameters ride along as hidden fields.
      const hidden = ["redirect_uri", "state", "nonce"]
        .map((k) => `<input type="hidden" name="${k}" value="${escape(url.searchParams.get(k) ?? "")}">`)
        .join("");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(
        `<!doctype html><title>Mock Authentik</title><form method="post" action="/authorize">${hidden}` +
          `<label>Email <input name="email" type="email" required></label>` +
          `<label>Name <input name="name" required></label>` +
          `<label><input name="verified" type="checkbox" checked> Email verified</label>` +
          `<button type="submit">Continue</button></form>`,
      );
    }
    if (url.pathname === "/authorize" && req.method === "POST") {
      const form = await readBody(req);
      const code = randomUUID();
      codes.set(code, {
        email: form.get("email") ?? "",
        name: form.get("name") ?? "",
        verified: form.has("verified"),
        nonce: form.get("nonce") || undefined,
      });
      const back = new URL(form.get("redirect_uri") ?? "");
      back.searchParams.set("code", code);
      back.searchParams.set("state", form.get("state") ?? "");
      back.searchParams.set("iss", issuer);
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }

    if (url.pathname === "/token" && req.method === "POST") {
      const grant = codes.get((await readBody(req)).get("code") ?? "");
      if (!grant) return json({ error: "invalid_grant" }, 400);
      const accessToken = randomUUID();
      accessTokens.set(accessToken, grant);
      return json({ access_token: accessToken, token_type: "Bearer", expires_in: 300, id_token: idToken(grant) });
    }
    if (url.pathname === "/userinfo") {
      const person = accessTokens.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));
      if (!person) return json({ error: "invalid_token" }, 401);
      return json({ sub: sub(person.email), email: person.email, email_verified: person.verified, name: person.name });
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(port, resolve));
  return issuer;
}
