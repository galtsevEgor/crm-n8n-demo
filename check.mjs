import assert from 'node:assert/strict';

const ORIGIN = 'http://127.0.0.1:8791';
const RECOVERY_TIMEOUT_MS = 25_000;
const POLL_INTERVAL_MS = 500;

function requireResetFlag() {
  if (!process.argv.includes('--reset-demo')) {
    console.error('Запуск отменён: добавьте флаг --reset-demo, так как проверка сбрасывает локальную демо-среду.');
    process.exit(2);
  }
}

async function request(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${ORIGIN}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(12_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `${method} ${path}: ожидался HTTP 200, получен ${response.status}: ${text}`);
  try {
    return JSON.parse(text);
  } catch {
    assert.fail(`${method} ${path}: ответ не является JSON: ${text}`);
  }
}

const state = () => request('/api/state');
const reset = () => request('/api/reset', { method: 'POST', body: {} });
const submit = (person, service, source = 0, channel = 'site', phoneFormat) => request('/api/submit', {
  method: 'POST',
  body: phoneFormat === undefined ? { person, service, source, channel } : { person, service, source, channel, phoneFormat },
});
const replay = (id) => request('/api/replay', { method: 'POST', body: { id } });
const setCrm = (online) => request('/api/crm', { method: 'POST', body: { online } });
const setAutoRetry = (enabled) => request('/api/autoretry', { method: 'POST', body: { enabled } });
const reconcile = () => request('/api/reconcile', { method: 'POST', body: {} });

function findSubmission(snapshot, id) {
  const item = snapshot.submissions.find((entry) => entry.id === id);
  assert.ok(item, `Не найдена заявка ${id}`);
  return item;
}

