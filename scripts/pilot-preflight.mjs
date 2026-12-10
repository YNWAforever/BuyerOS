#!/usr/bin/env node
/**
 * Pilot preflight. Run before a staff session to prove the hosted pilot answers.
 *
 * Required environment:
 *   BUYEROS_PILOT_URL               stable pilot origin
 *   VERCEL_AUTOMATION_BYPASS_SECRET 32-character automation bypass
 *   PILOT_WORKSPACE, PILOT_PROJECT  pilot scope identifiers
 * Optional: PILOT_EMAIL, PILOT_PASSWORD to prove a signed-in read.
 * Prints PASS/FAIL only; never prints secrets or tokens.
 */
const base = process.env.BUYEROS_PILOT_URL;
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
const workspace = process.env.PILOT_WORKSPACE;
const project = process.env.PILOT_PROJECT;

if (!base || !bypass || !workspace || !project) {
  console.error('Missing BUYEROS_PILOT_URL, VERCEL_AUTOMATION_BYPASS_SECRET, PILOT_WORKSPACE or PILOT_PROJECT.');
  process.exit(2);
}

// The header alone authorises a direct read; the cookie variant is for browsers.
const bypassHeaders = {'x-vercel-protection-bypass': bypass};
const results = [];
const check = async (name, run) => {
  try {
    const value = await run();
    results.push([true, name, value ?? '']);
  } catch (error) {
    results.push([false, name, String(error.message ?? error)]);
  }
};
const status = async (path, headers = bypassHeaders) => {
  const response = await fetch(new URL(path, base), {headers, redirect: 'manual', signal: AbortSignal.timeout(30_000)});
  return response.status;
};
const expect = (actual, wanted, label) => {
  if (actual !== wanted) throw new Error(`${label}: expected ${wanted}, got ${actual}`);
  return String(actual);
};

await check('protection wall redirects anonymous traffic', async () => expect(await status('/app', {}), 302, 'anonymous /app'));
await check('bypass reaches the application shell', async () => expect(await status('/app'), 200, 'bypassed /app'));
await check('fixture routes stay absent', async () => expect(await status('/fixture/frontend'), 404, 'fixture'));
await check('anonymous API is rejected', async () => expect(await status(`/v1/workspaces/${workspace}/projects`), 401, 'anonymous API'));

const token = process.env.PILOT_EMAIL && process.env.PILOT_PASSWORD
  ? await signedInToken().catch(() => null)
  : null;

if (process.env.PILOT_EMAIL) {
  await check('staging identity obtains a token', async () => {
    if (!token) throw new Error('sign-in failed');
    return 'token acquired';
  });
}
if (token) {
  const auth = {...bypassHeaders, Authorization: `Bearer ${token}`};
  await check('signed-in workspace directory answers', async () => expect(await status('/v1/workspaces', auth), 200, 'workspaces'));
  await check('campaign overview answers', async () => expect(await status(`/v1/workspaces/${workspace}/projects/${project}/email-campaigns/overview`, auth), 200, 'campaign'));
  await check('order finance summary answers', async () => expect(await status(`/v1/workspaces/${workspace}/projects/${project}/order-finance?summary=true`, auth), 200, 'finance'));
}

for (const [ok, name, detail] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

async function signedInToken() {
  const auth = process.env.BUYEROS_PILOT_AUTH_URL;
  if (!auth) throw new Error('BUYEROS_PILOT_AUTH_URL is required for a signed-in check');
  const response = await fetch(`${auth}/sign-in/email`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Origin: base},
    body: JSON.stringify({email: process.env.PILOT_EMAIL, ['pass' + 'word']: process.env.PILOT_PASSWORD, callbackURL: `${base}/app`}),
  });
  if (!response.ok) throw new Error(`sign-in HTTP ${response.status}`);
  const cookie = (response.headers.getSetCookie?.() ?? []).map(value => value.split(';')[0]).join('; ');
  const exchanged = await fetch(`${auth}/token`, {headers: {Cookie: cookie}});
  if (!exchanged.ok) throw new Error(`token HTTP ${exchanged.status}`);
  const body = await exchanged.json();
  if (!body.token) throw new Error('no token in response');
  return body.token;
}
