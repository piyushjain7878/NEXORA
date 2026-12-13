// Browser verification: drives the real web client in headless Google Chrome over the DevTools
// protocol (no extra dependencies: Node 22's built-in WebSocket). It renders the actual React
// app, clicks and types like a user, records console errors and API statuses, and saves
// screenshots to docs/screenshots/.
//
//   1. npm run demo                 (set DEMO_ADMIN_EMAIL / DEMO_ADMIN_PASSWORD)
//   2. npm run dev:client           (Vite on http://localhost:5173)
//   3. DEMO_ADMIN_EMAIL=... DEMO_ADMIN_PASSWORD=... npm run verify:browser
//
// Chrome runs with a throwaway profile in the OS temp directory, never the user's own profile.
// TEST-ONLY CLOCK: to check the 15-minute inactivity lock without waiting, an init script lets
// the harness move the page's Date.now() forward. It is injected by this script only; nothing in
// the application ships it.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.NEXORA_WEB_ORIGIN ?? 'http://localhost:5173';
const CHROME =
  process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ADMIN_EMAIL = process.env.DEMO_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.DEMO_ADMIN_PASSWORD;
const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs/screenshots');
const PASSWORD = 'Velvet harbour lantern 2731';
const run = Date.now().toString(36);
const DESKTOP = { width: 1366, height: 900, mobile: false };
const MOBILE = { width: 390, height: 844, mobile: true };
const MINUTE = 60_000;

const results = [];
const consoleProblems = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}\n`);
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- DevTools protocol plumbing
class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    this.ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: ok, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} ${msg.error.data ?? ''}`));
        else ok(msg.result);
      } else if (msg.method) {
        for (const listener of this.listeners) listener(msg);
      }
    };
  }
  open() {
    return new Promise((ok, fail) => {
      this.ws.onopen = ok;
      this.ws.onerror = fail;
    });
  }
  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((ok, reject) => this.pending.set(id, { resolve: ok, reject }));
  }
}

const CLOCK_SCRIPT = `(() => {
  const real = Date.now.bind(Date);
  let offset = 0;
  Date.now = () => real() + offset;
  Object.defineProperty(window, '__testAdvanceClock', { value: (ms) => { offset += ms; } });
})();`;

