import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const DB_PATH = process.env.DEMO_DB_PATH || '/data/demo.sqlite';
const PUBLIC_DIR = process.env.DEMO_PUBLIC_DIR || '/demo';
const WEBHOOK_URL = process.env.N8N_WEBHOOK_URL || 'http://n8n:5678/webhook/crm-demo';
const UI_PORT = Number(process.env.DEMO_UI_PORT || 8791);
const INTERNAL_PORT = Number(process.env.DEMO_INTERNAL_PORT || 8792);
const DRAIN_INTERVAL_MS = Number(process.env.DEMO_DRAIN_INTERVAL_MS || 700);
const RETRY_BASE_MS = Number(process.env.DEMO_RETRY_BASE_MS || 5000);
const ALLOWED_HOSTS = new Set([`localhost:${UI_PORT}`, `127.0.0.1:${UI_PORT}`]);

const people = [
  ['Анна Лескова', ['+1 (202) 555-0104', '1-202-555-01-04', '1 202 555 0104']],
  ['Илья Соколов', ['+1 (202) 555-0112', '1-202-555-01-12', '1 202 555 0112']],
  ['Мария Орлова', ['+1 (202) 555-0185', '1-202-555-01-85', '1 202 555 0185']]
];
const services = ['Замер помещения', 'Установка окон', 'Ремонт фурнитуры'];
const channels = {
  site: {
    label: 'Сайт',
    sources: [
      { source: 'Поиск', utm: 'search / organic', entry: '/zamer' },
      { source: 'Реклама', utm: 'demo / cpc', entry: '/okna-promo' },
      { source: 'Рассылка', utm: 'mail / email', entry: '/service' }
    ]
  },
  telegram: {
    label: 'Telegram-бот',
    sources: [
      { source: 'Виджет на сайте', utm: '?start=site_widget', entry: 't.me/demo_leads_bot' },
      { source: 'Реклама', utm: '?start=ads_spring', entry: 't.me/demo_leads_bot' },
      { source: 'QR в офисе', utm: '?start=qr_office', entry: 't.me/demo_leads_bot' }
    ]
  }
};

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY,
    online INTEGER,
    telegramOnline INTEGER DEFAULT 1,
    autoRetry INTEGER DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS submissions (
    id TEXT PRIMARY KEY,
    name TEXT,
    phone TEXT,
    service TEXT,
    channel TEXT DEFAULT 'site',
    source TEXT,
    utm TEXT,
    entry TEXT DEFAULT '/zamer',
    status TEXT DEFAULT 'queued',
    attempts INTEGER DEFAULT 0,
    due INTEGER DEFAULT 0,
    alertStatus TEXT DEFAULT 'pending',
    alertAttempts INTEGER DEFAULT 0,
    alertDue INTEGER DEFAULT 0,
    alertError TEXT DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS contacts (
    id INTEGER PRIMARY KEY,
    name TEXT,
    phone TEXT UNIQUE
  );
  CREATE TABLE IF NOT EXISTS deals (
    id INTEGER PRIMARY KEY,
    submissionId TEXT UNIQUE REFERENCES submissions(id),
    contactId INTEGER REFERENCES contacts(id),
    service TEXT,
    channel TEXT DEFAULT 'site',
    source TEXT,
    utm TEXT,
    entry TEXT DEFAULT '/zamer'
  );
  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY,
    dealId INTEGER UNIQUE REFERENCES deals(id),
    submissionId TEXT UNIQUE REFERENCES submissions(id),
    idempotencyKey TEXT,
    contactId INTEGER REFERENCES contacts(id),
    time INTEGER,
    text TEXT
  );
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY,
    time INTEGER,
    message TEXT,
    kind TEXT
  );
