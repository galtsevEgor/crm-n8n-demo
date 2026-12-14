import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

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
const db = new DatabaseSync('/data/demo.sqlite');
db.exec(`
  CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, online INTEGER, autoRetry INTEGER DEFAULT 1);
  CREATE TABLE IF NOT EXISTS submissions (
    id TEXT PRIMARY KEY, name TEXT, phone TEXT, service TEXT,
    channel TEXT DEFAULT 'site', source TEXT, utm TEXT, entry TEXT DEFAULT '/zamer',
    status TEXT DEFAULT 'queued', attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY, name TEXT, phone TEXT UNIQUE);
  CREATE TABLE IF NOT EXISTS deals (
    id INTEGER PRIMARY KEY, submissionId TEXT UNIQUE REFERENCES submissions(id),
    contactId INTEGER REFERENCES contacts(id), service TEXT,
    channel TEXT DEFAULT 'site', source TEXT, utm TEXT, entry TEXT DEFAULT '/zamer');
  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY, dealId INTEGER UNIQUE REFERENCES deals(id),
    submissionId TEXT UNIQUE REFERENCES submissions(id),
    contactId INTEGER REFERENCES contacts(id), time INTEGER, text TEXT);
  CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, time INTEGER, message TEXT, kind TEXT);
`);
const sql = query => db.prepare(query);
function ensureColumns(table, columns) {
  const existing = new Set(sql(`PRAGMA table_info(${table})`).all().map(c => c.name));
  for (const [name, def] of columns) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  }
}
ensureColumns('settings', [['autoRetry', 'INTEGER DEFAULT 1']]);
ensureColumns('submissions', [['channel', "TEXT DEFAULT 'site'"], ['entry', "TEXT DEFAULT '/zamer'"]]);
ensureColumns('deals', [['channel', "TEXT DEFAULT 'site'"], ['entry', "TEXT DEFAULT '/zamer'"]]);
db.exec(`
  INSERT OR IGNORE INTO settings(id, online, autoRetry) VALUES(1, 1, 1);
  UPDATE settings SET autoRetry=1 WHERE autoRetry IS NULL;
  UPDATE submissions SET status='queued', due=0 WHERE status='processing';
`);
const online = () => !!sql('SELECT online FROM settings').get().online;
const autoRetry = () => !!sql('SELECT autoRetry FROM settings').get().autoRetry;
const submission = id => sql('SELECT * FROM submissions WHERE id=?').get(id);
const deal = id => sql('SELECT * FROM deals WHERE submissionId=?').get(id);
const notification = id => sql('SELECT * FROM notifications WHERE submissionId=?').get(id);
function log(message, kind = 'normal') {
  sql('INSERT INTO events(time,message,kind) VALUES(?,?,?)').run(Date.now(), message, kind);
}
function reconciliation() {
  const totalSubmissions = sql('SELECT COUNT(*) AS cnt FROM submissions').get().cnt;
  const missingIds = sql('SELECT s.id FROM submissions s LEFT JOIN deals d ON d.submissionId = s.id WHERE d.id IS NULL ORDER BY s.rowid').all().map(r => r.id);
  return { totalSubmissions, matchedDeals: totalSubmissions - missingIds.length, missingIds };
}
function state() {
  return {
    online: online(), autoRetry: autoRetry(), people, services, channels,
    submissions: sql('SELECT * FROM submissions ORDER BY rowid').all(),
    contacts: sql('SELECT * FROM contacts ORDER BY id').all(),
    deals: sql('SELECT * FROM deals ORDER BY id').all(),
    notifications: sql('SELECT * FROM notifications ORDER BY id DESC').all(),
    reconciliation: reconciliation(),
    events: sql('SELECT * FROM events ORDER BY id DESC LIMIT 60').all()
  };
}

