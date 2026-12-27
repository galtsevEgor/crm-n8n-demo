const $ = id => document.getElementById(id);
let current, view = 'deals', channel = 'site', phoneFormat = 0, highlightedDealId = null, highlightTimer = null, busy = false, polling = false, revision = 0;
const tabs = document.querySelectorAll('nav button');
const channelButtons = document.querySelectorAll('.segmented [data-channel]');
const titles = { sent: 'Доставлена', partial: 'Сделка · алерт ждёт', queued: 'В очереди CRM', processing: 'Отправка' };
const alertTitles = { sent: 'Доставлен', queued: 'В очереди', processing: 'Отправка', pending: 'Ждёт сделку' };
const empty = {
  deals: ['Здесь появятся сделки', 'Отправьте заявку из формы. Для каждой новой заявки CRM создаст одну сделку.'],
  submissions: ['Заявок пока нет', 'Здесь можно сверить номер заявки, статус CRM/Telegram и число попыток.'],
  notifications: ['Уведомлений пока нет', 'После создания новой сделки n8n отправит карточку в чат менеджера. При повторе заявки дубль не придёт.'],
  events: ['Журнал пуст', 'Здесь будут видны отправки, повторы, сбои Telegram и восстановление связи.']
};

function setText(id, text) { $(id).textContent = text; }

function errorLabel(reason) {
  if (reason === 'telegram_offline') return 'Telegram 503';
  if (reason === 'offline') return 'CRM 503';
  return reason || 'ошибка доставки';
}

function node(tag, text = '', cls = '') {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== '') el.textContent = text;
  return el;
}

function pair(title, detail, detailCls = 'sub') {
  const box = node('div');
  box.append(node('b', title), node('span', detail, detailCls));
  return box;
}

function emptyBox(title, subtitle) {
  const box = node('div', '', 'empty');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 32 32');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M3 18 8 8h16l5 10v8H3zM3 18h8l2 3h6l2-3h8M12 5h8');
  svg.append(path);
  box.append(svg, node('b', title), node('p', subtitle, 'sub'));
  return box;
}

function retryAlertButton(submissionId, cls = 'mini-btn') {
  const btn = node('button', 'Повторить алерт', cls);
  btn.type = 'button';
  btn.dataset.retryAlert = submissionId;
  btn.disabled = busy || !current;
  btn.onclick = () => update('retry-alert', { id: submissionId });
  return btn;
}

function jumpToDealButton(dealId) {
  const jump = node('button', 'Открыть сделку №' + dealId, 'tg-link');
  jump.type = 'button';
  jump.onclick = () => {
    highlightedDealId = dealId;
    view = 'deals';
    renderRows(current);
    const target = $('result').querySelector(`[data-deal-id="${dealId}"]`);
    target?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => {
      highlightedDealId = null;
      $('result').querySelector('.row.highlight')?.classList.remove('highlight');
    }, 2500);
  };
  return jump;
}

function syncFormOptions(s) {
  if (!s) return;
  for (const btn of channelButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.channel === channel));
  }

  const personSel = $('person');
  const prevPerson = personSel.selectedIndex >= 0 ? personSel.selectedIndex : 0;
  personSel.replaceChildren(
    ...s.people.map(([name, phones], index) => new Option(name + ' · ' + phones[phoneFormat], index))
  );
  if (personSel.options.length) {
    personSel.selectedIndex = Math.min(prevPerson, personSel.options.length - 1);
  }

  const serviceSel = $('service');
  if (!serviceSel.options.length) {
    serviceSel.replaceChildren(...s.services.map((label, index) => new Option(label, index)));
  }

  const sourceSel = $('source');
  const prevSource = sourceSel.selectedIndex >= 0 ? sourceSel.selectedIndex : 0;
  const sources = s.channels[channel]?.sources || [];
  sourceSel.replaceChildren(
    ...sources.map((item, index) => {
      const label = channel === 'telegram' ? `${item.source} · ${item.utm}` : `${item.source} · ${item.entry}`;
      return new Option(label, index);
    })
  );
  if (sourceSel.options.length) {
    sourceSel.selectedIndex = Math.min(prevSource, sourceSel.options.length - 1);
  }

  setText('sourceLabel', channel === 'telegram' ? 'Источник · ?start=' : 'Источник и страница');
}

