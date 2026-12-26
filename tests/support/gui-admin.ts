/**
 * The GUI admin routes require the per-process session token every rendered page carries.
 * Tests read that token from the page the way a browser does instead of calling admin routes bare.
 */
const tokens = new Map<string, string>();

export async function adminToken(baseUrl: string): Promise<string> {
  const known = tokens.get(baseUrl);
  if (known !== undefined) return known;
  const response = await fetch(`${baseUrl}/`);
  const html = await response.text();
  const match = /<meta name="csrf-token" content="([^"]+)"/.exec(html);
  if (match === null || match[1] === undefined) {
    throw new Error('the GUI page did not carry a session token');
  }
  const token = match[1].replace(/&amp;/g, '&');
  tokens.set(baseUrl, token);
  return token;
}

/** Form body with the session token applied, matching what the page's own script would submit. */
export async function adminForm(baseUrl: string, fields: Record<string, string>): Promise<string> {
  const params = new URLSearchParams(fields);
  params.set('_csrf', await adminToken(baseUrl));
  return params.toString();
}

/** Extra request headers for JSON admin calls. */
export async function adminJsonHeaders(baseUrl: string, contentType = 'application/json'): Promise<Record<string, string>> {
  return { 'content-type': contentType, 'x-csrf-token': await adminToken(baseUrl) };
}