`);

const sql = query => db.prepare(query);
function ensureColumns(table, columns) {
  const existing = new Set(sql(`PRAGMA table_info(${table})`).all().map(c => c.name));
  for (const [name, def] of columns) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  }
}

ensureColumns('settings', [
  ['autoRetry', 'INTEGER DEFAULT 1'],
  ['telegramOnline', 'INTEGER DEFAULT 1']
]);
ensureColumns('submissions', [
  ['channel', "TEXT DEFAULT 'site'"],
  ['entry', "TEXT DEFAULT '/zamer'"],
  ['alertStatus', "TEXT DEFAULT 'pending'"],
  ['alertAttempts', 'INTEGER DEFAULT 0'],
  ['alertDue', 'INTEGER DEFAULT 0'],
  ['alertError', "TEXT DEFAULT ''"]
]);
ensureColumns('deals', [
  ['channel', "TEXT DEFAULT 'site'"],
  ['entry', "TEXT DEFAULT '/zamer'"]
]);
ensureColumns('notifications', [
  ['idempotencyKey', 'TEXT']
]);

// Idempotent startup & crash-recovery reconciliation against committed SQLite ground truth.
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_idempotency
    ON notifications(idempotencyKey) WHERE idempotencyKey IS NOT NULL;
  INSERT OR IGNORE INTO settings(id, online, telegramOnline, autoRetry) VALUES(1, 1, 1, 1);
  UPDATE settings SET autoRetry=1 WHERE autoRetry IS NULL;
  UPDATE settings SET telegramOnline=1 WHERE telegramOnline IS NULL;
  UPDATE notifications SET idempotencyKey='tg:' || submissionId WHERE idempotencyKey IS NULL;

  UPDATE submissions
    SET status='sent', alertStatus='sent', alertError='', due=0, alertDue=0
    WHERE EXISTS (SELECT 1 FROM deals d WHERE d.submissionId = submissions.id)
      AND EXISTS (SELECT 1 FROM notifications n WHERE n.submissionId = submissions.id);

  UPDATE submissions
    SET status='partial',
        alertStatus='queued',
        alertDue=CASE WHEN alertStatus='processing' OR alertStatus IS NULL OR alertStatus='pending' THEN 0 ELSE COALESCE(alertDue, 0) END,
        alertAttempts=COALESCE(alertAttempts, 0),
        alertError=COALESCE(alertError, '')
    WHERE EXISTS (SELECT 1 FROM deals d WHERE d.submissionId = submissions.id)
      AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.submissionId = submissions.id);

  UPDATE submissions
    SET status='queued', due=0, alertStatus='pending', alertDue=0
    WHERE NOT EXISTS (SELECT 1 FROM deals d WHERE d.submissionId = submissions.id)
      AND (status='processing' OR status='partial' OR status='sent');
`);

const online = () => !!sql('SELECT online FROM settings').get().online;
const telegramOnline = () => !!sql('SELECT telegramOnline FROM settings').get().telegramOnline;
const autoRetry = () => !!sql('SELECT autoRetry FROM settings').get().autoRetry;
const submission = id => sql('SELECT * FROM submissions WHERE id=?').get(id);
const deal = id => sql('SELECT * FROM deals WHERE submissionId=?').get(id);
const notification = id => sql('SELECT * FROM notifications WHERE submissionId=?').get(id);
const idempotencyKeyFor = id => 'tg:' + id;
const backoffMs = attempts => Math.min(RETRY_BASE_MS * 6, RETRY_BASE_MS * 2 ** Math.min(Math.max(0, attempts), 3));
const inFlight = new Set();

function log(message, kind = 'normal') {
  sql('INSERT INTO events(time,message,kind) VALUES(?,?,?)').run(Date.now(), message, kind);
}