function renderReconcileBar(s) {
  const rec = s.reconciliation;
  const missingDeals = rec.missingIds.length;
  const missingAlerts = (rec.missingNotificationIds || []).length;
  const totalMissing = missingDeals + missingAlerts;
  const deliveredAlerts = rec.deliveredNotifications ?? s.notifications.length;
  const bar = node('div', '', 'reconcile-bar');

  const parts = [`Сверка: заявок ${rec.totalSubmissions}`, `сделок ${rec.matchedDeals}`, `алертов ${deliveredAlerts}`];
  if (totalMissing === 0) {
    parts.push('расхождений нет');
  } else {
    if (missingDeals > 0) parts.push(`без сделки ${missingDeals}`);
    if (missingAlerts > 0) parts.push(`без алерта ${missingAlerts}`);
  }
  const summary = node('span', parts.join(' · '), totalMissing > 0 ? 'reconcile-summary warn' : 'reconcile-summary');

  const actions = node('div', '', 'reconcile-actions');

  const autoBtn = node('button', s.autoRetry ? 'Автоповтор вкл' : 'Автоповтор на паузе');
  autoBtn.id = 'autoretry';
  autoBtn.type = 'button';
  autoBtn.setAttribute('role', 'switch');
  autoBtn.setAttribute('aria-checked', String(s.autoRetry));
  autoBtn.disabled = busy || !current;
  autoBtn.onclick = () => update('autoretry', { enabled: !current.autoRetry });

  const recBtn = node('button', totalMissing > 0 ? `Дослать пропавшие (${totalMissing})` : 'Сверить', totalMissing > 0 ? 'primary' : '');
  recBtn.id = 'reconcile';
  recBtn.type = 'button';
  recBtn.disabled = busy || !s.submissions.length;
  recBtn.onclick = () => update('reconcile', {});

  actions.append(autoBtn, recBtn);
  bar.append(summary, actions);
  return bar;
}

