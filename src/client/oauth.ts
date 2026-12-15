/**
 * AI-2: an AI app's authorization request reaches the sign-in and consent pages as a signed query
 * (`sig` plus the parameters named by `ba_param`). Better Auth wants exactly those back as `oauth_query`.
 */
export function oauthQuery(search = window.location.search): string | undefined {
  const params = new URLSearchParams(search);
  if (!params.has("sig")) return undefined;
  const signed = new Set(params.getAll("ba_param"));
  const picked = new URLSearchParams();
  for (const [key, value] of params) if (key === "sig" || key === "ba_param" || signed.has(key)) picked.append(key, value);
  return picked.toString();
}