// Store before dispatch. Only a committed deal counts as a successful delivery.
async function deliver(id) {
  const row = submission(id);
  if (!row || row.status === 'processing') return;
  const previous = deal(id);
  sql("UPDATE submissions SET status='processing', attempts=attempts+1 WHERE id=?").run(id);
  let result;
  try {
    const response = await fetch('http://n8n:5678/webhook/crm-demo', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ ...row, submissionId:id }), signal:AbortSignal.timeout(9500)
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    result = await response.json();
  } catch (error) {
    console.warn('Webhook', id, error.message);
  }
  if (!submission(id)) return; // Demo was reset in flight.
  const saved = deal(id);
  if (saved) {
    sql("UPDATE submissions SET status='sent' WHERE id=?").run(id);
    if (!previous) log('Заявка ' + id + ' → сделка №' + saved.id + ' · ' + row.name + (result?.notified ? ' · алерт в Telegram' : ''), 'ok');
    else if (result?.dealId === saved.id) log('Повтор ' + id + ' · сделка №' + saved.id + ' уже есть. Дубль и алерт не созданы.', 'ok');
    else log('Повтор ' + id + ' не подтверждён. Сделка №' + saved.id + ' сохранена.', 'warn');
  } else {
    const delay = Math.min(30, 5 * 2 ** Math.min(row.attempts, 3));
    sql("UPDATE submissions SET status='queued', due=? WHERE id=?").run(Date.now()+delay*1000, id);
    const cause = result?.reason === 'offline' ? 'CRM недоступна' : 'Нет подтверждения от n8n или CRM';
    const nextAction = autoRetry() ? 'Автоповтор через ' + delay + ' с.' : 'Автоповтор на паузе - дошлите сверкой.';
    log(id + ' · ' + cause + '. ' + nextAction, 'warn');
  }
}
let draining = false;
setInterval(async () => {
  if (draining || !autoRetry()) return;
  draining = true;
  try {
    const next = sql("SELECT id FROM submissions WHERE status='queued' AND due<=? ORDER BY due,rowid LIMIT 1").get(Date.now());
    if (next) await deliver(next.id);
  } finally { draining = false; }
}, 700);

