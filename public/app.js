const $ = id => document.getElementById(id);
let current, view = 'deals', channel = 'site', phoneFormat = 0, highlightedDealId = null, highlightTimer = null, busy = false, polling = false, revision = 0;
const tabs = document.querySelectorAll('nav button');
const channelButtons = document.querySelectorAll('.segmented [data-channel]');
const titles = { sent: 'Доставлена', queued: 'В очереди', processing: 'Отправка' };
const empty = {
  deals: ['Здесь появятся сделки', 'Отправьте заявку из формы. Для каждой новой заявки CRM создаст одну сделку.'],
  submissions: ['Заявок пока нет', 'Здесь можно сверить номер заявки, статус доставки и число попыток.'],
  notifications: ['Уведомлений пока нет', 'После создания новой сделки n8n отправит карточку в чат менеджера. При повторе заявки дубль не придёт.'],
  events: ['Журнал пуст', 'Здесь будут видны отправки, повторы и восстановление связи.']
};

function setText(id, text) { $(id).textContent = text; }

function node(tag, text = '', cls = '') {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== '') el.textContent = text;
  return el;
}

function pair(title, detail) {
  const box = node('div');
  box.append(node('b', title), node('span', detail, 'sub'));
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
  const { totalSubmissions, matchedDeals, missingIds } = s.reconciliation;
  const missing = missingIds.length;
  const bar = node('div', '', 'reconcile-bar');

  const summary = node(
    'span',
    missing === 0
      ? `Сверка: заявок ${totalSubmissions} · сделок ${matchedDeals} · расхождений нет`
      : `Сверка: заявок ${totalSubmissions} · сделок ${matchedDeals} · без сделки ${missing}`,
    missing > 0 ? 'reconcile-summary warn' : 'reconcile-summary'
  );

  const actions = node('div', '', 'reconcile-actions');

  const autoBtn = node('button', s.autoRetry ? 'Автоповтор вкл' : 'Автоповтор на паузе');
  autoBtn.id = 'autoretry';
  autoBtn.type = 'button';
  autoBtn.setAttribute('role', 'switch');
  autoBtn.setAttribute('aria-checked', String(s.autoRetry));
  autoBtn.disabled = busy || !current;
  autoBtn.onclick = () => update('autoretry', { enabled: !current.autoRetry });

  const recBtn = node('button', missing > 0 ? `Дослать пропавшие (${missing})` : 'Сверить', missing > 0 ? 'primary' : '');
  recBtn.id = 'reconcile';
  recBtn.type = 'button';
  recBtn.disabled = busy || !s.submissions.length;
  recBtn.onclick = () => update('reconcile', {});

  actions.append(autoBtn, recBtn);
  bar.append(summary, actions);
  return bar;
}

function renderRows(s) {
  const result = $('result');
  result.replaceChildren();
  for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.view === view));

  if (view === 'submissions') {
    result.append(renderReconcileBar(s));
    if (!s.submissions.length) {
      result.append(emptyBox(empty.submissions[0], empty.submissions[1]));
      return;
    }
    for (const item of [...s.submissions].reverse()) {
      const row = node('div', '', 'row');
      const chLabel = s.channels[item.channel]?.label || item.channel;
      row.append(
        pair(item.id + ' · ' + chLabel, item.name + ' · ' + item.phone),
        pair(item.service, 'Попыток · ' + item.attempts + ' · ' + item.utm),
        node('span', titles[item.status] || item.status, 'tag' + ({ queued: ' warn', processing: ' pending' }[item.status] || ''))
      );
      result.append(row);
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

  if (view === 'notifications') {
    for (const note of s.notifications) {
      const card = node('article', '', 'tg-card');
      const head = node('div', '', 'tg-head');
      head.append(
        node('b', 'Бот уведомлений · чат менеджеров'),
        node('time', new Date(note.time).toLocaleTimeString('ru-RU'), 'sub')
      );
      const body = node('p', note.text, 'tg-body');
      const jump = node('button', 'Открыть сделку №' + note.dealId, 'tg-link');
      jump.type = 'button';
      jump.onclick = () => {
        highlightedDealId = note.dealId;
        view = 'deals';
        renderRows(current);
        const target = $('result').querySelector(`[data-deal-id="${note.dealId}"]`);
        target?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        clearTimeout(highlightTimer);
        highlightTimer = setTimeout(() => {
          highlightedDealId = null;
          $('result').querySelector('.row.highlight')?.classList.remove('highlight');
        }, 2500);
      };
      card.append(head, body, jump);
      result.append(card);
    }
    return;
  }

  for (const item of [...s.deals].reverse()) {
    const row = node('div', '', item.id === highlightedDealId ? 'row highlight' : 'row');
    row.dataset.dealId = String(item.id);
    const contact = s.contacts.find(c => c.id === item.contactId);
    const chLabel = s.channels[item.channel]?.label || item.channel;
    row.append(
      pair('№' + item.id + ' · ' + item.service, 'Заявка ' + item.submissionId),
      pair(contact.name, 'Контакт №' + contact.id + ' · +' + contact.phone),
      pair(chLabel + ' · ' + item.source, item.entry + ' · ' + item.utm)
    );
    result.append(row);
  }
}

function controls() {
  for (const id of ['submit', 'power', 'reset', 'cyclePhone']) $(id).disabled = busy || !current;
  for (const btn of channelButtons) btn.disabled = busy || !current;
  if ($('autoretry')) $('autoretry').disabled = busy || !current;
  if ($('reconcile')) $('reconcile').disabled = busy || !current?.submissions.length;
  $('replay').disabled = busy || !current?.submissions.length || current.submissions.at(-1).status === 'processing';
  document.body.classList.toggle('busy', busy);
}

function render(s, forceRows = false) {
  if (!current) syncFormOptions(s);
  const pending = s.submissions.filter(item => item.status !== 'sent').length;
  const missing = s.reconciliation.missingIds.length;
  setText('received', 'Заявок · ' + s.submissions.length);
  setText('pending', 'В очереди · ' + pending);
  setText('saved', 'Сделок · ' + s.deals.length);
  setText('alerts', 'Алертов · ' + s.notifications.length);

  for (const tab of tabs) {
    if (tab.dataset.view === 'submissions') {
      tab.textContent = missing > 0 ? 'Заявки · !' + missing : 'Заявки';
    } else if (tab.dataset.view === 'notifications') {
      tab.textContent = s.notifications.length > 0 ? 'Telegram · ' + s.notifications.length : 'Telegram';
    }
  }

  $('power').setAttribute('aria-checked', String(s.online));
  $('power').querySelector('span').textContent = s.online ? 'CRM включена' : 'CRM выключена';
  const last = s.events[0];
  setText('feedback', last?.message || 'Отправьте пробную заявку или выключите CRM, чтобы проверить очередь.');
  $('feedback').classList.toggle('warn', !s.online || last?.kind === 'warn');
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
$('replay').onclick = () => update('replay', { id: current.submissions.at(-1).id });
for (const tab of tabs) {
  tab.onclick = () => {
    view = tab.dataset.view;
    if (current) renderRows(current);
  };
}

update();
setInterval(() => { if (!document.hidden) update(); }, 1500);
