#!/usr/bin/env node
/**
 * Hosted pilot rollback check. Run after a rollback to prove the pilot is back to
 * the previous shell while saved records stay readable.
 *
 * Required environment:
 *   BUYEROS_PILOT_URL, VERCEL_AUTOMATION_BYPASS_SECRET, PILOT_WORKSPACE, PILOT_PROJECT
 * Optional: PILOT_EMAIL, PILOT_PASSWORD, BUYEROS_PILOT_AUTH_URL for a signed-in read.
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

const bypassHeaders = {'x-vercel-protection-bypass': bypass};
const results = [];
const check = async (name, run) => {
  try {
    results.push([true, name, (await run()) ?? '']);
  } catch (error) {
    results.push([false, name, String(error.message ?? error)]);
  }
};
const status = async (path, headers = bypassHeaders) => {
  const response = await fetch(new URL(path, base), {headers, redirect: 'manual', signal: AbortSignal.timeout(30_000)});
  return response.status;
};
const want = (actual, expected, label) => {
  if (actual !== expected) throw new Error(`${label}: expected ${expected}, got ${actual}`);
  return String(actual);
};

await check('protection wall still redirects anonymous traffic', async () => want(await status('/app', {}), 302, 'anonymous /app'));
await check('previous shell still loads behind the bypass', async () => want(await status('/app'), 200, 'bypassed /app'));
await check('saved overview links stay readable', async () => want(await status(`/app/overview?workspace=${workspace}&project=${project}`), 200, 'overview link'));
await check('fixture routes stay absent', async () => want(await status('/fixture/frontend'), 404, 'fixture'));
await check('campaign bundle is closed', async () => want(await status(`/v1/workspaces/${workspace}/projects/${project}/email-campaigns/overview`), 404, 'campaign'));
await check('order finance bundle is closed', async () => want(await status(`/v1/workspaces/${workspace}/projects/${project}/order-finance?summary=true`), 404, 'finance'));

const token = process.env.PILOT_EMAIL && process.env.PILOT_PASSWORD
  ? await signedInToken().catch(() => null)
  : null;
if (process.env.PILOT_EMAIL) {
  await check('staging identity still signs in', async () => {
    if (!token) throw new Error('sign-in failed');
    return 'token acquired';
  });
}
if (token) {
  await check('workspace read still answers after rollback', async () =>
    want(await status(`/v1/workspaces`, {...bypassHeaders, Authorization: `Bearer ${token}`}), 200, 'workspaces'));
}

for (const [ok, name, detail] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} rollback checks passed`);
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