async function waitForRecovery(submissionId) {
  const deadline = Date.now() + RECOVERY_TIMEOUT_MS;
  let snapshot;
  while (Date.now() < deadline) {
    snapshot = await state();
    const submission = findSubmission(snapshot, submissionId);
    if (submission.status === 'sent') return snapshot;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  assert.fail(`Автовосстановление не завершилось за ${RECOVERY_TIMEOUT_MS / 1000} секунд; статус: ${snapshot && findSubmission(snapshot, submissionId).status}`);
}

async function main() {
  requireResetFlag();

  // 1) Сброс и проверка начального состояния
  await reset();
  const fresh = await state();
  assert.equal(fresh.contacts.length, 0, 'После сброса список контактов должен быть пуст');
  assert.equal(fresh.deals.length, 0, 'После сброса список сделок должен быть пуст');
  assert.equal(fresh.submissions.length, 0, 'После сброса список заявок должен быть пуст');
  assert.equal(fresh.notifications.length, 0, 'После сброса список уведомлений должен быть пуст');
  assert.equal(fresh.online, true, 'После сброса CRM должна быть включена');
  assert.equal(fresh.autoRetry, true, 'После сброса автоповтор должен быть включён');
  assert.equal(fresh.reconciliation.missingIds.length, 0, 'После сброса расхождений быть не должно');

  // 2) Заявка с сайта
  const firstResult = await submit(0, 0, 0, 'site', 0);
  const first = firstResult.submissions.at(-1);
  assert.ok(first, 'Первая заявка отсутствует в ответе');
  assert.equal(first.status, 'sent', 'Первая заявка должна быть отправлена');
  const firstDeal = firstResult.deals.find((deal) => deal.submissionId === first.id);
  assert.ok(firstDeal, 'Для первой заявки не создана сделка');
  assert.equal(firstResult.contacts.length, 1, 'Должен быть создан один контакт');
  assert.equal(firstResult.notifications.length, 1, 'Должно быть создано одно Telegram-уведомление');
  assert.equal(firstResult.notifications[0].dealId, firstDeal.id, 'Уведомление должно ссылаться на первую сделку');

  // 3) Повтор доставки без дубля сделки и уведомления
  const replayResult = await replay(first.id);
  assert.equal(replayResult.events[0].kind, 'ok', 'Повтор должен получить подтверждение от CRM');
  assert.equal(findSubmission(replayResult, first.id).attempts, 2, 'У первой заявки должно стать 2 попытки');
  assert.equal(replayResult.deals.length, 1, 'Повтор заявки не должен создавать вторую сделку');
  assert.equal(replayResult.notifications.length, 1, 'Повтор заявки не должен создавать второе уведомление');

  // 4) Заявка того же контакта из Telegram с другим форматом телефона
  const secondResult = await submit(0, 1, 1, 'telegram', 1);
  const second = secondResult.submissions.at(-1);
  assert.ok(second, 'Вторая заявка отсутствует в ответе');
  assert.equal(secondResult.contacts.length, 1, 'Повторное обращение с другим форматом телефона должно склеиться в существующий контакт');
  assert.equal(secondResult.deals.length, 2, 'Для второй заявки должна появиться вторая сделка');
  const secondDeal = secondResult.deals.find((deal) => deal.submissionId === second.id);
  assert.ok(secondDeal, 'Вторая сделка не найдена');
  assert.equal(secondDeal.channel, 'telegram', 'Канал второй сделки должен быть telegram');
  assert.equal(secondDeal.utm, '?start=ads_spring', 'UTM второй сделки должен соответствовать ?start=ads_spring');
  assert.equal(secondDeal.contactId, firstDeal.contactId, 'Обе сделки должны ссылаться на один контакт');
  assert.equal(secondResult.notifications.length, 2, 'Должно появиться второе Telegram-уведомление');

  // 5) Сверка без автоповтора
  await setAutoRetry(false);
  await setCrm(false);
  const thirdResult = await submit(1, 2, 0, 'site', 2);
  const third = thirdResult.submissions.at(-1);
  assert.ok(third, 'Третья заявка отсутствует в ответе');
  assert.equal(third.status, 'queued', 'При выключенной CRM заявка должна попасть в очередь');
  assert.ok(thirdResult.reconciliation.missingIds.includes(third.id), 'В сверке должен отображаться ID недостающей заявки');

  await setCrm(true);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const pausedState = await state();
  assert.equal(findSubmission(pausedState, third.id).status, 'queued', 'При автоповторе на паузе заявка должна оставаться в очереди');

  const reconciled = await reconcile();
  assert.equal(reconciled.deals.length, 3, 'После сверки должно быть 3 сделки');
  assert.equal(reconciled.notifications.length, 3, 'После сверки должно быть 3 уведомления');
  assert.equal(reconciled.reconciliation.missingIds.length, 0, 'После сверки расхождений остаться не должно');
  assert.equal(findSubmission(reconciled, first.id).attempts, 2, 'Сверка не должна повторно отправлять уже доставленную заявку');

  // 6) Автоповтор при сбое и восстановлении CRM
  await setAutoRetry(true);
  await setCrm(false);
  const fourthResult = await submit(2, 0, 2, 'telegram', 2);
  const fourth = fourthResult.submissions.at(-1);
  assert.ok(fourth, 'Четвёртая заявка отсутствует в ответе');
  assert.equal(fourth.status, 'queued', 'Заявка при сбое CRM должна попасть в очередь');

  await setCrm(true);
  const recovered = await waitForRecovery(fourth.id);
  assert.equal(findSubmission(recovered, fourth.id).status, 'sent', 'После восстановления CRM четвёртая заявка должна стать sent');
  assert.equal(recovered.deals.length, 4, 'После автовосстановления должно быть 4 сделки');
  assert.equal(recovered.notifications.length, 4, 'После автовосстановления должно быть 4 уведомления');

  // 7) Финальный сброс
  await reset();
  console.log('Успешно: сброс, два канала, склейка форматов телефона, повтор без дублей, ручная сверка и автоповтор проверены; демо снова сброшена.');
}

main().catch((error) => {
  console.error(`Проверка не пройдена: ${error.message}`);
  process.exitCode = 1;
});