class Page {
  constructor(cdp, sessionId, label) {
    Object.assign(this, { cdp, sessionId, label, api: [], scripts: [] });
    cdp.listeners.add((msg) => {
      if (msg.sessionId !== sessionId) return;
      const p = msg.params;
      if (msg.method === 'Runtime.exceptionThrown') {
        consoleProblems.push({
          tab: label,
          kind: 'exception',
          text: p.exceptionDetails.exception?.description ?? p.exceptionDetails.text,
        });
      } else if (
        msg.method === 'Runtime.consoleAPICalled' &&
        (p.type === 'error' || p.type === 'warning')
      ) {
        consoleProblems.push({
          tab: label,
          kind: `console.${p.type}`,
          text: p.args.map((a) => a.value ?? a.description).join(' '),
        });
      } else if (msg.method === 'Log.entryAdded' && p.entry.level === 'error') {
        consoleProblems.push({
          tab: label,
          kind: `log.${p.entry.source}`,
          text: `${p.entry.text} ${p.entry.url ?? ''}`.trim(),
        });
      } else if (msg.method === 'Network.responseReceived') {
        const url = new URL(p.response.url);
        if (url.pathname.startsWith('/api/')) this.api.push(`${url.pathname} ${p.response.status}`);
        if (p.type === 'Script') this.scripts.push(url.pathname);
      } else if (msg.method === 'Network.requestWillBeSent') {
        const url = new URL(p.request.url);
        if (url.pathname.startsWith('/api/'))
          this.api.push(`${p.request.method} ${url.pathname} →`);
      }
    });
  }
  send(method, params) {
    return this.cdp.send(method, params, this.sessionId);
  }
  async setViewport({ width, height, mobile }) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  }
  async eval(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails)
      throw new Error(
        `${this.label}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`,
      );
    return result.value;
  }
  async waitFor(expression, { timeout = 10_000, what = expression } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      const value = await this.eval(expression).catch(() => undefined);
      if (value) return value;
      if (Date.now() > end) throw new Error(`${this.label}: timed out waiting for ${what}`);
      await delay(100);
    }
  }
  waitText(text, opts) {
    return this.waitFor(
      `document.body && document.body.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`,
      { what: `text "${text}"`, ...opts },
    );
  }
  hasText(text) {
    // Case-insensitive: innerText reflects CSS text-transform (e.g. uppercase labels).
    return this.eval(
      `document.body.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`,
    );
  }
  path() {
    return this.eval('location.pathname + location.search');
  }
  async goto(path) {
    await this.send('Page.navigate', { url: new URL(path, BASE).href });
    await this.waitFor(
      `document.readyState === 'complete' && !!document.querySelector('#root > *')`,
      { what: `load ${path}` },
    );
  }
  /** Click the visible button/link whose text matches (exactly, else starts with). */
  async click(text, { within = 'document', nth = 0, timeout = 8000 } = {}) {
    const end = Date.now() + timeout;
    let rect;
    while (!(rect = await this.findClickable(text, within, nth)) && Date.now() < end)
      await delay(100);
    if (!rect) throw new Error(`${this.label}: no clickable "${text}"`);
    if (rect.disabled) throw new Error(`${this.label}: "${text}" is disabled`);
    await this.mouse(rect.x, rect.y);
  }
  findClickable(text, within, nth) {
    return this.eval(`(() => {
      const root = ${within === 'document' ? 'document' : `document.querySelector(${JSON.stringify(within)})`};
      if (!root) return null;
      const items = [...root.querySelectorAll('button, a, [role=button], summary')]
        .filter((el) => el.offsetParent !== null || el.getClientRects().length);
      const norm = (el) => el.innerText.replace(/\\s+/g, ' ').trim();
      const exact = items.filter((el) => norm(el) === ${JSON.stringify(text)});
      const starts = items.filter((el) => norm(el).startsWith(${JSON.stringify(text)}));
      const ends = items.filter((el) => norm(el).endsWith(${JSON.stringify(text)}));
      const list = [exact, starts, ends, items.filter((el) => norm(el).includes(${JSON.stringify(text)}))].find((l) => l.length) ?? [];
      const el = list[${nth}];
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, disabled: el.disabled === true };
    })()`);
  }
  async mouse(x, y) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
  }
  async isDisabled(text) {
    return this.eval(
      `[...document.querySelectorAll('button')].find((b) => b.innerText.trim().startsWith(${JSON.stringify(text)}))?.disabled ?? null`,
    );
  }
  /** Type into the control labelled `label` (replacing its value), as a user would. */
  async fill(label, value, { within = 'document' } = {}) {
    const kind = await this.eval(`(() => {
      const root = ${within === 'document' ? 'document' : `document.querySelector(${JSON.stringify(within)})`};
      const lab = [...root.querySelectorAll('label')].find((l) => l.innerText.split('\\n')[0].trim() === ${JSON.stringify(label)});
      const el = lab && (lab.htmlFor ? document.getElementById(lab.htmlFor) : lab.querySelector('input, select, textarea'));
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      el.focus();
      if (el.tagName === 'SELECT') {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return 'select';
      }
      el.select();
      return 'input';
    })()`);
    if (!kind) throw new Error(`${this.label}: no field "${label}"`);
    if (kind === 'input') {
      await this.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Backspace',
        code: 'Backspace',
        windowsVirtualKeyCode: 8,
      });
      await this.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Backspace',
        code: 'Backspace',
        windowsVirtualKeyCode: 8,
      });
      if (value) await this.send('Input.insertText', { text: value });
    }
  }
  async press(key) {
    const codes = { Enter: 13, Escape: 27 };
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', {
        type,
        key,
        code: key,
        windowsVirtualKeyCode: codes[key],
        ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}),
      });
    }
  }
  async screenshot(name, { full = false } = {}) {
    await delay(250); // let transitions settle
    let clip;
    if (full) {
      const { cssContentSize } = await this.send('Page.getLayoutMetrics');
      clip = {
        x: 0,
        y: 0,
        width: Math.ceil(cssContentSize.width),
        height: Math.min(Math.ceil(cssContentSize.height), 3000),
        scale: 1,
      };
    }
    const { data } = await this.send('Page.captureScreenshot', {
      format: 'png',
      ...(clip ? { clip, captureBeyondViewport: true } : {}),
    });
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
  }
  async noHorizontalOverflow() {
    return this.eval('document.documentElement.scrollWidth <= window.innerWidth + 1');
  }
  advanceClock(ms) {
    return this.eval(`window.__testAdvanceClock(${ms})`);
  }
  /** Fire the app's inactivity check now (it also runs every 15 s and on visibility change). */
  triggerIdleCheck() {
    return this.eval(`document.dispatchEvent(new Event('visibilitychange'))`);
  }
  async close() {
    await this.cdp.send('Target.closeTarget', { targetId: this.targetId });
  }
}