function renderAudit(s) {
  const report = auditDelivery(s);
  const panel = node('section', '', 'audit');
  const header = node('div', '', 'audit-row');
  header.append(pair('Расхождений · ' + report.exceptions.length, 'Сверяем по ID заявки, сделки и контакта.'));
  const csv = node('button', 'Скачать CSV', 'mini-btn');
  csv.disabled = !report.records.length;
  csv.onclick = () => {
    const file = new Blob([deliveryCsv(report)], {type: 'text/csv;charset=utf-8'});
    const link = node('a');
    link.href = URL.createObjectURL(file);
    link.download = 'delivery-audit.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  header.append(csv);
  panel.append(header);
  if (!report.records.length) {
    panel.append(emptyBox('Пока нет данных', 'Отправьте заявку с сайта или из Telegram.'));
    return panel;
  }
  const table = node('table');
  const head = table.createTHead().insertRow();
  for (const label of ['Источник', 'Заявки', 'Сделки', 'Доставлено']) head.append(node('th', label));
  const body = table.createTBody();
  for (const item of report.sources) {
    const row = body.insertRow();
    const channelLabel = s.channels[item.channel]?.label || item.channel;
    row.append(node('th', channelLabel + ' · ' + item.source));
    for (const value of [item.received, item.saved, item.delivered]) row.insertCell().textContent = value;
  }
  panel.append(table);
  if (!report.exceptions.length) panel.append(node('p', 'У каждой заявки одна сделка и одно связанное уведомление.'));
  const labels = {
    orphan: 'Нет исходной заявки', duplicate: 'Повторяющийся ID', mismatch: 'Ссылки на сделку или контакт расходятся',
    missing_deal: 'Нет сделки', missing_alert: 'Сделка есть, нет уведомления',
  };
  for (const item of report.exceptions) {
    const row = node('div', '', 'audit-row');
    row.append(pair(item.id + ' · ' + labels[item.status], item.source || 'Источник неизвестен'));
    if (item.retry) {
      const alert = item.retry === 'retry-alert';
      const online = alert ? s.telegramOnline : s.online;
      const button = node('button', online ? (alert ? 'Дослать в Telegram' : 'Повторить в CRM')
        : (alert ? 'Telegram выключен' : 'CRM выключена'), 'mini-btn');
      button.disabled = !online || busy;
      if (online) button.dataset.auditRetry = item.id;
      button.onclick = () => update(item.retry, {id: item.id});
      row.append(button);
    } else {
      row.append(node('span', item.status.startsWith('missing_') ? 'Идёт отправка' : 'Ручная проверка', 'sub'));
    }
    panel.append(row);
  }
  return panel;
}

function renderRows(s) {
  const result = $('result');
  result.replaceChildren();
  for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.view === view));

  if (view === 'audit') {
    result.append(renderAudit(s));
    return;
  }

  if (view === 'submissions') {
    result.append(renderReconcileBar(s));
    if (!s.submissions.length) {
      result.append(emptyBox(empty.submissions[0], empty.submissions[1]));
      return;
    }
    for (const item of [...s.submissions].reverse()) {
      const row = node('div', '', 'row');
      const chLabel = s.channels[item.channel]?.label || item.channel;
      const errSuffix = item.alertStatus !== 'sent' && item.alertError ? ' · ' + errorLabel(item.alertError) : '';
      const statusBox = node('div', '', 'row-status');
      const tagKind = item.status === 'processing' || item.alertStatus === 'processing'
        ? ' pending'
        : item.status === 'queued' || item.status === 'partial'
          ? ' warn'
          : '';
      statusBox.append(node('span', titles[item.status] || item.status, 'tag' + tagKind));
      if (item.status === 'partial' && item.alertStatus !== 'processing') {
        statusBox.append(retryAlertButton(item.id));
      }
      row.append(
        pair(item.id + ' · ' + chLabel, item.name + ' · ' + item.phone),
        pair(item.service, `CRM: ${item.attempts} · TG: ${item.alertAttempts ?? 0} · ${item.utm}${errSuffix}`),
        statusBox
      );
      result.append(row);
    }
    return;
  }

  if (view === 'notifications') {
    const missingAlertIds = s.reconciliation.missingNotificationIds || [];
    if (!s.notifications.length && !missingAlertIds.length) {
      result.append(emptyBox(empty.notifications[0], empty.notifications[1]));
      return;
    }
    for (const subId of [...missingAlertIds].reverse()) {
      const sub = s.submissions.find(x => x.id === subId);
      const savedDeal = s.deals.find(d => d.submissionId === subId);
      if (!sub || !savedDeal) continue;
      const card = node('article', '', 'tg-card pending');
      const head = node('div', '', 'tg-head');
      head.append(
        node('b', 'Ожидает доставки · сделка №' + savedDeal.id),
        node('span', alertTitles[sub.alertStatus] || sub.alertStatus, 'tag' + (sub.alertStatus === 'processing' ? ' pending' : ' warn'))
      );
      const detailLines = [
        `Заявка ${sub.id} · ${sub.name} · ${sub.service}`,
        `Попыток Telegram: ${sub.alertAttempts ?? 0}${sub.alertError ? ' · причина: ' + errorLabel(sub.alertError) : ''}`
      ].join('\n');
      const foot = node('div', '', 'tg-foot');
      const actions = node('div', '', 'tg-actions');
      if (sub.alertStatus !== 'processing') {
        actions.append(retryAlertButton(sub.id, 'tg-link primary'));
      }
      actions.append(jumpToDealButton(savedDeal.id));
      foot.append(actions, node('span', 'Ключ: tg:' + sub.id, 'tg-key'));
      card.append(head, node('p', detailLines, 'tg-body'), foot);
      result.append(card);
    }
    for (const note of s.notifications) {
      const card = node('article', '', 'tg-card');
      const head = node('div', '', 'tg-head');
      head.append(
        node('b', 'Бот уведомлений · чат менеджеров'),
        node('time', new Date(note.time).toLocaleTimeString('ru-RU'), 'sub')
      );
      const body = node('p', note.text, 'tg-body');
      const foot = node('div', '', 'tg-foot');
      foot.append(jumpToDealButton(note.dealId), node('span', 'Ключ: ' + (note.idempotencyKey || ('tg:' + note.submissionId)), 'tg-key'));
      card.append(head, body, foot);
      result.append(card);
    }
    return;
  }

  if (!s[view].length) {
    result.append(emptyBox(empty[view][0], empty[view][1]));
    return;
  }

  if (view === 'events') {
    for (const event of s.events) {
      const row = node('div', '', 'row event ' + event.kind);
      row.append(node('time', new Date(event.time).toLocaleTimeString('ru-RU'), 'sub'), node('span', event.message));
      result.append(row);
    }
    return;
  }

  const notifiedSubs = new Set(s.notifications.map(n => n.submissionId));
  const subById = new Map(s.submissions.map(sub => [sub.id, sub]));
  for (const item of [...s.deals].reverse()) {
    const row = node('div', '', item.id === highlightedDealId ? 'row highlight' : 'row');
    row.dataset.dealId = String(item.id);
    const contact = s.contacts.find(c => c.id === item.contactId);
    const chLabel = s.channels[item.channel]?.label || item.channel;
    const hasNote = notifiedSubs.has(item.submissionId);
    const sub = subById.get(item.submissionId);
    const rightCol = node('div', '', hasNote ? '' : 'row-status');
    if (hasNote) {
      rightCol.append(node('b', chLabel + ' · ' + item.source), node('span', item.entry + ' · ' + item.utm, 'sub'));
    } else {
      rightCol.append(node('span', 'Алерт в очереди', 'tag warn'));
      if (sub && sub.alertStatus !== 'processing') {
        rightCol.append(retryAlertButton(item.submissionId));
      }
    }
    row.append(
      pair('№' + item.id + ' · ' + item.service, 'Заявка ' + item.submissionId + (hasNote ? ' · Telegram ✓' : ' · Telegram ждёт'), hasNote ? 'sub' : 'sub warn'),
      pair(contact.name, 'Контакт №' + contact.id + ' · +' + contact.phone),
      rightCol
    );
    result.append(row);
  }
}