function reconciliation() {
  const totalSubmissions = sql('SELECT COUNT(*) AS cnt FROM submissions').get().cnt;
  const missingIds = sql('SELECT s.id FROM submissions s LEFT JOIN deals d ON d.submissionId = s.id WHERE d.id IS NULL ORDER BY s.rowid').all().map(r => r.id);
  const missingNotificationIds = sql('SELECT s.id FROM submissions s JOIN deals d ON d.submissionId = s.id LEFT JOIN notifications n ON n.submissionId = s.id WHERE n.id IS NULL ORDER BY s.rowid').all().map(r => r.id);
  const matchedDeals = totalSubmissions - missingIds.length;
  const deliveredNotifications = matchedDeals - missingNotificationIds.length;
  return {
    totalSubmissions,
    matchedDeals,
    missingIds,
    deliveredNotifications,
    missingNotificationIds,
    totalMissing: missingIds.length + missingNotificationIds.length
  };
}

function state() {
  return {
    online: online(),
    telegramOnline: telegramOnline(),
    autoRetry: autoRetry(),
    people,
    services,
    channels,
    submissions: sql('SELECT * FROM submissions ORDER BY rowid').all(),
    contacts: sql('SELECT * FROM contacts ORDER BY id').all(),
    deals: sql('SELECT * FROM deals ORDER BY id').all(),
    notifications: sql('SELECT * FROM notifications ORDER BY id DESC').all(),
    reconciliation: reconciliation(),
    events: sql('SELECT * FROM events ORDER BY id DESC LIMIT 60').all()
  };
}

// Stage 1 + 2: Full CRM + Telegram delivery via real n8n workflow.
// Store before dispatch; reconcile final status strictly from committed CRM & notification records.
async function deliver(id) {
  const row = submission(id);
  if (!row || inFlight.has(id) || row.status === 'processing' || row.alertStatus === 'processing') return;
  inFlight.add(id);
  const previousDeal = deal(id);
  const previousNote = notification(id);
  try {
    sql("UPDATE submissions SET status='processing', attempts=attempts+1 WHERE id=?").run(id);
    let result;
    try {
      const response = await fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...row,
          mode: 'full',
          submissionId: id,
          idempotencyKey: idempotencyKeyFor(id)
        }),
        signal: AbortSignal.timeout(9500)
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      result = await response.json();
    } catch (error) {
      console.warn('Webhook', id, error.message);
    }

    const fresh = submission(id);
    if (!fresh) return; // Demo was reset in flight.
    const savedDeal = deal(id);
    const savedNote = notification(id);

    if (savedDeal && savedNote) {
      const nextAlertAttempts = previousNote ? fresh.alertAttempts : fresh.alertAttempts + 1;
      sql("UPDATE submissions SET status='sent', due=0, alertStatus='sent', alertDue=0, alertError='', alertAttempts=? WHERE id=?")
        .run(nextAlertAttempts, id);
      if (!previousDeal && !previousNote) {
        log('Заявка ' + id + ' → сделка №' + savedDeal.id + ' · ' + row.name + ' · алерт в Telegram', 'ok');
      } else if (previousDeal && !previousNote) {
        log('Повтор ' + id + ' · сделка №' + savedDeal.id + ' уже есть · пропущенный алерт в Telegram доставлен', 'ok');
      } else if (result?.dealId === savedDeal.id) {
        log('Повтор ' + id + ' · сделка №' + savedDeal.id + ' уже есть. Дубль и алерт не созданы.', 'ok');
      } else {
        log('Повтор ' + id + ' не подтверждён. Сделка №' + savedDeal.id + ' и алерт сохранены.', 'warn');
      }
    } else if (savedDeal && !savedNote) {
      const delayMs = backoffMs(fresh.alertAttempts);
      const delaySec = Math.max(1, Math.round(delayMs / 1000));
      const reason = result?.reason || (!telegramOnline() ? 'telegram_offline' : 'telegram_error');
      sql("UPDATE submissions SET status='partial', due=0, alertStatus='queued', alertAttempts=alertAttempts+1, alertDue=?, alertError=? WHERE id=?")
        .run(Date.now() + delayMs, reason, id);
      const cause = reason === 'telegram_offline'
        ? 'Telegram недоступен (503)'
        : reason === 'offline'
          ? 'CRM недоступна при полном повторе (алерт можно дослать отдельно)'
          : 'Нет подтверждения от Telegram';
      const nextAction = autoRetry()
        ? 'Повтор алерта через ' + delaySec + ' с.'
        : 'Автоповтор на паузе - дошлите алерт вручную или сверкой.';
      if (!previousDeal) {
        log('Заявка ' + id + ' → сделка №' + savedDeal.id + ' сохранена, но ' + cause + '. ' + nextAction, 'warn');
      } else {
        log('Повтор ' + id + ' · сделка №' + savedDeal.id + ' сохранена, но ' + cause + '. ' + nextAction, 'warn');
      }
    } else {
      const delayMs = backoffMs(row.attempts);
      const delaySec = Math.max(1, Math.round(delayMs / 1000));
      sql("UPDATE submissions SET status='queued', due=?, alertStatus='pending', alertDue=0 WHERE id=?")
        .run(Date.now() + delayMs, id);
      const cause = result?.reason === 'offline' ? 'CRM недоступна' : 'Нет подтверждения от n8n или CRM';
      const nextAction = autoRetry()
        ? 'Автоповтор через ' + delaySec + ' с.'
        : 'Автоповтор на паузе - дошлите сверкой.';
      log(id + ' · ' + cause + '. ' + nextAction, 'warn');
    }
  } finally {
    inFlight.delete(id);
  }
}

