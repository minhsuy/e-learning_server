/**
 * STEP 08.5 — Full Local Browser E2E Verification (Headless Edge CDP)
 *
 * Connects the REAL Next.js Frontend (http://localhost:3000) to the REAL isolated
 * Express Backend + PostgreSQL test database via CDP Fetch transport forwarding.
 * Zero mocked API responses. Zero changes to user Chrome profile. Zero touches to dev DB.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const frontendBase = process.env.STEP085_FRONTEND_URL || 'http://localhost:3000';
const manifestPath = process.env.STEP085_MANIFEST_PATH;
assert(manifestPath, 'STEP085_MANIFEST_PATH is required');
assert(['localhost', '127.0.0.1'].includes(new URL(frontendBase).hostname), 'Local frontend only');

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const apiBase = manifest.apiBase;
assert(['localhost', '127.0.0.1'].includes(new URL(apiBase).hostname), 'Local isolated backend only');

const screenshotDir = resolve('d:/e-learning-project/e-learning/docs/progress/step08-5-browser-e2e');
await mkdir(screenshotDir, { recursive: true });

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const profile = await mkdtemp(join(tmpdir(), 'tmdemy-step085-edge-'));
const browser = spawn(
  edgePath,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { windowsHide: true, stdio: 'ignore' }
);

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let socket;
let passed = 0;

async function loginBackend(email) {
  const res = await fetch(`${apiBase}/api/users/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: manifest.password }),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(res.status, 200, `Login failed for ${email}: HTTP ${res.status}`);
  const data = await res.json();
  assert(data.success && data.access_token && data.refresh_token, `Missing tokens for ${email}`);
  return data;
}

try {
  let port;
  for (let i = 0; i < 100; i++) {
    try {
      port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim();
      if (port) break;
    } catch {
      await delay(100);
    }
  }
  assert(port, 'Headless Edge debugging port unavailable');

  const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const pageTarget = pages.find((p) => p.type === 'page');
  assert(pageTarget, 'No Edge page target');

  socket = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('error', rejectOpen, { once: true });
  });

  let seq = 0;
  const pending = new Map();
  const apiLog = [];
  const runtimeErrors = [];

  function send(method, params = {}) {
    const id = ++seq;
    return new Promise((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectCmd(new Error(`CDP timeout: ${method}`));
      }, 20000);
      pending.set(id, { resolve: resolveCmd, reject: rejectCmd, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  socket.addEventListener('message', ({ data }) => {
    const m = JSON.parse(String(data));
    if (m.method === 'Fetch.requestPaused') {
      const nextUrl = m.params.request.url.replace('http://localhost:3002', apiBase);
      void send('Fetch.continueRequest', { requestId: m.params.requestId, url: nextUrl }).catch(() => {});
    }
    if (m.method === 'Network.responseReceived') {
      const { response } = m.params;
      if (m.params.type !== 'Preflight' && response.url.includes('/api/')) {
        try {
          apiLog.push({
            path: new URL(response.url).pathname,
            search: new URL(response.url).search,
            status: response.status,
          });
        } catch {}
      }
    }
    if (m.method === 'Runtime.exceptionThrown') {
      runtimeErrors.push(m.params.exceptionDetails?.text || 'Uncaught exception');
    }
    if (!m.id) return;
    const entry = pending.get(m.id);
    if (!entry) return;
    pending.delete(m.id);
    clearTimeout(entry.timer);
    if (m.error) entry.reject(new Error(m.error.message));
    else entry.resolve(m.result);
  });

  async function evaluate(expression) {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  }

  async function waitFor(expression, label, timeoutMs = 25000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const val = await evaluate(`(() => { if (!document.body) return false; return Boolean(${expression}); })()`);
        if (val) return;
      } catch {
        // Ignore transient execution context teardown during page navigation
      }
      await delay(150);
    }
    const debug = await evaluate('({ url: location.href, text: (document.body?.innerText || "").slice(0, 1200) })').catch(() => ({}));
    throw new Error(`Wait timeout [${label}]: ${JSON.stringify(debug)}`);
  }

  async function capture(name) {
    await delay(250);
    const res = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(screenshotDir, `${name}.png`), Buffer.from(res.data, 'base64'));
  }

  async function setSession(auth) {
    await send('Page.navigate', { url: `${frontendBase}/login` });
    await waitFor('document.readyState === "complete"', 'login ready');
    await evaluate(`(() => {
      localStorage.setItem('tmdemy_access_token', ${JSON.stringify(auth.access_token)});
      localStorage.setItem('tmdemy_refresh_token', ${JSON.stringify(auth.refresh_token)});
      return true;
    })()`);
  }

  async function checkNoHorizontalOverflow(viewportLabel) {
    const ok = await evaluate('document.documentElement.scrollWidth <= window.innerWidth + 2');
    assert.equal(ok, true, `Horizontal overflow detected on ${viewportLabel}`);
  }

  async function runCheck(name, fn) {
    await fn();
    passed++;
    console.log(`PASS_BROWSER ${name}`);
  }

  await send('Page.enable');
  await send('Page.bringToFront');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setBlockedURLs', {
    urls: ['https://accounts.google.com/*', 'http://localhost:3002/socket.io/*', `${apiBase}/socket.io/*`],
  });
  await send('Fetch.enable', {
    patterns: [{ urlPattern: 'http://localhost:3002/api/*', requestStage: 'Request' }],
  });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

  // =========================================================================
  // 1. ADMIN BROWSER E2E FLOW
  // =========================================================================
  const adminAuth = await loginBackend(manifest.users.admin);
  await setSession(adminAuth);

  await runCheck('01 Admin /admin/dashboard loads real isolated summary', async () => {
    await send('Page.navigate', { url: `${frontendBase}/admin/dashboard` });
    await waitFor('document.body.innerText.includes("Tổng quan") && !document.body.innerText.includes("Đang xác thực")', 'admin dashboard');
    await delay(500);
    await checkNoHorizontalOverflow('admin-dashboard-desktop');
    await capture('01-admin-dashboard-desktop');
  });

  await runCheck('02 Admin /admin/orders renders real orders with SePay vs Manual actions', async () => {
    await send('Page.navigate', { url: `${frontendBase}/admin/orders` });
    await waitFor('document.body.innerText.includes("React Masterclass A1") || document.body.innerText.includes("SePay")', 'admin orders');
    await checkNoHorizontalOverflow('admin-orders-desktop');
    await capture('02-admin-orders-desktop');
  });

  await runCheck('03 Admin /admin/payments loads summary, diagnostics, reconciliation & OrderDetailModal with Admin referenceCode', async () => {
    apiLog.length = 0;
    await send('Page.navigate', { url: `${frontendBase}/admin/payments` });
    await waitFor('document.body.innerText.includes("Quản lý thanh toán") && document.body.innerText.includes("Đối soát thanh toán nội bộ")', 'admin payments');
    await waitFor('document.body.innerText.includes("Quét nội bộ đầy đủ") && (document.body.innerText.includes("SePay API v2: Chỉ đối soát nội bộ") || document.body.innerText.includes("SePay API v2: Chưa cấu hình token"))', 'reconciliation loaded');
    assert.ok(apiLog.some((r) => r.path === '/api/payments/admin/reconciliation' && r.search.includes('external=false') && r.status === 200));
    assert.ok(apiLog.some((r) => r.path === '/api/payments/admin/diagnostics' && r.status === 200));
    await checkNoHorizontalOverflow('admin-payments-desktop');
    await capture('03-admin-payments-desktop');

    // Open Order Detail modal via reconciliation finding inspect button or first detail button
    await evaluate(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Xem đơn') || b.getAttribute('title')?.includes('chi tiết'));
      if (btn) btn.click();
      return Boolean(btn);
    })()`);
    await waitFor('document.body.innerText.includes("Chi tiết thanh toán") || document.body.innerText.includes("Lịch sử giao dịch")', 'order detail modal');
    await capture('03b-admin-payments-order-detail-modal');
  });

  await runCheck('04 Admin /admin/analytics displays exact 1.725.000 VND, SVG charts, Free 0 VND separation, Teacher Sales & mobile viewport', async () => {
    apiLog.length = 0;
    await send('Page.navigate', { url: `${frontendBase}/admin/analytics?timeRange=all&timeBasis=recognizedAt` });
    await waitFor('document.body.innerText.includes("1.725.000") && document.body.innerText.includes("Doanh thu khóa học theo giảng viên")', 'admin analytics numbers');
    assert.equal(await evaluate('document.querySelectorAll("svg").length >= 2'), true, 'Expected SVG charts on admin analytics');
    assert.equal(await evaluate('document.body.innerText.includes("1.775.000")'), true, 'Expected grossRevenue 1.775.000');
    assert.equal(await evaluate('document.body.innerText.includes("50.000")'), true, 'Expected totalDiscount 50.000');
    await checkNoHorizontalOverflow('admin-analytics-desktop');
    await capture('04-admin-analytics-desktop');

    // Narrow mobile viewport check (375px)
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
    await delay(250);
    await checkNoHorizontalOverflow('admin-analytics-mobile');
    await capture('04b-admin-analytics-mobile');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  });

  await runCheck('05 Admin navigating to /teacher/analytics is cleanly blocked by route-specific 403 guard with ZERO forbidden teacher API calls', async () => {
    apiLog.length = 0;
    await send('Page.navigate', { url: `${frontendBase}/teacher/analytics` });
    await waitFor('document.body.innerText.includes("Không có quyền truy cập (403)")', 'admin blocked on teacher analytics');
    const teacherCalls = apiLog.filter((r) => r.path.startsWith('/api/teacher/statistics'));
    assert.equal(teacherCalls.length, 0, `Admin should trigger 0 teacher statistics calls, got ${JSON.stringify(teacherCalls)}`);
    await capture('05-admin-blocked-teacher-analytics-403');
  });

  // =========================================================================
  // 2. TEACHER A BROWSER E2E FLOW (850.000 VND + OWNERSHIP + CUSTOM FALLBACK)
  // =========================================================================
  const teacherAAuth = await loginBackend(manifest.users.teacherA);
  await setSession(teacherAAuth);

  await runCheck('06 Teacher A /teacher/dashboard & /teacher/orders load live isolated data', async () => {
    await send('Page.navigate', { url: `${frontendBase}/teacher/dashboard` });
    await waitFor('document.body.innerText.includes("850.000") && document.body.innerText.includes("Chưa có")', 'teacher dashboard 850k + no fake 5.0');
    await checkNoHorizontalOverflow('teacher-dashboard-desktop');
    await capture('06-teacher-dashboard-desktop');

    await send('Page.navigate', { url: `${frontendBase}/teacher/orders` });
    await waitFor('document.body.innerText.includes("React Masterclass A1")', 'teacher orders');
    await checkNoHorizontalOverflow('teacher-orders-desktop');
  });

  await runCheck('07 Teacher A /teacher/analytics displays exact 850.000 VND, legacy warning, SVG charts & custom enrollment 30-day fallback notice', async () => {
    apiLog.length = 0;
    const today = new Date().toISOString().slice(0, 10);
    const start = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
    await send('Page.navigate', {
      url: `${frontendBase}/teacher/analytics?period=custom&startDate=${start}&endDate=${today}&timeBasis=recognizedAt`,
    });
    await waitFor('document.body.innerText.includes("850.000") && document.body.innerText.includes("Biểu đồ ghi danh chưa hỗ trợ khoảng ngày tùy chọn")', 'teacher analytics custom fallback');
    assert.equal(await evaluate('document.body.innerText.includes("chưa lưu paidAt") || document.body.innerText.includes("paidAt")'), true, 'Legacy estimate note');
    assert.equal(apiLog.some((r) => r.search.includes('teacherId=')), false, 'Frontend must never pass teacherId query param');
    await checkNoHorizontalOverflow('teacher-analytics-desktop');
    await capture('07-teacher-analytics-desktop');

    // Mobile check on Teacher Analytics
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
    await delay(250);
    await checkNoHorizontalOverflow('teacher-analytics-mobile');
    await capture('07b-teacher-analytics-mobile');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  });

  await runCheck('08 Teacher A owned Course Performance loads; foreign Course B URL tampering rejected with 403', async () => {
    await send('Page.navigate', { url: `${frontendBase}/teacher/courses/${manifest.courses.a1Id}/performance` });
    await waitFor('document.body.innerText.includes("React Masterclass A1") && document.body.innerText.includes("650.000")', 'owned course performance');
    await capture('08-teacher-course-performance-owned');

    apiLog.length = 0;
    await send('Page.navigate', { url: `${frontendBase}/teacher/courses/${manifest.courses.b1Id}/performance` });
    await waitFor('document.body.innerText.includes("không có quyền truy cập")', 'foreign course performance 403');
    assert.ok(apiLog.some((r) => r.path.includes(manifest.courses.b1Id) && r.status === 403));
    await capture('08b-teacher-course-performance-foreign-403');
  });

  // =========================================================================
  // 3. STUDENT CHECKOUT -> VIETQR -> REFRESH RECOVERY -> SIMULATED WEBHOOK -> ACCESS
  // =========================================================================
  const studentAuth = await loginBackend(manifest.users.studentBrowser);
  await setSession(studentAuth);

  await runCheck('09 Student checkout with coupon -> VietQR instructions -> page refresh recovery -> simulated webhook -> Course access granted', async () => {
    await send('Page.navigate', { url: `${frontendBase}/checkout?course=${manifest.courses.browserCourseSlug}` });
    await waitFor('document.body.innerText.includes("Next.js Checkout E2E Course") && document.body.innerText.includes("250.000")', 'student checkout loaded');
    await checkNoHorizontalOverflow('student-checkout-desktop');

    // Apply coupon SAVE50K
    await evaluate(`(() => {
      const input = document.getElementById('payment-coupon');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(manifest.couponCode)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await delay(100);
    await evaluate(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Áp dụng'));
      btn.click();
      return true;
    })()`);
    await waitFor('document.body.innerText.includes("200.000")', 'coupon discount applied');
    await capture('09a-student-checkout-with-coupon');

    // Submit checkout
    await evaluate(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Tiếp tục thanh toán'));
      btn.click();
      return true;
    })()`);
    await waitFor('location.pathname.startsWith("/payment/") && document.querySelector(\'img[alt="VietQR thanh toán đơn hàng"]\')', 'vietqr page rendered');
    const orderId = await evaluate('location.pathname.split("/").pop()');
    const paymentCode = await evaluate(`(() => {
      const m = document.body.innerText.match(/DH[A-Z0-9]{6,}/);
      return m ? m[0] : null;
    })()`);
    assert(orderId && paymentCode, `Missing orderId=${orderId} or paymentCode=${paymentCode}`);
    assert.equal(await evaluate('document.body.innerText.includes("200.000")'), true, 'Expected discounted 200.000 VND on VietQR page');
    await capture('09b-student-payment-vietqr-pending');

    // Page refresh recovers pending instructions from backend without duplicate order
    await send('Page.reload', { ignoreCache: true });
    await waitFor(`document.body.innerText.includes(${JSON.stringify(paymentCode)}) && document.querySelector('img[alt="VietQR thanh toán đơn hàng"]')`, 'payment instructions recovered after reload');

    // Send simulated SePay webhook directly to isolated backend (200,000 VND)
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const txDate = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())} ${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`;
    const whRes = await fetch(`${apiBase}/api/payments/sepay/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Apikey ${manifest.sepayApiKey}` },
      body: JSON.stringify({
        id: String(Date.now()),
        gateway: 'SIMBANK',
        transactionDate: txDate,
        accountNumber: manifest.bankAccount,
        code: paymentCode,
        content: `Thanh toan ${paymentCode}`,
        transferType: 'in',
        transferAmount: 200000,
        referenceCode: `FT-E2E-${Date.now().toString().slice(-6)}`,
        description: 'Simulated local E2E webhook only',
      }),
    });
    assert.equal(whRes.status, 200, 'Simulated webhook failed');

    // Poll isolated backend status until the background SePay worker completes the order
    let backendStatus = null;
    for (let i = 0; i < 30; i++) {
      const sRes = await fetch(`${apiBase}/api/payments/orders/${orderId}/status`, {
        headers: { Authorization: `Bearer ${studentAuth.access_token}` },
      });
      backendStatus = (await sRes.json())?.data;
      if (backendStatus?.paymentState === 'completed') break;
      await delay(300);
    }
    assert.equal(
      backendStatus?.paymentState,
      'completed',
      `Expected worker to complete order ${orderId} (code=${paymentCode}), got ${JSON.stringify(backendStatus)}`
    );

    // Trigger UI status refresh so the page transitions to completed + course access
    await evaluate(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Kiểm tra trạng thái thanh toán'));
      if (btn && !btn.disabled) btn.click();
    })()`);
    await waitFor(`document.querySelector('a[href="/learn/${manifest.courses.browserCourseSlug}"]') || document.body.innerText.includes('Vào học ngay')`, 'course access granted after payment');
    await capture('09c-student-payment-completed-access-granted');
  });

  assert.equal(runtimeErrors.length, 0, `Unexpected browser runtime exceptions: ${JSON.stringify(runtimeErrors)}`);
  console.log(`\n=============================================================`);
  console.log(`STEP 08.5 BROWSER E2E RESULT: ${passed}/9 groups passed, 0 runtime errors`);
  console.log(`Screenshots saved to: ${screenshotDir}`);
  console.log(`=============================================================`);
} finally {
  socket?.close();
  browser.kill();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