function controls() {
  for (const id of ['submit', 'power', 'tgPower', 'reset', 'cyclePhone']) $(id).disabled = busy || !current;
  for (const btn of channelButtons) btn.disabled = busy || !current;
  for (const btn of document.querySelectorAll('[data-retry-alert], [data-audit-retry]')) btn.disabled = busy || !current;
  if ($('autoretry')) $('autoretry').disabled = busy || !current;
  if ($('reconcile')) $('reconcile').disabled = busy || !current?.submissions.length;
  const lastSub = current?.submissions.at(-1);
  $('replay').disabled = busy || !lastSub || lastSub.status === 'processing' || lastSub.alertStatus === 'processing';
  document.body.classList.toggle('busy', busy);
}

function render(s, forceRows = false) {
  const showRoute = typeof window.deliveryScene === 'function' && typeof auditDelivery === 'function';
  $('route-canvas').hidden = $('track').parentElement.hidden = !showRoute;
  if (showRoute) window.deliveryScene(s);
  if (!current) syncFormOptions(s);
  const pending = s.submissions.filter(item => item.status !== 'sent').length;
  const missingDeals = s.reconciliation.missingIds.length;
  const missingAlerts = (s.reconciliation.missingNotificationIds || []).length;
  const totalMissing = missingDeals + missingAlerts;
  setText('received', 'Заявок · ' + s.submissions.length);
  setText('pending', 'В очереди · ' + pending);
  setText('saved', 'Сделок · ' + s.deals.length);
  setText('alerts', missingAlerts > 0 ? `Алертов · ${s.notifications.length} · ждут ${missingAlerts}` : 'Алертов · ' + s.notifications.length);

  for (const tab of tabs) {
    if (tab.dataset.view === 'submissions') {
      tab.textContent = totalMissing > 0 ? 'Заявки · !' + totalMissing : 'Заявки';
    } else if (tab.dataset.view === 'notifications') {
      if (missingAlerts > 0) tab.textContent = `Telegram · ${s.notifications.length} (!${missingAlerts})`;
      else tab.textContent = s.notifications.length > 0 ? 'Telegram · ' + s.notifications.length : 'Telegram';
    }
  }

  $('power').setAttribute('aria-checked', String(s.online));
  $('power').querySelector('span').textContent = s.online ? 'CRM включена' : 'CRM выключена';
  $('tgPower').setAttribute('aria-checked', String(s.telegramOnline));
  $('tgPower').querySelector('span').textContent = s.telegramOnline ? 'Telegram включён' : 'Telegram выключен';

  const last = s.events[0];
  setText('feedback', last?.message || 'Отправьте пробную заявку или выключите CRM/Telegram, чтобы проверить очередь.');
  $('feedback').classList.toggle('warn', !s.online || !s.telegramOnline || last?.kind === 'warn');
  if (forceRows || JSON.stringify(s) !== JSON.stringify(current)) renderRows(s);
  current = s;
  controls();
}