function send(res, code, data, type='application/json; charset=utf-8') {
  res.writeHead(code, {'Content-Type':type, 'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff', 'Content-Security-Policy':"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"});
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
createServer(async (req,res) => {
  try {
    const b = await body(req);
    const row = submission(b.submissionId);
    if (req.url === '/telegram') {
      const savedDeal = deal(b.submissionId);
      requireValid(row && savedDeal && savedDeal.id === b.dealId && savedDeal.contactId === b.contactId);
      const normalizedPhone = row.phone.replace(/\D/g, '');
      const text = [
        `Новая сделка №${savedDeal.id} · ${row.service}`,
        `Клиент: ${row.name} (+${normalizedPhone})`,
        `Канал: ${channels[row.channel]?.label || row.channel} · ${row.source} (${row.utm})`,
        `Точка входа: ${row.entry}`,
        `Заявка: ${row.id}`
      ].join('\n');
      const inserted = sql(`INSERT INTO notifications(dealId,submissionId,contactId,time,text)
        VALUES(?,?,?,?,?) ON CONFLICT(submissionId) DO NOTHING`).run(savedDeal.id, row.id, savedDeal.contactId, Date.now(), text);
      return send(res, 200, {
        dealId: savedDeal.id,
        created: true,
        notified: !!inserted.changes,
        notificationId: notification(row.id).id
      });
    }
    if (!online()) return send(res,503,{reason:'offline'});
    requireValid(row && b.phone === row.phone.replace(/\D/g,'') && row.name === b.name);
    if (req.url === '/contacts') {
      sql('INSERT OR IGNORE INTO contacts(name,phone) VALUES(?,?)').run(b.name,b.phone);
      return send(res,200,{contactId:sql('SELECT id FROM contacts WHERE phone=?').get(b.phone).id});
    }
    requireValid(req.url === '/deals' && b.channel === row.channel && b.entry === row.entry && b.service === row.service && b.source === row.source && b.utm === row.utm);
    requireValid(sql('SELECT id FROM contacts WHERE phone=?').get(b.phone)?.id === b.contactId);
    const inserted = sql(`INSERT INTO deals(submissionId,contactId,service,channel,source,utm,entry)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(submissionId) DO NOTHING`).run(row.id,b.contactId,b.service,b.channel,b.source,b.utm,b.entry);
    send(res,200,{dealId:deal(row.id).id, created:!!inserted.changes});
  } catch { send(res,400,{reason:'invalid'}); }
}).listen(8792);

const files = {'/':['index.html','text/html'], '/app.js':['app.js','text/javascript'], '/style.css':['style.css','text/css'], '/icon.svg':['icon.svg','image/svg+xml']};
createServer(async (req,res) => {
  try {
    requireValid(['localhost:8791','127.0.0.1:8791'].includes(req.headers.host));
    const path = new URL(req.url, 'http://' + req.headers.host).pathname;
    if (req.method === 'GET') {
      if (path === '/api/state') return send(res,200,state());
      if (path === '/favicon.ico') { res.writeHead(204, {'Cache-Control':'no-store'}); return res.end(); }
      if (!Object.hasOwn(files,path)) return send(res,404,{});
      const [file,type] = files[path];
      return send(res,200,readFileSync('/demo/'+file),type+'; charset=utf-8');
    }
    requireValid(!req.headers.origin || req.headers.origin === 'http://' + req.headers.host);
    const b = await body(req);
    if (path === '/api/submit') {
      const {person,service,source,channel = 'site',phoneFormat} = b;
      requireValid(channel === 'site' || channel === 'telegram');
      requireValid([person,service,source].every(i => Number.isInteger(i) && i>=0 && i<3));
      const pf = phoneFormat === undefined ? (channel === 'telegram' ? 1 : 0) : phoneFormat;
      requireValid(Number.isInteger(pf) && pf>=0 && pf<3);
      const id = randomUUID().slice(0,8).toUpperCase();
      const name = people[person][0];
      const phone = people[person][1][pf];
      const src = channels[channel].sources[source];
      sql('INSERT INTO submissions(id,name,phone,service,channel,source,utm,entry) VALUES(?,?,?,?,?,?,?,?)')
        .run(id,name,phone,services[service],channel,src.source,src.utm,src.entry);
      log('Форма (' + channels[channel].label + ') · ' + name + ' · заявка ' + id);
      await deliver(id);
    } else if (path === '/api/replay') {
      requireValid(typeof b.id === 'string' && submission(b.id));
      await deliver(b.id);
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
    } else if (path === '/api/autoretry') {
      requireValid(typeof b.enabled === 'boolean');
      sql('UPDATE settings SET autoRetry=?').run(+b.enabled);
      if (b.enabled && online()) sql("UPDATE submissions SET due=0 WHERE status='queued'").run();
      log(b.enabled ? 'Автоповтор очереди включён.' : 'Автоповтор очереди поставлен на паузу.', b.enabled ? 'ok' : 'warn');
    } else if (path === '/api/reconcile') {
      const missing = sql("SELECT s.id FROM submissions s LEFT JOIN deals d ON d.submissionId = s.id WHERE d.id IS NULL AND s.status != 'processing' ORDER BY s.rowid").all();
      if (missing.length === 0) {
        log('Сверка: расхождений нет, все заявки подтверждены сделками.', 'ok');
      } else {
        for (const r of missing) await deliver(r.id);
        const remaining = reconciliation().missingIds.length;
        log(remaining === 0 ? 'Сверка: дослано ' + missing.length + ', расхождений нет.' : 'Сверка: обработано ' + missing.length + ', осталось без сделки: ' + remaining + '.', remaining === 0 ? 'ok' : 'warn');
      }
    } else if (path === '/api/reset') {
      db.exec('BEGIN; DELETE FROM notifications; DELETE FROM deals; DELETE FROM contacts; DELETE FROM submissions; DELETE FROM events; UPDATE settings SET online=1, autoRetry=1; COMMIT;');
    } else return send(res,404,{});
    send(res,200,state());
  } catch (error) {
    if (error.message !== 'invalid') console.warn(error.message);
    send(res,400,{error:'Запрос не обработан'});
  }
}).listen(8791);
