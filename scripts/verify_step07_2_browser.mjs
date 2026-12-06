// Real frontend + real backend only. No fetch interception or provider simulation.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = JSON.parse(await readFile(join(tmpdir(), 'tmdemy-step07-2-local.json'), 'utf8'));
const login = await fetch('http://localhost:3002/api/users/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: fixture.email, password: fixture.password }), signal: AbortSignal.timeout(15000)
});
assert.equal(login.status, 200);
const auth = await login.json();
assert(auth.success && auth.access_token && auth.refresh_token);
const profile = await mkdtemp(join(tmpdir(), 'tmdemy-step072-edge-'));
const browser = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'
], { windowsHide: true, stdio: 'ignore' });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let socket;
let sessionScript;
try {
  let port;
  for (let i = 0; i < 100; i++) {
    try { port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; break; }
    catch { await delay(100); }
  }
  assert(port, 'Edge debugging unavailable');
  const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
  socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let seq = 0;
  const pending = new Map(), responses = [], failures = [];
  socket.addEventListener('message', ({ data }) => {
    const m = JSON.parse(String(data));
    if (m.method === 'Network.responseReceived') {
      const { response, requestId } = m.params;
      if (m.params.type !== 'Preflight' && response.url.startsWith('http://localhost:3002/api/')) responses.push({ path: new URL(response.url).pathname, status: response.status, requestId });
    }
    if (m.method === 'Runtime.exceptionThrown') failures.push(m.params.exceptionDetails.text);
    if (!m.id) return;
    const entry = pending.get(m.id); if (!entry) return;
    pending.delete(m.id); clearTimeout(entry.timer);
    if (m.error) entry.reject(Error(m.error.message)); else entry.resolve(m.result);
  });
  function send(method, params = {}) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout: ${method}`)); }, 15000);
      pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error('Browser evaluation failed');
    return result.result.value;
  }
  async function waitFor(expression) {
    for (let i = 0; i < 180; i++) { if (await evaluate(expression)) return; await delay(150); }
    console.log('Browser timeout diagnostic:', JSON.stringify(await evaluate(`({pathname: location.pathname, links: Array.from(document.querySelectorAll('a')).map(a=>a.getAttribute('href')).filter(h=>h && /checkout|payment|login/.test(h)), alerts: Array.from(document.querySelectorAll('[role="alert"]')).map(a=>a.textContent)})`)));
    console.log('API statuses at timeout:', JSON.stringify(responses.map(({path,status})=>({path,status}))));
    throw Error(`Browser condition timeout: ${expression}`);
  }
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  // Tokens come from actual password authentication; no mocked API responses.
  sessionScript = await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === 'http://localhost:3100') {localStorage.setItem('tmdemy_access_token', ${JSON.stringify(auth.access_token)}); localStorage.setItem('tmdemy_refresh_token', ${JSON.stringify(auth.refresh_token)});}` });
  await send('Page.navigate', { url: `http://localhost:3100/courses/${fixture.slug}` });
  await waitFor(`!!document.querySelector('a[href="/payment/${fixture.orderId}"]')`);
  await evaluate(`document.querySelector('a[href="/payment/${fixture.orderId}"]').click()`);
  await waitFor(`location.pathname === '/payment/${fixture.orderId}'`);
  console.log('Existing pending Order recovery from Course Detail: PASS (real status lookup; no order-list paymentMethod)');
  // The existing checkout entry point can explicitly recover full instructions
  // by safely reusing the same eligible pending Order.
  await send('Page.navigate', { url: `http://localhost:3100/checkout?course=${fixture.slug}` });
  await waitFor(`location.pathname === '/checkout' && Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('VietQR'))`);
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('VietQR')).click()`);
  await waitFor(`location.pathname === '/payment/${fixture.orderId}' && !!document.querySelector('img[alt^="VietQR"]')`);
  const displayedQr = await evaluate(`document.querySelector('img[alt^="VietQR"]').getAttribute('src')`);
  await delay(6000);
  const checkout = responses.find(r => r.path === '/api/payments/checkout');
  assert(checkout); assert.equal(checkout.status, 200);
  const checkoutBody = JSON.parse((await send('Network.getResponseBody', { requestId: checkout.requestId })).body);
  assert.equal(checkoutBody.data.order.id, fixture.orderId); assert.equal(checkoutBody.data.reused, true);
  assert.equal(displayedQr, checkoutBody.data.payment.qrUrl);
  const qrLoaded = await evaluate(`Boolean(document.querySelector('img[alt^="VietQR"]')?.naturalWidth)`);
  assert.equal(await evaluate(`document.body.innerText.includes(${JSON.stringify(checkoutBody.data.payment.paymentCode)})`), true);
  assert.equal(await evaluate(`document.body.innerText.includes('100.000')`), true);
  assert.equal(await evaluate(`!!document.querySelector('a[href^="/learn/"]')`), false);
  assert.equal(await evaluate(`document.body.innerText.includes('29:') || document.body.innerText.includes('28:') || document.body.innerText.includes('27:') || /[0-2][0-9]:[0-5][0-9]/.test(document.body.innerText)`), true);
  const polls = responses.filter(r => r.path === `/api/payments/orders/${fixture.orderId}/status`);
  assert(polls.length >= 2); assert(polls.every(r => r.status === 200));
  const state = JSON.parse((await send('Network.getResponseBody', { requestId: polls.at(-1).requestId })).body);
  assert.equal(state.data.paymentState, 'pending'); assert.equal(state.data.courseAccessGranted, false);
  console.log('FRONTEND-BACKEND VERIFIED (pending flow): real course detail recovery + checkout -> payment page');
  console.log('Real password login HTTP 200; browser /me HTTP:', responses.find(r => r.path === '/api/users/me')?.status);
  console.log('Browser checkout HTTP 200 reused intended Order; exact backend QR URL/code/100000 VND/countdown rendered: PASS');
  console.log('External VietQR image loaded:', qrLoaded);
  console.log(`Actual status polls HTTP 200: ${polls.length}; exact Order ID; pending/no learning link: PASS`);
  await send('Page.reload');
  await waitFor(`!!document.querySelector('img[alt^="VietQR"]')`);
  assert.equal(await evaluate(`document.querySelector('img[alt^="VietQR"]').getAttribute('src')`), checkoutBody.data.payment.qrUrl);
  const reloadInstructions = responses.filter(r => r.path.endsWith('/instructions'));
  assert(reloadInstructions.length >= 2);
  const restored = JSON.parse((await send('Network.getResponseBody', { requestId: reloadInstructions.at(-1).requestId })).body);
  assert.equal(restored.data.order.id, fixture.orderId);
  assert.deepEqual(restored.data.payment, checkoutBody.data.payment);
  assert.equal(responses.filter(r => r.path === '/api/payments/checkout').length, 1);
  console.log('Hard refresh: authenticated GET instructions; exact original recipient/QR/amount/code/deadline restored; no extra checkout POST: PASS');
  console.log('Sanitized real browser API evidence:', JSON.stringify(responses.map(({ path, status }) => ({ path, status }))));
  assert.equal(failures.length, 0, 'Unexpected browser runtime exception');
  console.log('No provider simulation sent. Provider settlement not re-tested by STEP 07.2.');
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: sessionScript.identifier });
  await evaluate(`localStorage.removeItem('tmdemy_access_token'); localStorage.removeItem('tmdemy_refresh_token'); sessionStorage.clear();`);
} finally {
  socket?.close(); browser.kill();
}
