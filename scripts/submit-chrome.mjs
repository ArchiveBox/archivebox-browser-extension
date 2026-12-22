import { execFileSync } from 'node:child_process';
// WXT's v2 access token option accepts the same OAuth scope as v1.
// Keep the short-lived token in the submit process, out of argv and logs.
const { CHROME_CLIENT_ID: client_id, CHROME_CLIENT_SECRET: client_secret, CHROME_REFRESH_TOKEN: refresh_token } = process.env;
const response = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
  body: new URLSearchParams({ client_id, client_secret, refresh_token, grant_type: 'refresh_token' }),
});
if (!response.ok) throw new Error(`Chrome authorization failed (HTTP ${response.status})`);
const { access_token } = await response.json();
if (!access_token) throw new Error('Missing Chrome access token');
execFileSync('pnpm', ['submit:chrome', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, CHROME_API_VERSION: 'v2', CHROME_PUBLISHER_ID: '0add0104-de88-47d1-bebc-8f70e19181ec', CHROME_SERVICE_ACCOUNT_ACCESS_TOKEN: access_token },
});
