import assert from 'node:assert/strict';
import { auditDelivery } from './public/audit.js';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const ROOT_DIR = dirname(fileURLToPath(import.meta.url));
const WORKFLOW = JSON.parse(readFileSync(join(ROOT_DIR, 'workflow.json'), 'utf8'));

function sqliteNodeFlags() {
  const probe = spawnSync(process.execPath, ['-e', "import('node:sqlite').then(()=>process.exit(0)).catch(()=>process.exit(1))"], { stdio: 'ignore' });
  return probe.status === 0 ? [] : ['--experimental-sqlite'];
}

const SQLITE_FLAGS = sqliteNodeFlags();

function runSqlite(dbPath, sqlText) {
  const script = `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.env.TEST_DB);
    db.exec(process.env.TEST_SQL);
    db.close();
  `;
  const res = spawnSync(process.execPath, [...SQLITE_FLAGS, '--input-type=module', '-e', script], {
    env: { ...process.env, TEST_DB: dbPath, TEST_SQL: sqlText },
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `SQLite helper failed: ${res.stderr}`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

// Evaluates the actual workflow.json graph (webhook -> set -> if -> httpRequest) against server.mjs's internal API.
function evaluateExpr(value, currentJson, nodeOutputs) {
  if (typeof value !== 'string' || !value.startsWith('={{')) return value;
  const code = value.slice(3, -2).trim();
  const $ = (name) => ({
    first: () => ({ json: nodeOutputs.get(name) }),
  });
  return new Function('$json', '$', `return (${code});`)(currentJson, $);
}

async function executeWorkflow(webhookBody, internalOrigin) {
  const nodesByName = new Map(WORKFLOW.nodes.map((n) => [n.name, n]));
  const nodeOutputs = new Map();
  let currentNode = nodesByName.get('Входящая заявка');
  let currentJson = { body: webhookBody };
  nodeOutputs.set(currentNode.name, currentJson);

  for (let hops = 0; hops < 40; hops += 1) {
    const nextEdges = WORKFLOW.connections[currentNode.name]?.main;
    if (!nextEdges || nextEdges.length === 0) return currentJson;

    let branchIndex = 0;
    if (currentNode.type === 'n8n-nodes-base.if') {
      const cond = currentNode.parameters.conditions.conditions[0];
      const left = evaluateExpr(cond.leftValue, currentJson, nodeOutputs);
      assert.equal(typeof left, 'boolean', `IF node "${currentNode.name}" must evaluate to strict boolean`);
      branchIndex = left === true ? 0 : 1;
    }

    const targetName = nextEdges[branchIndex]?.[0]?.node;
    if (!targetName) return currentJson;
    currentNode = nodesByName.get(targetName);
    assert.ok(currentNode, `Unknown target node: ${targetName}`);

    if (currentNode.type === 'n8n-nodes-base.set') {
      const base = currentNode.parameters.includeOtherFields ? { ...currentJson } : {};
      for (const assignment of currentNode.parameters.assignments.assignments) {
        base[assignment.name] = evaluateExpr(assignment.value, currentJson, nodeOutputs);
      }
      currentJson = base;
    } else if (currentNode.type === 'n8n-nodes-base.httpRequest') {
      const url = currentNode.parameters.url.replace('http://app:8792', internalOrigin);
      const payload = evaluateExpr(currentNode.parameters.jsonBody, currentJson, nodeOutputs);
      const res = await fetch(url, {
        method: currentNode.parameters.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(currentNode.parameters.options?.timeout || 3500),
      });
      currentJson = await res.json();
    }
    nodeOutputs.set(currentNode.name, currentJson);
  }
  throw new Error('Workflow exceeded maximum hop count');
}

function startWorkflowHarness(internalOrigin) {
  return new Promise((resolve, reject) => {
    let crmCalls = 0;
    let telegramCalls = 0;
    const srv = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/webhook/crm-demo') {
        res.writeHead(404).end();
        return;
      }
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) raw += chunk;
      try {
        const parsed = JSON.parse(raw);
        if (parsed.mode === 'telegram') telegramCalls += 1;
        else crmCalls += 1;
        const output = await executeWorkflow(parsed, internalOrigin);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(output));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      resolve({
        url: `http://127.0.0.1:${port}/webhook/crm-demo`,
        counts: () => ({ crmCalls, telegramCalls }),
        resetCounts: () => { crmCalls = 0; telegramCalls = 0; },
        close: () => new Promise((done) => srv.close(done)),
      });
    });
    srv.on('error', reject);
  });
}