// Stage 2 independent delivery: retries ONLY Telegram via n8n (mode: 'telegram') without touching CRM.
async function deliverAlert(id) {
  const row = submission(id);
  const savedDeal = deal(id);
  if (!row || !savedDeal || inFlight.has(id) || row.status === 'processing' || row.alertStatus === 'processing') return;
  inFlight.add(id);
  const previousNote = notification(id);
  try {
    sql("UPDATE submissions SET alertStatus='processing', alertAttempts=alertAttempts+1 WHERE id=?").run(id);
    let result;
    try {
      const response = await fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...row,
          mode: 'telegram',
          submissionId: id,
          dealId: savedDeal.id,
          contactId: savedDeal.contactId,
          idempotencyKey: idempotencyKeyFor(id)
        }),
        signal: AbortSignal.timeout(9500)
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      result = await response.json();
    } catch (error) {
      console.warn('TelegramWebhook', id, error.message);
    }

    const fresh = submission(id);
    if (!fresh) return; // Demo was reset in flight.
    const savedNote = notification(id);

    if (savedNote) {
      sql("UPDATE submissions SET status='sent', alertStatus='sent', alertDue=0, alertError='' WHERE id=?").run(id);
      if (!previousNote) {
        log('Алерт ' + id + ' → сделка №' + savedDeal.id + ' доставлен в Telegram без повторного обращения к CRM', 'ok');
      } else {
        log('Повтор алерта ' + id + ' · уведомление по сделке №' + savedDeal.id + ' уже есть. Дубль не создан.', 'ok');
      }
    } else {
      const delayMs = backoffMs(row.alertAttempts);
      const delaySec = Math.max(1, Math.round(delayMs / 1000));
      const reason = result?.reason || (!telegramOnline() ? 'telegram_offline' : 'telegram_error');
      sql("UPDATE submissions SET status='partial', alertStatus='queued', alertDue=?, alertError=? WHERE id=?")
        .run(Date.now() + delayMs, reason, id);
      const cause = reason === 'telegram_offline'
        ? 'Telegram недоступен (503)'
        : reason === 'offline'
          ? 'CRM недоступна при полном повторе (алерт можно дослать отдельно)'
          : 'Нет подтверждения от Telegram';
      const nextAction = autoRetry()
        ? 'Автоповтор алерта через ' + delaySec + ' с.'
        : 'Автоповтор на паузе - повторите алерт вручную или сверкой.';
      log('Алерт ' + id + ' (сделка №' + savedDeal.id + ') · ' + cause + '. ' + nextAction, 'warn');
    }
  } finally {
    inFlight.delete(id);
  }
}