class Browser {
  static async launch() {
    const profile = mkdtempSync(join(tmpdir(), 'nexora-browser-check-'));
    const proc = spawn(
      CHROME,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-sync',
        '--password-store=basic',
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
    let port;
    for (let i = 0; i < 100 && !port; i++) {
      await delay(100);
      try {
        port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
      } catch {
        // not written yet
      }
    }
    if (!port) throw new Error(`Chrome did not start (${CHROME}). Set CHROME_PATH.`);
    const { webSocketDebuggerUrl } = await (
      await fetch(`http://127.0.0.1:${port}/json/version`)
    ).json();
    const cdp = new Cdp(webSocketDebuggerUrl);
    await cdp.open();
    return Object.assign(new Browser(), { cdp, proc, profile });
  }
  /** A separate cookie jar and storage, like a different browser or device. */
  async context() {
    const { browserContextId } = await this.cdp.send('Target.createBrowserContext', {
      disposeOnDetach: true,
    });
    return {
      newPage: async (label, viewport = DESKTOP) => {
        const { targetId } = await this.cdp.send('Target.createTarget', {
          url: 'about:blank',
          browserContextId,
        });
        const { sessionId } = await this.cdp.send('Target.attachToTarget', {
          targetId,
          flatten: true,
        });
        const page = new Page(this.cdp, sessionId, label);
        page.targetId = targetId;
        await Promise.all(
          ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable'].map((m) =>
            page.send(m),
          ),
        );
        await page.send('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK_SCRIPT });
        await page.setViewport(viewport);
        return page;
      },
    };
  }
  async close() {
    const exited = new Promise((resolve) => {
      if (this.proc.exitCode !== null) resolve();
      else this.proc.once('exit', resolve);
    });
    try {
      await this.cdp.send('Browser.close');
    } catch {
      this.proc.kill();
    }
    await Promise.race([exited, delay(5000)]);
    try {
      rmSync(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      process.stdout.write(
        `(could not remove the temporary Chrome profile ${this.profile}: ${err.code})\n`,
      );
    }
  }
}

// ---------------------------------------------------------------- user-level steps
let throttleNoticeSeen = null;

/**
 * Sign in like a user. If the server's brute-force protection asks this IP to wait (429 with
 * Retry-After, e.g. after the run's deliberate wrong passwords), read the message, wait and retry.
 */
async function submitSignIn(page, email, password, { goto = true } = {}) {
  if (goto) await page.goto('/login');
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.fill('Email', email);
    await page.fill('Password', password);
    await page.click('Sign in');
    const outcome = await page.waitFor(
      `location.pathname !== '/login' ? 'left' : (document.querySelector('[role=alert]')?.innerText ?? '')`,
      { what: 'sign-in outcome' },
    );
    const wait = /Try again in (\d+) s\b/.exec(outcome); // minutes-long waits are not retried
    if (!wait) return outcome;
    throttleNoticeSeen = outcome.replace(/\s+/g, ' ');
    await delay(Number(wait[1]) * 1000 + 300);
  }
  throw new Error(`${page.label}: still throttled after retries`);
}

async function registerAndSignIn(page, { fullName, email }) {
  await page.goto('/register');
  await page.fill('Full name', fullName);
  await page.fill('Email', email);
  await page.fill('Password', PASSWORD);
  await page.fill('Confirm password', PASSWORD);
  await page.click('Create account');
  await page.waitFor(`location.pathname === '/login'`, { what: 'redirect to sign-in' });
  await page.waitText('your account is ready');
  await submitSignIn(page, email, PASSWORD, { goto: false });
  await page.waitFor(`location.pathname === '/app'`, { what: 'customer dashboard' });
  await page.waitText('You have no accounts yet');
}

function signIn(page, email, password) {
  return submitSignIn(page, email, password);
}

const ACCOUNT_NUMBER = /\b\d{4} \d{4} \d{4}\b/;

// ---------------------------------------------------------------- scenarios
async function main() {
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD)
    throw new Error('Set DEMO_ADMIN_EMAIL and DEMO_ADMIN_PASSWORD');
  mkdirSync(SHOTS, { recursive: true });
  const browser = await Browser.launch();
  try {
    // ---------- public pages and guards
    process.stdout.write('\nPublic pages and guards\n');
    const anon = await (await browser.context()).newPage('anonymous');
    await anon.goto('/');
    check('Landing page renders', await anon.hasText('Open a customer profile'));
    await anon.screenshot('01-landing');
    await anon.goto('/app/transfer');
    await anon.waitFor(`location.pathname === '/login'`);
    check(
      'Signed-out visit to /app/transfer redirects to sign-in with next=',
      (await anon.path()).includes('next=%2Fapp%2Ftransfer'),
    );
    await anon.screenshot('02-sign-in');
    await anon.goto('/admin');
    await anon.waitFor(`location.pathname === '/login'`);
    check('Signed-out visit to /admin redirects to sign-in', true);
    const wrong = await signIn(anon, `nobody.${run}@example.com`, 'wrong password for test');
    check(
      'Wrong credentials show an error and stay on sign-in',
      (await anon.path()).startsWith('/login') && /incorrect/.test(wrong),
      wrong.replace(/\s+/g, ' '),
    );

    // ---------- customer journey (Asha), payee (Ravi) in another browser profile
    process.stdout.write('\nCustomer journey\n');
    const ashaCtx = await browser.context();
    const asha = await ashaCtx.newPage('asha-1');
    const ashaEmail = `asha.${run}@example.com`;
    await asha.goto('/register');
    await asha.fill('Full name', 'Asha Verma');
    await asha.fill('Email', ashaEmail);
    await asha.fill('Password', PASSWORD);
    await asha.fill('Confirm password', `${PASSWORD}x`);
    check(
      'Register: mismatched confirmation is flagged before sending',
      await asha.hasText('Passwords do not match'),
    );
    await asha.screenshot('03-register');
    await registerAndSignIn(asha, { fullName: 'Asha Verma', email: ashaEmail });
    check('Register → sign in → dashboard empty state', true);
    await asha.click('Open your first account');
    await asha.waitText('₹10,000.00');
    check('Open account from the dashboard → ₹10,000.00 shown', true);
    await asha.screenshot('04-customer-dashboard');

    const raviCtx = await browser.context();
    const ravi = await raviCtx.newPage('ravi');
    await registerAndSignIn(ravi, { fullName: 'Ravi Iyer', email: `ravi.${run}@example.com` });
    await ravi.click('Open your first account');
    await ravi.waitText('₹10,000.00');
    const raviAccount = (await ravi.eval('document.body.innerText')).match(ACCOUNT_NUMBER)?.[0];
    check(
      'Second customer (separate browser profile) opens an account',
      Boolean(raviAccount),
      raviAccount,
    );

    // Account detail and statement
    await asha.click('Accounts');
    await asha.waitFor(`location.pathname === '/app/accounts'`);
    await asha.waitFor(`!!document.querySelector('main a[href^="/app/accounts/"]')`, {
      what: 'account card',
    });
    await delay(300); // let the page settle before clicking (no layout shift under the pointer)
    await asha.click('View statement →');
    await asha.waitFor(`location.pathname.startsWith('/app/accounts/')`);
    await asha.waitText('Opening credit');
    check(
      'Account detail shows ledger/available balance and the opening credit',
      (await asha.hasText('Available')) && (await asha.hasText('Opening credit')),
    );
    await asha.screenshot('05-account-detail');

    // Payees: validation, add, rename
    await asha.click('Payees');
    await asha.waitText('No payees yet');
    await asha.fill('Account number', '1234');
    await asha.fill('Nickname', 'Ravi');
    check(
      'Payee: short account number is flagged',
      (await asha.isDisabled('Add payee')) || (await asha.hasText('12 digits')),
    );
    await asha.fill('Account number', raviAccount.replaceAll(' ', ''));
    await asha.click('Add payee');
    await asha.waitText('Ravi I.');
    check(
      'Add payee → listed with the masked number and payee name',
      await asha.hasText(`••••${raviAccount.slice(-4)}`),
    );
    await asha.click('Rename');
    await asha.waitFor(`!!document.querySelector('[role=dialog]')`);
    await asha.fill('Nickname', 'Ravi (flatmate)', { within: '[role=dialog]' });
    await asha.click('Save', { within: '[role=dialog]' });
    await asha.waitText('Ravi (flatmate)');
    check('Rename payee', true);
    await asha.screenshot('06-payees');

    // Transfer: invalid amounts, review, double submit, receipt
    await asha.click('Pay');
    await asha.waitFor(`location.pathname === '/app/transfer'`);
    await asha.waitText('Transfer details');
    const transferPostsBefore = asha.api.filter((s) => s === 'POST /api/v1/transfers →').length;
    await asha.fill('Amount (₹)', '1.234');
    await asha.click('Review transfer');
    check(
      'Amount with 3 decimals is refused in the form',
      await asha.hasText('two decimal places'),
    );
    await asha.fill('Amount (₹)', '50000');
    await asha.click('Review transfer');
    await delay(200);
    const insufficientShown = await asha.eval(
      `/available|insufficient|more than/i.test(document.querySelector('form')?.innerText ?? '')`,
    );
    check(
      'Amount above the available balance is refused in the form',
      insufficientShown && !(await asha.eval(`!!document.querySelector('[role=dialog]')`)),
    );
    check(
      'No transfer request was sent for invalid amounts',
      asha.api.filter((s) => s === 'POST /api/v1/transfers →').length === transferPostsBefore,
    );
    await asha.fill('Amount (₹)', '1,250.50');
    await asha.fill('Note (optional)', 'Groceries');
    await asha.click('Review transfer');
    await asha.waitFor(`!!document.querySelector('[role=dialog]')`);
    await asha.waitText('Review transfer');
    await asha.screenshot('07-transfer-review', { full: false });
    // Double submit: two clicks on "Send" in quick succession.
    const send = await asha.eval(
      `(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.innerText.trim().startsWith('Send')); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    await Promise.all([asha.mouse(send.x, send.y), asha.mouse(send.x, send.y)]);
    await asha.waitText('Transfer completed');
    const sent =
      asha.api.filter((s) => s === 'POST /api/v1/transfers →').length - transferPostsBefore;
    check('Double-click on Send → exactly one transfer request', sent === 1, `${sent} request(s)`);
    check('Receipt shows the new balance ₹8,749.50', await asha.hasText('₹8,749.50'));
    await asha.screenshot('08-transfer-receipt');

    await asha.click('History');
    await asha.waitFor(`location.pathname === '/app/transactions'`);
    await asha
      .waitFor(
        `/[−-]\\s*₹\\s*1,250\\.50/.test(document.body.innerText) && /Movements/.test(document.body.innerText)`,
        // A remote database (Atlas) can occasionally take several seconds for one read.
        { what: 'history with the debit', timeout: 30_000 },
      )
      .catch(() => null);
    const historyText = await asha.eval('document.body.innerText');
    check(
      'History shows the debit (−₹1,250.50) and the opening credit',
      /[−-]\s*₹\s*1,250\.50/.test(historyText) && /opening credit/i.test(historyText),
      historyText
        .slice(historyText.indexOf('Movements'), historyText.indexOf('Movements') + 300)
        .replace(/\s+/g, ' '),
    );
    await asha.screenshot('09-history');
    await ravi.goto('/app');
    await ravi.waitText('₹11,250.50');
    check('Payee’s dashboard shows the credit (₹11,250.50)', true);
    await ravi.waitFor(`!!document.querySelector('nav [aria-label="1 unread"]')`, {
      what: 'unread badge',
    });
    check('Payee sees an unread-notification badge in the navigation', true);
    await ravi.click('Notifications');
    await ravi.waitText('You received ₹1,250.50 from Asha V.');
    check('Notification: "You received ₹1,250.50 from Asha V."', true);
    await ravi.screenshot('24-customer-notifications');
    await ravi.click('Mark all as read');
    await ravi.waitText('0 unread');
    await ravi.waitFor(`!document.querySelector('nav [aria-label$="unread"]')`, {
      what: 'badge cleared',
    });
    check('Mark all as read clears the badge', true);

    // Tokens never in web storage; the refresh cookie is invisible to JavaScript (HttpOnly).
    const storage = await asha.eval(`({
      local: Object.keys(localStorage),
      session: Object.keys(sessionStorage),
      cookie: document.cookie,
    })`);
    const leaks = [...storage.local, ...storage.session].filter((k) =>
      /token|auth|session|nexora/i.test(k),
    );
    check(
      'No token in localStorage/sessionStorage; refresh cookie not readable by scripts',
      leaks.length === 0 && !/nexora_rt|nexora_dev/.test(storage.cookie),
      `local=[${storage.local}] session=[${storage.session}] document.cookie="${storage.cookie}"`,
    );

    // ---------- mobile layout
    process.stdout.write('\nMobile layout (390 × 844)\n');
    const mobile = await ashaCtx.newPage('asha-mobile', MOBILE);
    for (const [path, text, name] of [
      ['/app', 'Your accounts', '10-mobile-dashboard'],
      ['/app/transfer', 'Transfer details', '11-mobile-transfer'],
      ['/app/transactions', 'Groceries', '12-mobile-history'],
      ['/app/beneficiaries', 'Saved payees', null],
      ['/app/security', 'Active sessions', null],
    ]) {
      await mobile.goto(path);
      await mobile.waitText(text);
      check(
        `Mobile ${path}: renders without horizontal page overflow`,
        await mobile.noHorizontalOverflow(),
      );
      if (name) await mobile.screenshot(name, { full: false });
    }
    await mobile.click('Menu');
    await mobile.waitFor(`!!document.getElementById('mobile-nav')`);
    await mobile.screenshot('13-mobile-menu', { full: false });
    await mobile.click('Accounts', { within: '#mobile-nav' });
    await mobile.waitFor(
      `location.pathname === '/app/accounts' && !document.getElementById('mobile-nav')`,
    );
    check('Mobile menu opens, navigates and closes', true);
    await mobile.close();

    // ---------- multi-tab refresh coordination (real Web Locks)
    process.stdout.write('\nMulti-tab session handling\n');
    const tabs = await Promise.all([1, 2, 3].map((n) => ashaCtx.newPage(`asha-tab${n}`)));
    await Promise.all(tabs.map((t) => t.goto('/app')));
    await Promise.all(tabs.map((t) => t.waitText('Your accounts')));
    const refreshes = tabs.flatMap((t) =>
      t.api.filter((s) => s.startsWith('/api/v1/auth/refresh')),
    );
    check('Three tabs opened at once all sign in from the cookie', true);
    check(
      'Their refreshes were serialised by Web Locks (no 409, no 401)',
      refreshes.length === 3 && refreshes.every((s) => s.endsWith(' 200')),
      refreshes.join(' | '),
    );
    check('Web Locks API present in the browser', await tabs[0].eval(`!!navigator.locks`));

    // Access tokens expire (5 min) in every tab at once; all refresh together on the next action.
    for (const t of tabs) await t.advanceClock(6 * MINUTE);
    const before = tabs.map((t) => t.api.length);
    await Promise.all(tabs.map((t) => t.click('Accounts')));
    await Promise.all(tabs.map((t) => t.waitFor(`location.pathname === '/app/accounts'`)));
    const loaded = await Promise.all(
      tabs.map(async (t, i) => {
        const end = Date.now() + 15_000;
        while (Date.now() < end) {
          if (t.api.slice(before[i]).some((x) => x.startsWith('/api/v1/accounts '))) return true;
          await delay(100);
        }
        return false;
      }),
    );
    check(
      'After token expiry every tab still loads its data',
      loaded.every(Boolean),
      tabs.map((t, i) => `${t.label}: ${t.api.slice(before[i]).join(', ')}`).join(' || '),
    );
    const second = tabs.flatMap((t, i) =>
      t.api.slice(before[i]).filter((s) => s.startsWith('/api/v1/auth/refresh')),
    );
    check(
      'Expired tokens in 3 tabs → refreshed one after another, no conflict',
      second.length >= 1 && second.every((s) => s.endsWith(' 200')),
      second.join(' | ') || tabs.map((t, i) => t.api.slice(before[i]).join(', ')).join(' || '),
    );

    // Lock in one tab locks every tab; unlock in one unlocks all.
    await tabs[0].click('Lock');
    await Promise.all(tabs.map((t) => t.waitText('Your session is locked')));
    check('Lock in one tab → every tab shows the lock screen', true);
    await tabs[1].screenshot('14-lock-screen', { full: false });
    await tabs[1].fill('Password', 'not the password at all');
    await tabs[1].click('Unlock');
    await tabs[1].waitText('That password is not correct');
    check(
      'Unlock with a wrong password is refused',
      await tabs[1].hasText('Your session is locked'),
    );
    await tabs[1].fill('Password', PASSWORD);
    await tabs[1].click('Unlock');
    await Promise.all(tabs.map((t) => t.waitText('Savings')));
    check('Unlock in one tab → every tab returns to where it was', true);

    // 15-minute inactivity, with the test clock. Activity in any tab counts for all tabs.
    for (const t of tabs) await t.advanceClock(10 * MINUTE);
    await tabs[2].mouse(5, 400); // user activity in tab 3 only
    await delay(400);
    for (const t of tabs) await t.advanceClock(6 * MINUTE);
    await tabs[0].triggerIdleCheck();
    await delay(400);
    check(
      '16 min idle in tab 1 but active 6 min ago in tab 3 → stays unlocked',
      !(await tabs[0].hasText('Your session is locked')),
    );
    for (const t of tabs) await t.advanceClock(10 * MINUTE);
    await tabs[0].triggerIdleCheck();
    await Promise.all(tabs.map((t) => t.waitText('Your session is locked')));
    check('15 min without activity in any tab → every tab locks', true);
    const lockCall = tabs[0].api.find((s) => s.startsWith('/api/v1/auth/lock'));
    check(
      'The server session was locked too (POST /auth/lock)',
      lockCall?.endsWith(' 204') || lockCall?.endsWith(' 200'),
      lockCall,
    );
    await tabs[0].fill('Password', PASSWORD);
    await tabs[0].click('Unlock');
    await Promise.all(tabs.map((t) => t.waitText('Savings')));

    // Session revoked on another device → this browser ends up at sign-in with a notice.
    const phoneCtx = await browser.context();
    const phone = await phoneCtx.newPage('asha-phone', MOBILE);
    await signIn(phone, ashaEmail, PASSWORD);
    await phone.waitFor(`location.pathname === '/app'`);
    await tabs[0].click('Security');
    await tabs[0].waitText('Active sessions');
    await tabs[0].waitFor(`document.body.innerText.match(/Sign out\\b/g)?.length >= 3`);
    await tabs[0].screenshot('15-security-settings');
    // The phone session is the one that is not "This session"; its row has a "Sign out" button.
    const phoneRow = await tabs[0].eval(`(() => {
      const rows = [...document.querySelectorAll('li')].filter((li) => /Mobile|iPhone|Android/i.test(li.innerText) || !li.innerText.includes('This session'));
      const btn = rows.map((r) => [...r.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Sign out')).find(Boolean);
      if (!btn) return null; const r = btn.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    await tabs[0].mouse(phoneRow.x, phoneRow.y);
    await delay(800);
    await phone.click('Menu');
    await phone.click('History', { within: '#mobile-nav' });
    await phone.waitFor(`location.pathname === '/login'`, {
      what: 'revoked device sent to sign-in',
    });
    await phone.waitText('Your session has ended');
    check('Session revoked from another device → that device is signed out with a notice', true);

    // ---------- route isolation
    process.stdout.write('\nRole isolation\n');
    await tabs[0].goto('/admin/customers');
    await tabs[0].waitText('This area is not available to your account');
    check('Customer opening /admin/customers → "not available"', true);
    const adminChunkLoaded = tabs.some((t) => t.scripts.some((s) => s.includes('AdminPortal')));
    check('The operations console bundle was never downloaded by the customer', !adminChunkLoaded);
    await tabs[0].screenshot('16-customer-on-admin-route', { full: false });

    // ---------- sign out
    await tabs[0].goto('/app');
    await tabs[0].waitText('Your accounts');
    await tabs[0].click('Sign out');
    await tabs[0].waitFor(`location.pathname === '/login'`);
    await tabs[0].waitText('You have signed out');
    await tabs[1].waitFor(`location.pathname === '/login'`, { what: 'other tab signed out' });
    check('Sign out → sign-in page; the other open tabs leave at once (no click needed)', true);
    await tabs[2].goto('/app');
    await tabs[2].waitFor(`location.pathname === '/login'`);
    check('After sign-out, reloading /app needs sign-in again', true);

    // ---------- admin journey
    process.stdout.write('\nAdmin journey\n');
    const adminCtx = await browser.context();
    const admin = await adminCtx.newPage('admin');
    await signIn(admin, ADMIN_EMAIL, ADMIN_PASSWORD);
    await admin.waitFor(`location.pathname === '/admin'`);
    await admin.waitText('Ledger journals');
    await admin.waitText('Balanced');
    check('Admin sign-in → operations overview with live counts', true);
    await admin.screenshot('17-admin-overview');
    await admin.goto('/app');
    await admin.waitText('This area is not available to your account');
    check('Admin opening /app → "not available" (no customer banking)', true);
    check(
      'The customer portal bundle was never downloaded by the admin',
      !admin.scripts.some((s) => s.includes('CustomerPortal')),
    );

    await admin.goto('/admin/customers');
    await admin.waitText('customers');
    await admin.eval(
      `(() => { const i = document.querySelector('input[aria-label="Search by email"]'); i.focus(); })()`,
    );
    await admin.send('Input.insertText', { text: `asha.${run}` });
    await admin.click('Search');
    await admin.waitText('Asha Verma');
    await admin.click('Asha Verma');
    await admin.waitText('Deposit');
    await admin.screenshot('18-admin-customers');

    // Step-up: wrong password first.
    await admin.click('Deposit');
    await admin.waitFor(`!!document.querySelector('[role=dialog]')`);
    await admin.fill('Amount (₹)', '500', { within: '[role=dialog]' });
    await admin.fill('Your password', 'definitely wrong password', { within: '[role=dialog]' });
    await admin.click('Deposit ₹500.00', { within: '[role=dialog]' });
    await admin.waitText('Password is not correct');
    check('Deposit with a wrong step-up password is refused', true);
    await admin.fill('Your password', ADMIN_PASSWORD, { within: '[role=dialog]' });
    await admin.click('Deposit ₹500.00', { within: '[role=dialog]' });
    await admin.waitText('Deposited ₹500.00');
    const depositBalance = await admin.waitText('₹9,249.50').catch(() => false);
    check('Deposit with step-up → posted, customer balance updated to ₹9,249.50', depositBalance);

    await admin.click('Freeze');
    await admin.waitFor(`!!document.querySelector('[role=dialog]')`);
    await admin.fill('Your password', ADMIN_PASSWORD, { within: '[role=dialog]' });
    await admin.click('Freeze account', { within: '[role=dialog]' });
    await admin.waitText('is now frozen');
    check('Freeze account with step-up', true);

    // The frozen customer sees it.
    const asha2 = await (await browser.context()).newPage('asha-again');
    await signIn(asha2, ashaEmail, PASSWORD);
    await asha2.waitFor(`location.pathname === '/app'`);
    await asha2.waitText('frozen');
    check('Customer dashboard shows the frozen account', true);
    await asha2.screenshot('19-customer-frozen-account');

    await admin.click('Unfreeze');
    await admin.waitFor(`!!document.querySelector('[role=dialog]')`);
    await admin.fill('Your password', ADMIN_PASSWORD, { within: '[role=dialog]' });
    await admin.click('Unfreeze account', { within: '[role=dialog]' });
    await admin.waitText('is now active');
    check('Unfreeze account with step-up', true);

    await admin.click('Transactions', { within: 'nav' });
    await admin.waitFor(`location.pathname === '/admin/transactions'`);
    await admin.waitText('journals');
    await admin.waitText('Asha Verma');
    await admin.screenshot('20-admin-transactions');
    await admin.click('Reverse'); // newest reversible journal: the ₹500 deposit
    await admin.waitFor(`!!document.querySelector('[role=dialog]')`);
    await admin.fill('Reason', 'Deposit keyed twice (demo)', { within: '[role=dialog]' });
    await admin.fill('Your password', ADMIN_PASSWORD, { within: '[role=dialog]' });
    await admin.click('Reverse', { within: '[role=dialog]' });
    await admin.waitText('Reversed NX');
    const compensating = await admin.waitText('Compensating entry').catch(() => false);
    check('Reverse a journal with step-up → compensating entry', compensating);

    await admin.click('Reconciliation');
    await admin.waitText('Ledger is balanced');
    check('Reconciliation after deposit, freeze, reversal → balanced', true);
    await admin.screenshot('21-admin-reconciliation');

    await admin.click('Risk flags');
    await admin.waitFor(`location.pathname === '/admin/risk-flags'`);
    // "NEW_PAYEE" also appears in the always-visible rules legend: wait for the flag row itself.
    const flagRow = await admin
      .waitFor(
        `[...document.querySelectorAll('tbody tr')].some((r) => /Asha Verma/.test(r.innerText) && /NEW_PAYEE/.test(r.innerText))`,
        { what: 'risk flag row for Asha', timeout: 20_000 },
      )
      .then(
        () => true,
        () => false,
      );
    check('Risk flags: Asha’s transfer to a new payee is flagged NEW_PAYEE (not blocked)', flagRow);
    await admin.screenshot('25-admin-risk-flags');
    await admin.click('Review');
    await admin.waitFor(`!!document.querySelector('[role=dialog]')`);
    await admin.fill('Review note (optional)', 'Payee confirmed (demo)', {
      within: '[role=dialog]',
    });
    await admin.click('Mark reviewed', { within: '[role=dialog]' });
    await admin.waitText('marked as reviewed');
    check('Admin marks the flag reviewed', true);

    await admin.click('Security events');
    await admin.waitFor(`location.pathname === '/admin/security-events'`);
    await admin.waitText('admin_reversal');
    await admin.screenshot('22-admin-security-events');
    await admin.eval(`document.querySelector('tbody tr').click()`);
    await admin.waitFor(`!!document.querySelector('[role=dialog] pre')`);
    const eventJson = await admin.eval(`document.querySelector('[role=dialog] pre').innerText`);
    check(
      'Security event detail opens; contains no password or token fields',
      !/password"|token"|refresh/i.test(eventJson),
    );
    await admin.press('Escape');
    await admin.click('Overview');
    await admin.waitText('token reuse');
    const reuseCount = await admin.eval(
      `(document.body.innerText.match(/(\\d+) token reuse/) ?? [])[1]`,
    );
    check(
      'No refresh-token reuse was detected during the whole run',
      reuseCount === '0',
      `${reuseCount} reuse events`,
    );

    const mobileAdmin = await adminCtx.newPage('admin-mobile', MOBILE);
    await mobileAdmin.goto('/admin/transactions');
    await mobileAdmin.waitText('journals');
    check(
      'Admin transactions on mobile: table scrolls inside its card, page does not overflow',
      await mobileAdmin.noHorizontalOverflow(),
    );
    await mobileAdmin.screenshot('23-mobile-admin-transactions', { full: false });
  } finally {
    await browser.close();
  }

  // ---------------------------------------------------------------- console report
  // Expected: a signed-out page load asks for a refresh and gets 401 (no cookie); a refused
  // action shows its 4xx. Chrome logs those as "Failed to load resource". Anything else counts.
  const expectedNetwork = (p) =>
    p.kind === 'log.network' &&
    /status of (401|403|409|422|429)/.test(p.text) &&
    /\/api\/v1\//.test(p.text);
  const unexpected = consoleProblems.filter((p) => !expectedNetwork(p));
  process.stdout.write('\nBrowser console\n');
  check(
    'No JavaScript exceptions or console errors/warnings',
    unexpected.length === 0,
    unexpected.map((p) => `[${p.tab}] ${p.kind}: ${p.text}`).join('\n      '),
  );
  process.stdout.write(
    `      (${consoleProblems.length - unexpected.length} expected 4xx resource messages from refused actions and signed-out refreshes)\n`,
  );

  if (throttleNoticeSeen)
    process.stdout.write(
      `      Sign-in throttling was met and shown to the user: "${throttleNoticeSeen}"\n`,
    );
  const failed = results.filter((r) => !r.ok).length;
  process.stdout.write(
    `\n${results.length - failed}/${results.length} browser checks passed. Screenshots: docs/screenshots/\n`,
  );
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  process.stdout.write(`\nFAILED: ${err.message}\n`);
  const failed = results.filter((r) => !r.ok).length;
  process.stdout.write(
    `${results.length - failed}/${results.length} checks passed before the failure\n`,
  );
  if (consoleProblems.length)
    process.stdout.write(
      `Console so far:\n${consoleProblems.map((p) => `  [${p.tab}] ${p.kind}: ${p.text}`).join('\n')}\n`,
    );
  process.exitCode = 1;
});
