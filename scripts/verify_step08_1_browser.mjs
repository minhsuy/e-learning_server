// Browser-local API fixtures only. Real DB/HTTP assertions live in the isolated commerce suite.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const base = process.env.COMMERCE_TEST_URL || 'http://localhost:3108';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
const profile = await mkdtemp(join(tmpdir(), 'tmdemy-commerce-edge-'));
const browser = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let socket;
try {
  let port;
  for (let i = 0; i < 100; i++) { try { port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; break; } catch { await delay(100); } }
  assert(port, 'Installed Edge debugging unavailable');
  const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
  socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let seq = 0;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => { const m = JSON.parse(String(data)); if (!m.id) return; const entry = pending.get(m.id); if (!entry) return; pending.delete(m.id); clearTimeout(entry.timer); m.error ? entry.reject(Error(m.error.message)) : entry.resolve(m.result); });
  function send(method, params = {}) { const id = ++seq; return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error(`CDP timeout ${method}`)), 15000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); }
  async function evaluate(expression) { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); assert(!r.exceptionDetails, JSON.stringify(r.exceptionDetails)); return r.result.value; }
  async function waitFor(expression) { for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await delay(100); } throw Error(`Timeout: ${expression}; ${await evaluate('document.body.innerText.slice(-1600)')}`); }
  await send('Page.enable'); await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['https://accounts.google.com/*', 'http://localhost:3002/socket.io/*'] });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('tmdemy_access_token', 'browser-fixture-only');
    localStorage.setItem('tmdemy_refresh_token', 'browser-fixture-only');
    window.commerce = { queries: [], writes: [] };
    const role = location.pathname.startsWith('/admin') ? 'admin' : 'teacher';
    const course = { id: '11111111-1111-4111-8111-111111111111', title: 'COMMERCE COURSE', slug: 'commerce-fixture', status: 'approved', price: 100000 };
    const student = { id: 'fixture-user', username: 'COMMERCE STUDENT', email: 'fixture@invalid.example', role, status: 'ACTIVE', isVerified: true };
    const orders = [ ['SEPAY-PENDING','pending','sepay_bank_transfer'], ['MANUAL-PENDING','pending','manual_bank_transfer'], ['COMPLETED-HISTORY','completed',null] ].map(([code,status,paymentMethod], i) => ({ id: '22222222-2222-4222-8222-22222222222'+i, _id: '22222222-2222-4222-8222-22222222222'+i, code,status,paymentMethod, amount:100000,discount:0,total:100000, courseId:course.id, course, user:student, createdAt:new Date().toISOString(), paymentCode:paymentMethod==='sepay_bank_transfer'?'DH12345678':null,paidAt:null,expiresAt:null }));
    const original = window.fetch.bind(window);
    window.fetch = async (input, options = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
      if (!url.pathname.startsWith('/api/')) return original(input,options);
      let data;
      if (url.pathname === '/api/users/me') data=student;
      else if (/\\/api\\/orders\\/?$/.test(url.pathname)) {
        if (options.method && options.method !== 'GET') { window.commerce.writes.push(url.pathname); return Response.json({success:false,message:'Fixture writes disabled'},{status:409}); }
        window.commerce.queries.push(Object.fromEntries(url.searchParams));
        data={orders, pagination:{page:Number(url.searchParams.get('page')||1),limit:10,total:101,totalPages:11}};
      } else if (url.pathname.includes('/courses')) data={courses:[course],pagination:{page:1,limit:100,total:1,totalPages:1}};
      else if (url.pathname.includes('notification')) data={notifications:[],unreadCount:0,pagination:{total:0,totalPages:1}};
      else if (url.pathname.includes('statistic') || url.pathname.includes('statistics')) data={totalOrders:101,completedOrders:1,pendingOrders:2,totalRevenue:100000};
      else data=[];
      return Response.json({success:true,data});
    };
  ` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  for (const role of ['teacher', 'admin']) {
    await send('Page.navigate', { url: `${base}/${role}/orders` });
    await waitFor(`document.body?.innerText.includes('SEPAY-PENDING')`);
    if (role === 'admin') {
      assert.equal(await evaluate(`(() => { const rows=[...document.querySelectorAll('tr')]; const sepay=rows.find(r=>r.textContent.includes('SEPAY-PENDING')); const manual=rows.find(r=>r.textContent.includes('MANUAL-PENDING')); return sepay && manual && sepay.querySelectorAll('button').length < manual.querySelectorAll('button').length && sepay.textContent.includes('SePay'); })()`), true);
    } else {
      await evaluate(`document.querySelector('button[title="Trang sau"]').click()`);
      await waitFor(`window.commerce.queries.some(q=>q.page==='2'&&q.limit==='10')`);
      await evaluate(`{ const row=[...document.querySelectorAll('tr')].find(r=>r.textContent.includes('SEPAY-PENDING')); [...row.querySelectorAll('button')].at(-1).click(); }`);
      await waitFor(`document.body.innerText.includes('SePay / VietQR')`);
      assert.equal(await evaluate(`window.commerce.writes.length`), 0);
    }
    console.log(`PASS ${role} existing Order UI: fixture rendering, safe actions${role==='teacher'?', server page 2, SePay detail':''}`);
  }
  console.log('PASS browser compatibility; synthetic browser-local responses, no provider or financial writes');
} finally { socket?.close(); browser.kill(); }