let draining = false;
const drainTimer = setInterval(async () => {
  if (draining || !autoRetry()) return;
  draining = true;
  try {
    const now = Date.now();
    const nextCrm = sql("SELECT id FROM submissions WHERE status='queued' AND due<=? ORDER BY due,rowid LIMIT 1").get(now);
    if (nextCrm) await deliver(nextCrm.id);
    const nextAlert = sql("SELECT id FROM submissions WHERE status='partial' AND alertStatus='queued' AND alertDue<=? ORDER BY alertDue,rowid LIMIT 1").get(now);
    if (nextAlert) await deliverAlert(nextAlert.id);
  } finally {
    draining = false;
  }
}, DRAIN_INTERVAL_MS);

function send(res, code, data, type = 'application/json; charset=utf-8') {
  res.writeHead(code, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
  });
  res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
}

function requireValid(ok) {
  if (!ok) throw new Error('invalid');
}

async function body(req) {
  requireValid(req.method === 'POST' && req.headers['content-type']?.startsWith('application/json'));
  let data = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    data += chunk;
    requireValid(data.length < 4096);
  }
  const parsed = JSON.parse(data);
  requireValid(parsed && typeof parsed === 'object');
  return parsed;
}

// Only n8n can reach these endpoints over the private Compose network.
const internalServer = createServer(async (req, res) => {
  try {
    const b = await body(req);
    const row = submission(b.submissionId);
    if (req.url === '/telegram') {
      const savedDeal = deal(b.submissionId);
      const expectedKey = idempotencyKeyFor(b.submissionId);
      const key = typeof b.idempotencyKey === 'string' && b.idempotencyKey ? b.idempotencyKey : expectedKey;
      requireValid(row && savedDeal && savedDeal.id === b.dealId && savedDeal.contactId === b.contactId && key === expectedKey);

      const existingNote = notification(row.id);
      if (existingNote) {
        return send(res, 200, {
          ok: true,
          dealId: savedDeal.id,
          submissionId: row.id,
          contactId: savedDeal.contactId,
          idempotencyKey: existingNote.idempotencyKey || expectedKey,
          created: false,
          notified: false,
          alreadyNotified: true,
          notificationId: existingNote.id
        });
      }

      if (!telegramOnline()) {
        return send(res, 503, {
          ok: false,
          reason: 'telegram_offline',
          dealId: savedDeal.id,
          submissionId: row.id,
          contactId: savedDeal.contactId,
          idempotencyKey: expectedKey,
          notified: false
        });
      }

      const normalizedPhone = row.phone.replace(/\D/g, '');
      const text = [
        `Новая сделка №${savedDeal.id} · ${row.service}`,
        `Клиент: ${row.name} (+${normalizedPhone})`,
        `Канал: ${channels[row.channel]?.label || row.channel} · ${row.source} (${row.utm})`,
        `Точка входа: ${row.entry}`,
        `Заявка: ${row.id}`
      ].join('\n');
      const inserted = sql(`INSERT INTO notifications(dealId,submissionId,idempotencyKey,contactId,time,text)
        VALUES(?,?,?,?,?,?) ON CONFLICT(submissionId) DO NOTHING`)
        .run(savedDeal.id, row.id, expectedKey, savedDeal.contactId, Date.now(), text);
      const savedNote = notification(row.id);
      return send(res, 200, {
        ok: true,
        dealId: savedDeal.id,
        submissionId: row.id,
        contactId: savedDeal.contactId,
        idempotencyKey: savedNote.idempotencyKey || expectedKey,
        created: true,
        notified: !!inserted.changes,
        alreadyNotified: !inserted.changes,
        notificationId: savedNote.id
      });
    }

    if (!online()) return send(res, 503, { reason: 'offline' });
    requireValid(row && b.phone === row.phone.replace(/\D/g, '') && row.name === b.name);
    if (req.url === '/contacts') {
      sql('INSERT OR IGNORE INTO contacts(name,phone) VALUES(?,?)').run(b.name, b.phone);
      return send(res, 200, { contactId: sql('SELECT id FROM contacts WHERE phone=?').get(b.phone).id });
    }
    requireValid(req.url === '/deals' && b.channel === row.channel && b.entry === row.entry && b.service === row.service && b.source === row.source && b.utm === row.utm);
    requireValid(sql('SELECT id FROM contacts WHERE phone=?').get(b.phone)?.id === b.contactId);
    const inserted = sql(`INSERT INTO deals(submissionId,contactId,service,channel,source,utm,entry)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(submissionId) DO NOTHING`)
      .run(row.id, b.contactId, b.service, b.channel, b.source, b.utm, b.entry);
    const savedDeal = deal(row.id);
    const existingNote = notification(row.id);
    send(res, 200, {
      dealId: savedDeal.id,
      contactId: savedDeal.contactId,
      submissionId: row.id,
      idempotencyKey: idempotencyKeyFor(row.id),
      created: !!inserted.changes,
      needsNotification: !existingNote,
      alreadyNotified: !!existingNote,
      notificationId: existingNote?.id ?? null
    });
  } catch {
    send(res, 400, { reason: 'invalid' });
  }
}).listen(INTERNAL_PORT);

