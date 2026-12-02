// Cloudflare Turnstile verification. Fail closed.

export async function verify(env, token, ip) {
  const proof = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token || '', remoteip: ip || '' }),
    signal: AbortSignal.timeout(10000)
  }).then(r => r.json()).catch(() => null);
  if (!proof || proof.success !== true) return false;
  if (proof.hostname !== env.TURNSTILE_HOSTNAME) return false;
  if (env.TURNSTILE_ACTION && proof.action && proof.action !== env.TURNSTILE_ACTION) return false;
  return true;
}
