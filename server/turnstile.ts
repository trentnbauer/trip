/** Cloudflare Turnstile verification, adapted from Garage's server/turnstile.js. */
export const INVALID_TURNSTILE = 'That didn’t check out. Try again.';
export const TURNSTILE_UNAVAILABLE = 'Couldn’t reach Cloudflare to check it. Try again.';

export async function verifyTurnstile(
  request: typeof fetch,
  secret: string,
  ip: string,
  token: unknown,
): Promise<string> {
  if (!secret.trim() || typeof token !== 'string' || !token.trim()) return INVALID_TURNSTILE;
  try {
    const response = await request(new URL('https://challenges.cloudflare.com/turnstile/v0/siteverify'), {
      method: 'POST',
      body: new URLSearchParams({ secret, response: token.slice(0, 2048), remoteip: ip }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return TURNSTILE_UNAVAILABLE;
    return (await response.json())?.success === true ? '' : INVALID_TURNSTILE;
  } catch {
    return TURNSTILE_UNAVAILABLE;
  }
}