const files = {
  '/': ['index.html', 'text/html'],
  '/showcase.html': ['showcase.html', 'text/html'],
  '/showcase.css': ['showcase.css', 'text/css'],
  '/showcase.js': ['showcase.js', 'text/javascript'],
  '/audit.js': ['audit.js', 'text/javascript'],
  '/route.js': ['route.js', 'text/javascript'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
  '/icon.svg': ['icon.svg', 'image/svg+xml']
};

const uiServer = createServer(async (req, res) => {
  try {
    requireValid(ALLOWED_HOSTS.has(req.headers.host));
    const path = new URL(req.url, 'http://' + req.headers.host).pathname;
    if (req.method === 'GET') {
      if (path === '/api/state') return send(res, 200, state());
      if (path === '/favicon.ico') {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (!Object.hasOwn(files, path)) return send(res, 404, {});
      const [file, type] = files[path];
      return send(res, 200, readFileSync(join(PUBLIC_DIR, file)), type + '; charset=utf-8');
    }
    requireValid(!req.headers.origin || req.headers.origin === 'http://' + req.headers.host);
    const b = await body(req);
    if (path === '/api/submit') {
      const { person, service, source, channel = 'site', phoneFormat } = b;
      requireValid(channel === 'site' || channel === 'telegram');
      requireValid([person, service, source].every(i => Number.isInteger(i) && i >= 0 && i < 3));
      const pf = phoneFormat === undefined ? (channel === 'telegram' ? 1 : 0) : phoneFormat;
      requireValid(Number.isInteger(pf) && pf >= 0 && pf < 3);
      const id = randomUUID().slice(0, 8).toUpperCase();
      const name = people[person][0];
      const phone = people[person][1][pf];
      const src = channels[channel].sources[source];
      sql('INSERT INTO submissions(id,name,phone,service,channel,source,utm,entry) VALUES(?,?,?,?,?,?,?,?)')
        .run(id, name, phone, services[service], channel, src.source, src.utm, src.entry);
      log('Форма (' + channels[channel].label + ') · ' + name + ' · заявка ' + id);
      await deliver(id);
    } else if (path === '/api/replay') {
      requireValid(typeof b.id === 'string' && submission(b.id));
      await deliver(b.id);
    } else if (path === '/api/retry-alert') {
      requireValid(typeof b.id === 'string' && submission(b.id) && deal(b.id));
      await deliverAlert(b.id);
    } else if (path === '/api/crm') {
      requireValid(typeof b.online === 'boolean');
      sql('UPDATE settings SET online=?').run(+b.online);
      if (b.online) {
        if (autoRetry()) {
          sql("UPDATE submissions SET due=0 WHERE status='queued'").run();
          log('CRM снова доступна. Проверяем очередь.', 'ok');
        } else {
          log('CRM снова доступна. Автоповтор на паузе - проверьте сверку.', 'warn');
        }
      } else {
        log('Имитируем сбой CRM · HTTP 503', 'warn');
      }
    } else if (path === '/api/telegram') {
      requireValid(typeof b.online === 'boolean');
      sql('UPDATE settings SET telegramOnline=?').run(+b.online);
      if (b.online) {
        if (autoRetry()) {
          sql("UPDATE submissions SET alertDue=0 WHERE alertStatus='queued'").run();
          log('Telegram снова доступен. Проверяем очередь алертов.', 'ok');
        } else {
          log('Telegram снова доступен. Автоповтор на паузе - дошлите алерты вручную или сверкой.', 'warn');
        }
      } else {
        log('Имитируем сбой Telegram · HTTP 503', 'warn');
      }
    } else if (path === '/api/autoretry') {
      requireValid(typeof b.enabled === 'boolean');
      sql('UPDATE settings SET autoRetry=?').run(+b.enabled);
      if (b.enabled) {
        if (online()) sql("UPDATE submissions SET due=0 WHERE status='queued'").run();
        if (telegramOnline()) sql("UPDATE submissions SET alertDue=0 WHERE alertStatus='queued'").run();
      }
      log(b.enabled ? 'Автоповтор очереди включён.' : 'Автоповтор очереди поставлен на паузу.', b.enabled ? 'ok' : 'warn');
    } else if (path === '/api/reconcile') {
      const missingDeals = sql("SELECT s.id FROM submissions s LEFT JOIN deals d ON d.submissionId = s.id WHERE d.id IS NULL AND s.status != 'processing' ORDER BY s.rowid").all();
      const missingAlerts = sql("SELECT s.id FROM submissions s JOIN deals d ON d.submissionId = s.id LEFT JOIN notifications n ON n.submissionId = s.id WHERE n.id IS NULL AND s.status != 'processing' AND s.alertStatus != 'processing' ORDER BY s.rowid").all();
      if (missingDeals.length === 0 && missingAlerts.length === 0) {
        log('Сверка: расхождений нет, все заявки подтверждены сделками и алертами в Telegram.', 'ok');
      } else {
        for (const r of missingDeals) await deliver(r.id);
        for (const r of missingAlerts) await deliverAlert(r.id);
        const remaining = reconciliation();
        const processed = missingDeals.length + missingAlerts.length;
        if (remaining.totalMissing === 0) {
          log('Сверка: дослано ' + processed + ', расхождений по CRM и Telegram нет.', 'ok');
        } else {
          const parts = [];
          if (remaining.missingIds.length) parts.push('без сделки: ' + remaining.missingIds.length);
          if (remaining.missingNotificationIds.length) parts.push('без алерта: ' + remaining.missingNotificationIds.length);
          log('Сверка: обработано ' + processed + ', осталось (' + parts.join(', ') + ').', 'warn');
        }
      }
    } else if (path === '/api/reset') {
      db.exec('BEGIN; DELETE FROM notifications; DELETE FROM deals; DELETE FROM contacts; DELETE FROM submissions; DELETE FROM events; UPDATE settings SET online=1, telegramOnline=1, autoRetry=1; COMMIT;');
    } else {
      return send(res, 404, {});
    }
    send(res, 200, state());
  } catch (error) {
    if (error.message !== 'invalid') console.warn(error.message);
    send(res, 400, { error: 'Запрос не обработан' });
  }
}).listen(UI_PORT);

function shutdown() {
  clearInterval(drainTimer);
  uiServer.close();
  internalServer.close();
  try { db.close(); } catch {}
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
