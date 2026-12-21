/** On/off variables are written true / false; anything else (unset, typos) is off. */
export const envBool = (value: string | undefined): boolean => value?.trim().toLowerCase() === 'true';

/** Which security integrations are on. Each *_DISABLE=true is the way back in: it wins over any other setting. */
export function securityIntegrations(env: Record<string, string | undefined>) {
  const turnstileOff = envBool(env.TURNSTILE_DISABLE);
  return {
    crowdsec: !envBool(env.CROWDSEC_DISABLE) && !!env.CROWDSEC_LAPI_URL?.trim() && !!env.BOUNCER_KEY_trip?.trim(),
    fail2ban: !envBool(env.FAIL2BAN_DISABLE) && !!env.FAIL2BAN_DIR?.trim(),
    turnstileSiteKey: turnstileOff ? '' : env.TURNSTILE_SITE_KEY?.trim() || '',
    turnstileSecret: turnstileOff ? '' : env.TURNSTILE_SECRET_KEY?.trim() || '',
  };
}
