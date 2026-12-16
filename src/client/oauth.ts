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

/**
 * AI-2: an app identified by a metadata document (CIMD) uses the document's https URL as its client_id;
 * the URL's host vouches for the app. Every other app registered itself under a name of its own choosing.
 */
export function isMetadataClient(clientId: string): boolean {
  return hostOf(clientId, "https:") !== null;
}

/** AI-2: the host the consent page names as where the access goes: the client_id URL's host for a
 * metadata-document app, otherwise the host of the redirect address the request carries. */
export function accessHost(clientId: string, redirectUri: string | null): string | null {
  return hostOf(clientId, "https:") ?? (redirectUri ? hostOf(redirectUri) : null);
}

function hostOf(value: string, protocol?: string): string | null {
  try {
    const url = new URL(value);
    if (protocol && url.protocol !== protocol) return null;
    return url.host || null;
  } catch {
    return null;
  }
}