async function waitForServer(origin) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${origin}/api/state`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server.mjs did not become ready at ${origin}`);
}

function startAppServer({ dbPath, uiPort, internalPort, webhookUrl }) {
  const child = spawn(process.execPath, [...SQLITE_FLAGS, join(ROOT_DIR, 'server.mjs')], {
    env: {
      ...process.env,
      DEMO_DB_PATH: dbPath,
      DEMO_PUBLIC_DIR: join(ROOT_DIR, 'public'),
      N8N_WEBHOOK_URL: webhookUrl,
      DEMO_UI_PORT: String(uiPort),
      DEMO_INTERNAL_PORT: String(internalPort),
      DEMO_DRAIN_INTERVAL_MS: '150',
      DEMO_RETRY_BASE_MS: '400',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  return {
    child,
    stderr: () => stderr,
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      child.kill('SIGTERM');
      setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 3000).unref();
    }),
  };
}

async function api(origin, path, body) {
  const res = await fetch(`${origin}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  assert.equal(res.status, 200, `${path} failed with ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

async function waitUntil(fn, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`Condition not met within ${timeoutMs}ms`);
}

function runScriptAsync(scriptPath, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ status: code, stdout, stderr }));
  });
}

async function main() {
  const workDir = mkdtempSync(join(tmpdir(), 'crm-n8n-demo-test-'));
  const dbPath = join(workDir, 'demo.sqlite');
  const uiPort = await getFreePort();
  const internalPort = await getFreePort();
  const origin = `http://127.0.0.1:${uiPort}`;
  const internalOrigin = `http://127.0.0.1:${internalPort}`;
  const harness = await startWorkflowHarness(internalOrigin);
  let app = startAppServer({ dbPath, uiPort, internalPort, webhookUrl: harness.url });

  try {
    await waitForServer(origin);

    const home = await fetch(origin);
    assert.match(await home.text(), /href="\/showcase\.html"/);
    for (const ext of ['html', 'js', 'css']) {
      const resource = await fetch(origin + '/showcase.' + ext);
      assert.equal(resource.status, 200);
      assert.equal(resource.headers.get('content-security-policy'), home.headers.get('content-security-policy'));
      assert.ok((await resource.text()).length > 0);
    }

    // 1) Run full 8-step E2E suite (check.mjs) against real server.mjs + workflow.json graph
    const e2e = await runScriptAsync(join(ROOT_DIR, 'check.mjs'), ['--reset-demo'], {
      ...process.env,
      DEMO_ORIGIN: origin,
    });
    assert.equal(e2e.status, 0, `check.mjs failed:\n${e2e.stdout}\n${e2e.stderr}\napp stderr:\n${app.stderr()}`);

    // 2) Deliberate partial failure -> HARD PROCESS RESTART -> persisted state + independent recovery with CRM offline
    await api(origin, '/api/reset', {});
    await api(origin, '/api/autoretry', { enabled: false });
    await api(origin, '/api/telegram', { online: false });
    const submitted = await api(origin, '/api/submit', { person: 0, service: 0, source: 0, channel: 'site', phoneFormat: 0 });
    const subId = submitted.submissions[0].id;
    assert.equal(submitted.deals.length, 1);
    assert.equal(submitted.notifications.length, 0);
    assert.equal(submitted.submissions[0].status, 'partial');
    assert.equal(submitted.submissions[0].alertStatus, 'queued');
    assert.deepEqual(submitted.reconciliation.missingNotificationIds, [subId]);

    // Restart server.mjs on the SAME SQLite database
    await app.stop();
    app = startAppServer({ dbPath, uiPort, internalPort, webhookUrl: harness.url });
    await waitForServer(origin);

    const afterRestart = await api(origin, '/api/state');
    assert.equal(afterRestart.telegramOnline, false, 'telegramOnline setting must persist across restart');
    assert.equal(afterRestart.autoRetry, false, 'autoRetry setting must persist across restart');
    assert.equal(afterRestart.deals.length, 1, 'Committed CRM deal must persist across restart');
    assert.equal(afterRestart.notifications.length, 0, 'Missing notification must stay unconfirmed across restart');
    assert.equal(afterRestart.submissions[0].status, 'partial', 'Partial status must persist across restart');
    assert.equal(afterRestart.submissions[0].alertStatus, 'queued', 'Queued alert status must persist across restart');
    assert.deepEqual(afterRestart.reconciliation.missingNotificationIds, [subId]);
    assert.deepEqual(auditDelivery(afterRestart).exceptions.map(r => [r.id, r.retry]), [[subId, 'retry-alert']]);

    // Turn CRM OFF and Telegram ON, re-enable autoRetry -> alert must recover independently without touching CRM
    harness.resetCounts();
    await api(origin, '/api/crm', { online: false });
    await api(origin, '/api/telegram', { online: true });
    await api(origin, '/api/autoretry', { enabled: true });

    const recovered = await waitUntil(async () => {
      const s = await api(origin, '/api/state');
      return s.submissions[0].status === 'sent' && s.submissions[0].alertStatus === 'sent' ? s : null;
    });
    assert.deepEqual(auditDelivery(recovered).exceptions, []);
    assert.equal(recovered.deals.length, 1, 'Recovery must not duplicate deal');
    assert.equal(recovered.notifications.length, 1, 'Alert must be delivered exactly once after restart');
    assert.equal(harness.counts().crmCalls, 0, 'Independent alert auto-retry must not invoke CRM workflow path');
    assert.equal(harness.counts().telegramCalls, 1, 'Independent alert auto-retry must invoke Telegram-only path once');
    const persistedNoteId = recovered.notifications[0].id;
    const persistedKey = recovered.notifications[0].idempotencyKey;

    // 3) Idempotency across another restart (retry-alert + full replay produce zero duplicates)
    await app.stop();
    app = startAppServer({ dbPath, uiPort, internalPort, webhookUrl: harness.url });
    await waitForServer(origin);

    const afterSecondRestartRetry = await api(origin, '/api/retry-alert', { id: subId });
    assert.equal(afterSecondRestartRetry.notifications.length, 1, 'Post-restart retry-alert must not duplicate notification');
    assert.equal(afterSecondRestartRetry.notifications[0].id, persistedNoteId);
    assert.equal(afterSecondRestartRetry.notifications[0].idempotencyKey, persistedKey);

    await api(origin, '/api/crm', { online: true });
    const afterSecondRestartReplay = await api(origin, '/api/replay', { id: subId });
    assert.equal(afterSecondRestartReplay.deals.length, 1, 'Post-restart full replay must not duplicate deal');
    assert.equal(afterSecondRestartReplay.notifications.length, 1, 'Post-restart full replay must not duplicate notification');

    // 4) Mid-flight crash recovery reconciliation on startup:
    //    - Row A: deal committed, notification NOT committed, interrupted while status='processing'
    //    - Row B: deal AND notification committed, interrupted while alertStatus='processing'
    await api(origin, '/api/autoretry', { enabled: false });
    await api(origin, '/api/telegram', { online: false });
    const crashLead = await api(origin, '/api/submit', { person: 1, service: 1, source: 1, channel: 'telegram', phoneFormat: 1 });
    const crashSubId = crashLead.submissions.at(-1).id;
    assert.equal(crashLead.deals.length, 2);
    assert.equal(crashLead.notifications.length, 1);

    await app.stop();
    runSqlite(dbPath, `
      UPDATE submissions SET status='processing', alertStatus='pending', alertDue=9999999999999 WHERE id='${crashSubId}';
      UPDATE submissions SET status='partial', alertStatus='processing' WHERE id='${subId}';
    `);

    app = startAppServer({ dbPath, uiPort, internalPort, webhookUrl: harness.url });
    await waitForServer(origin);

    const reconciledAtBoot = await api(origin, '/api/state');
    const rowA = reconciledAtBoot.submissions.find((s) => s.id === crashSubId);
    const rowB = reconciledAtBoot.submissions.find((s) => s.id === subId);
    assert.equal(rowA.status, 'partial', 'Interrupted post-deal crash must reconcile to partial on boot');
    assert.equal(rowA.alertStatus, 'queued', 'Interrupted post-deal crash must queue alert on boot');
    assert.equal(rowA.alertDue, 0, 'Interrupted post-deal crash must reset alertDue to 0 for immediate recovery');
    assert.equal(rowB.status, 'sent', 'Interrupted post-notification crash must reconcile to sent on boot');
    assert.equal(rowB.alertStatus, 'sent', 'Interrupted post-notification crash must reconcile alertStatus to sent on boot');

    // Now turn Telegram ON and enable autoRetry -> Row A finishes cleanly with zero duplicates
    await api(origin, '/api/telegram', { online: true });
    await api(origin, '/api/autoretry', { enabled: true });
    const finalState = await waitUntil(async () => {
      const s = await api(origin, '/api/state');
      const a = s.submissions.find((x) => x.id === crashSubId);
      return a.status === 'sent' && a.alertStatus === 'sent' ? s : null;
    });
    assert.equal(finalState.deals.length, 2, 'Crash recovery must keep exact deal count');
    assert.equal(finalState.notifications.length, 2, 'Crash recovery must deliver missing alert once');
    assert.equal(finalState.reconciliation.totalMissing, 0, 'No discrepancies may remain after crash recovery');

    // 5) UI assets & API input validation checks
    const htmlRes = await fetch(`${origin}/`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.ok(htmlText.includes('id="tgPower"'), 'UI must expose Telegram availability toggle');
    const routeJs = await fetch(`${origin}/route.js`);
    assert.equal(routeJs.status, 200);
    assert.match(await routeJs.text(), /deliveryScene/);
    const jsRes = await fetch(`${origin}/app.js`);
    assert.equal(jsRes.status, 200);
    assert.ok((await jsRes.text()).includes('retry-alert'), 'UI script must support independent alert retry');

    const badTgRes = await fetch(`${origin}/api/telegram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ online: 'yes' }),
    });
    assert.equal(badTgRes.status, 400, '/api/telegram must reject non-boolean payload');

    await api(origin, '/api/crm', { online: false });
    await api(origin, '/api/autoretry', { enabled: false });
    const noDealSub = (await api(origin, '/api/submit', { person: 2, service: 2, source: 2, channel: 'site', phoneFormat: 0 })).submissions.at(-1);
    const badRetryRes = await fetch(`${origin}/api/retry-alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: noDealSub.id }),
    });
    assert.equal(badRetryRes.status, 400, '/api/retry-alert must reject submission without committed deal');

    // 6) Legacy SQLite schema migration test (upgrade from pre-partial-failure DB without alert columns)
    await app.stop();
    const legacyDbPath = join(workDir, 'legacy.sqlite');
    runSqlite(legacyDbPath, `
      CREATE TABLE settings (id INTEGER PRIMARY KEY, online INTEGER, autoRetry INTEGER DEFAULT 1);
      CREATE TABLE submissions (
        id TEXT PRIMARY KEY, name TEXT, phone TEXT, service TEXT,
        channel TEXT DEFAULT 'site', source TEXT, utm TEXT, entry TEXT DEFAULT '/zamer',
        status TEXT DEFAULT 'queued', attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0);
      CREATE TABLE contacts (id INTEGER PRIMARY KEY, name TEXT, phone TEXT UNIQUE);
      CREATE TABLE deals (
        id INTEGER PRIMARY KEY, submissionId TEXT UNIQUE REFERENCES submissions(id),
        contactId INTEGER REFERENCES contacts(id), service TEXT,
        channel TEXT DEFAULT 'site', source TEXT, utm TEXT, entry TEXT DEFAULT '/zamer');
      CREATE TABLE notifications (
        id INTEGER PRIMARY KEY, dealId INTEGER UNIQUE REFERENCES deals(id),
        submissionId TEXT UNIQUE REFERENCES submissions(id),
        contactId INTEGER REFERENCES contacts(id), time INTEGER, text TEXT);
      CREATE TABLE events (id INTEGER PRIMARY KEY, time INTEGER, message TEXT, kind TEXT);
      INSERT INTO settings(id, online, autoRetry) VALUES(1, 1, 0);
      INSERT INTO contacts(id, name, phone) VALUES(1, 'Анна Лескова', '12025550104');
      INSERT INTO submissions(id, name, phone, service, channel, source, utm, entry, status, attempts, due)
        VALUES('LEG00001', 'Анна Лескова', '+1 (202) 555-0104', 'Замер помещения', 'site', 'Поиск', 'search / organic', '/zamer', 'sent', 1, 0);
      INSERT INTO submissions(id, name, phone, service, channel, source, utm, entry, status, attempts, due)
        VALUES('LEG00002', 'Анна Лескова', '+1 (202) 555-0104', 'Установка окон', 'site', 'Поиск', 'search / organic', '/zamer', 'sent', 1, 0);
      INSERT INTO deals(id, submissionId, contactId, service, channel, source, utm, entry)
        VALUES(1, 'LEG00001', 1, 'Замер помещения', 'site', 'Поиск', 'search / organic', '/zamer');
      INSERT INTO deals(id, submissionId, contactId, service, channel, source, utm, entry)
        VALUES(2, 'LEG00002', 1, 'Установка окон', 'site', 'Поиск', 'search / organic', '/zamer');
      INSERT INTO notifications(id, dealId, submissionId, contactId, time, text)
        VALUES(1, 1, 'LEG00001', 1, 1700000000000, 'Legacy alert');
    `);
    app = startAppServer({ dbPath: legacyDbPath, uiPort, internalPort, webhookUrl: harness.url });
    await waitForServer(origin);
    const migrated = await api(origin, '/api/state');
    assert.equal(migrated.telegramOnline, true, 'Legacy migration must default telegramOnline=true');
    const leg1 = migrated.submissions.find((s) => s.id === 'LEG00001');
    const leg2 = migrated.submissions.find((s) => s.id === 'LEG00002');
    assert.equal(leg1.status, 'sent');
    assert.equal(leg1.alertStatus, 'sent');
    assert.equal(migrated.notifications[0].idempotencyKey, 'tg:LEG00001', 'Legacy migration must backfill idempotencyKey');
    assert.equal(leg2.status, 'partial', 'Legacy deal without notification must migrate to partial');
    assert.equal(leg2.alertStatus, 'queued', 'Legacy deal without notification must queue alert delivery');
    assert.deepEqual(migrated.reconciliation.missingNotificationIds, ['LEG00002']);

    console.log('Reliability & restart suite passed: E2E (8 steps), restart persistence, CRM-offline alert recovery, post-restart idempotency, mid-flight crash recovery, API validation, and legacy DB migration verified.');
  } finally {
    await app.stop();
    await harness.close();
    rmSync(workDir, { recursive: true, force: true });
  }
}

// Reuse the real workflow harness for optional browser checks, without touching the demo database.
export async function withTestServer(check) {
  const uiPort = await getFreePort();
  const internalPort = await getFreePort();
  const origin = 'http://127.0.0.1:' + uiPort;
  const harness = await startWorkflowHarness('http://127.0.0.1:' + internalPort);
  const app = startAppServer({dbPath: ':memory:', uiPort, internalPort, webhookUrl: harness.url});
  try {
    await waitForServer(origin);
    await check(origin);
  } finally {
    await app.stop();
    await harness.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => {
  console.error(`Reliability suite failed: ${error.stack || error.message}`);
  process.exitCode = 1;
});
