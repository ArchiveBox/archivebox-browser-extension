/** Submit the draft already uploaded and validated by WXT. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';

const { reviewerNotes: notes } = JSON.parse(readFileSync('docs/edge/listing.json'));
assert.ok(notes.trim() && notes.length < 2000);
const { EDGE_PRODUCT_ID, EDGE_CLIENT_ID, EDGE_API_KEY } = process.env;
assert.ok(EDGE_PRODUCT_ID && EDGE_CLIENT_ID && EDGE_API_KEY);
const url = `https://api.addons.microsoftedge.microsoft.com/v1/products/${encodeURIComponent(EDGE_PRODUCT_ID)}/submissions`;
const headers = { 'X-ClientID': EDGE_CLIENT_ID, Authorization: `ApiKey ${EDGE_API_KEY}` };

// WXT 6.2 posts an empty object and discards the asynchronous operation ID.
// Edge requires certification notes on each submission. Never repeat the POST
// if the status check fails, since the store may already be reviewing it.
const response = await fetch(url, {
  method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({ notes }), redirect: 'error', signal: AbortSignal.timeout(30000),
});
assert.ok(response.ok, `Edge submission failed (HTTP ${response.status})`);
const operation = response.headers.get('Location');
assert.ok(operation, 'Missing Edge submission operation ID. Check Partner Center.');
console.log('Edge submission operation', operation);
const deadline = Date.now() + 300000;
while (true) {
  const result = await fetch(`${url}/operations/${encodeURIComponent(operation)}`, {
    headers, redirect: 'error', signal: AbortSignal.timeout(30000),
  });
  assert.ok(result.ok, `Edge status failed (HTTP ${result.status}). Check Partner Center.`);
  const { status, message } = await result.json();
  if (status === 'Succeeded') break;
  assert.equal(status, 'InProgress', `Edge submission ${status}: ${message ?? 'Check Partner Center'}`);
  assert.ok(Date.now() < deadline, 'Edge submission still processing. Check Partner Center.');
  await setTimeout(5000);
}
console.log('Edge accepted the submission for certification.');