async function update(action = 'state', body = {}) {
  const mutating = action !== 'state';
  if (busy || (!mutating && polling)) return;
  if (mutating) {
    busy = true;
    controls();
    setText('feedback', 'Выполняем запрос…');
  } else polling = true;
  const token = ++revision;
  try {
    const response = await fetch('/api/' + action, {
      ...(mutating ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(action === 'reconcile' ? 25000 : 14000)
    });
    if (!response.ok) throw new Error();
    const state = await response.json();
    if (token === revision) {
      if (action === 'reset') {
        $('lead').reset();
        channel = 'site';
        phoneFormat = 0;
        highlightedDealId = null;
        view = 'deals';
        syncFormOptions(state);
        render(state, true);
      } else render(state);
    }
  } catch {
    if (token === revision) {
      setText('feedback', 'Нет ответа от стенда. Подождите, пока данные обновятся.');
      $('feedback').classList.add('warn');
    }
  } finally {
    if (mutating) busy = false;
    else polling = false;
    controls();
  }
}

for (const btn of channelButtons) {
  btn.onclick = () => {
    channel = btn.dataset.channel;
    phoneFormat = channel === 'telegram' ? 1 : 0;
    for (const b of channelButtons) b.setAttribute('aria-pressed', String(b === btn));
    if (current) syncFormOptions(current);
  };
}

$('cyclePhone').onclick = () => {
  phoneFormat = (phoneFormat + 1) % 3;
  if (current) syncFormOptions(current);
};

$('lead').onsubmit = event => {
  event.preventDefault();
  update('submit', {
    person: +$('person').value,
    service: +$('service').value,
    source: +$('source').value,
    channel,
    phoneFormat
  });
};

$('reset').onclick = () => {
  if (confirm('Удалить все тестовые заявки, контакты, сделки и журнал этого стенда?')) {
    update('reset');
  }
};

$('power').onclick = () => update('crm', { online: !current.online });
$('tgPower').onclick = () => update('telegram', { online: !current.telegramOnline });
$('replay').onclick = () => update('replay', { id: current.submissions.at(-1).id });
for (const tab of tabs) {
  tab.onclick = () => {
    view = tab.dataset.view;
    if (current) renderRows(current);
  };
}

update();
setInterval(() => { if (!document.hidden) update(); }, 1500);
