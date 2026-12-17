import assert from 'node:assert/strict';

const ORIGIN = process.env.DEMO_ORIGIN || 'http://127.0.0.1:8791';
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
const retryAlert = (id) => request('/api/retry-alert', { method: 'POST', body: { id } });
const setCrm = (online) => request('/api/crm', { method: 'POST', body: { online } });
const setTelegram = (online) => request('/api/telegram', { method: 'POST', body: { online } });
const setAutoRetry = (enabled) => request('/api/autoretry', { method: 'POST', body: { enabled } });
const reconcile = () => request('/api/reconcile', { method: 'POST', body: {} });

function findSubmission(snapshot, id) {
  const item = snapshot.submissions.find((entry) => entry.id === id);
  assert.ok(item, `Не найдена заявка ${id}`);
  return item;
}

async function waitForStatus(submissionId, expectedStatus = 'sent') {
  const deadline = Date.now() + RECOVERY_TIMEOUT_MS;
  let snapshot;
  while (Date.now() < deadline) {
    snapshot = await state();
    const submission = findSubmission(snapshot, submissionId);
    if (submission.status === expectedStatus && (expectedStatus !== 'sent' || submission.alertStatus === 'sent')) {
      return snapshot;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  const current = snapshot && findSubmission(snapshot, submissionId);
  assert.fail(`Ожидание статуса ${expectedStatus} не завершилось за ${RECOVERY_TIMEOUT_MS / 1000} с; текущее состояние: status=${current?.status}, alertStatus=${current?.alertStatus}`);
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
  assert.equal(fresh.telegramOnline, true, 'После сброса Telegram должен быть включён');
  assert.equal(fresh.autoRetry, true, 'После сброса автоповтор должен быть включён');
  assert.equal(fresh.reconciliation.missingIds.length, 0, 'После сброса расхождений по CRM быть не должно');
  assert.equal(fresh.reconciliation.missingNotificationIds.length, 0, 'После сброса расхождений по Telegram быть не должно');

  // 2) Заявка с сайта
  const firstResult = await submit(0, 0, 0, 'site', 0);
  const first = firstResult.submissions.at(-1);
  assert.ok(first, 'Первая заявка отсутствует в ответе');
  assert.equal(first.status, 'sent', 'Первая заявка должна быть отправлена');
  assert.equal(first.alertStatus, 'sent', 'Алерт первой заявки должен быть доставлен');
  const firstDeal = firstResult.deals.find((deal) => deal.submissionId === first.id);
  assert.ok(firstDeal, 'Для первой заявки не создана сделка');
  assert.equal(firstResult.contacts.length, 1, 'Должен быть создан один контакт');
  assert.equal(firstResult.notifications.length, 1, 'Должно быть создано одно Telegram-уведомление');
  assert.equal(firstResult.notifications[0].dealId, firstDeal.id, 'Уведомление должно ссылаться на первую сделку');
  assert.equal(firstResult.notifications[0].idempotencyKey, `tg:${first.id}`, 'Уведомление должно хранить ключ идемпотентности');

  // 3) Повтор доставки без дубля сделки и уведомления
  const replayResult = await replay(first.id);
  assert.equal(replayResult.events[0].kind, 'ok', 'Повтор должен получить подтверждение от CRM');
  assert.equal(findSubmission(replayResult, first.id).attempts, 2, 'У первой заявки должно стать 2 попытки');
  assert.equal(findSubmission(replayResult, first.id).alertAttempts, 1, 'Повтор не должен заново отправлять уже доставленный алерт');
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

  // 5) Умышленный частичный сбой: CRM успешна, Telegram 503 -> независимый досыл алерта при выключенной CRM без дублей
  await setAutoRetry(false);
  await setTelegram(false);
  const thirdResult = await submit(1, 0, 1, 'site', 0);
  const third = thirdResult.submissions.at(-1);
  assert.ok(third, 'Третья заявка отсутствует в ответе');
  assert.equal(thirdResult.deals.length, 3, 'При сбое Telegram сделка в CRM должна сохраниться');
  assert.equal(thirdResult.notifications.length, 2, 'При сбое Telegram уведомление не должно считаться доставленным');
  assert.equal(third.status, 'partial', 'Статус заявки при сбое Telegram должен быть partial');
  assert.equal(third.alertStatus, 'queued', 'Статус алерта должен быть queued');
  assert.equal(third.alertAttempts, 1, 'Должна зафиксироваться 1 попытка доставки алерта');
  assert.equal(third.alertError, 'telegram_offline', 'Причина сбоя алерта должна сохраняться как telegram_offline');
  assert.equal(thirdResult.reconciliation.missingIds.length, 0, 'По CRM расхождений быть не должно');
  assert.ok(thirdResult.reconciliation.missingNotificationIds.includes(third.id), 'В сверке должен отображаться недостающий Telegram-алерт');

  // Выключаем CRM и включаем Telegram — независимый досыл алерта обязан сработать без CRM!
  await setCrm(false);
  await setTelegram(true);
  const retriedAlert = await retryAlert(third.id);
  const thirdAfterRetry = findSubmission(retriedAlert, third.id);
  assert.equal(thirdAfterRetry.status, 'sent', 'После независимого повтора алерта заявка должна стать sent');
  assert.equal(thirdAfterRetry.alertStatus, 'sent', 'Статус алерта должен стать sent');
  assert.equal(thirdAfterRetry.alertAttempts, 2, 'Число попыток Telegram должно увеличиться до 2');
  assert.equal(thirdAfterRetry.alertError, '', 'Ошибка алерта должна очиститься после доставки');
  assert.equal(retriedAlert.deals.length, 3, 'Независимый повтор алерта не должен создавать дубль сделки');
  assert.equal(retriedAlert.notifications.length, 3, 'Уведомление должно быть доставлено ровно один раз');
  assert.equal(retriedAlert.reconciliation.missingNotificationIds.length, 0, 'Расхождений по Telegram не должно остаться');
  const thirdNoteId = retriedAlert.notifications.find((n) => n.submissionId === third.id)?.id;
  assert.ok(thirdNoteId, 'Должна сохраниться запись уведомления для третьей заявки');

  // Повторный вызов retry-alert и полный replay не создают дубликатов
  const duplicateAlertRetry = await retryAlert(third.id);
  assert.equal(duplicateAlertRetry.notifications.length, 3, 'Повторный retry-alert не должен создавать дубль уведомления');
  assert.equal(duplicateAlertRetry.notifications.find((n) => n.submissionId === third.id)?.id, thirdNoteId, 'ID уведомления должен остаться неизменным');
  await setCrm(true);
  const duplicateFullReplay = await replay(third.id);
  assert.equal(duplicateFullReplay.deals.length, 3, 'Полный replay не должен создавать дубль сделки');
  assert.equal(duplicateFullReplay.notifications.length, 3, 'Полный replay не должен создавать дубль уведомления');

  // 6) Ручная сверка без автоповтора для обоих типов расхождений (без алерта + без сделки)
  await setTelegram(false);
  const fourthResult = await submit(1, 2, 0, 'site', 2);
  const fourth = fourthResult.submissions.at(-1);
  assert.equal(fourth.status, 'partial', 'Четвёртая заявка при сбое Telegram должна быть partial');
  assert.equal(fourthResult.deals.length, 4, 'Для четвёртой заявки сделка должна быть создана');

  await setCrm(false);
  const fifthResult = await submit(2, 1, 0, 'telegram', 1);
  const fifth = fifthResult.submissions.at(-1);
  assert.equal(fifth.status, 'queued', 'Пятая заявка при выключенной CRM должна попасть в очередь');
  assert.ok(fifthResult.reconciliation.missingIds.includes(fifth.id), 'В сверке должен отображаться ID недостающей сделки');
  assert.ok(fifthResult.reconciliation.missingNotificationIds.includes(fourth.id), 'В сверке должен отображаться ID недостающего алерта');

  await setCrm(true);
  await setTelegram(true);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const pausedState = await state();
  assert.equal(findSubmission(pausedState, fourth.id).status, 'partial', 'При автоповторе на паузе частичная заявка должна ждать сверку');
  assert.equal(findSubmission(pausedState, fifth.id).status, 'queued', 'При автоповторе на паузе заявка без сделки должна оставаться в очереди');

  const reconciled = await reconcile();
  assert.equal(reconciled.deals.length, 5, 'После сверки должно быть 5 сделок');
  assert.equal(reconciled.notifications.length, 5, 'После сверки должно быть 5 уведомлений');
  assert.equal(reconciled.reconciliation.missingIds.length, 0, 'После сверки не должно остаться пропавших сделок');
  assert.equal(reconciled.reconciliation.missingNotificationIds.length, 0, 'После сверки не должно остаться пропавших алертов');
  assert.equal(findSubmission(reconciled, first.id).attempts, 2, 'Сверка не должна повторно отправлять уже доставленную заявку');

  // 7) Автоповтор при сбое CRM и при частичном сбое Telegram
  await setAutoRetry(true);
  await setCrm(false);
  const sixthResult = await submit(2, 0, 2, 'telegram', 2);
  const sixth = sixthResult.submissions.at(-1);
  assert.equal(sixth.status, 'queued', 'Заявка при сбое CRM должна попасть в очередь');

  await setCrm(true);
  const recoveredCrm = await waitForStatus(sixth.id, 'sent');
  assert.equal(recoveredCrm.deals.length, 6, 'После автовосстановления CRM должно быть 6 сделок');
  assert.equal(recoveredCrm.notifications.length, 6, 'После автовосстановления CRM должно быть 6 уведомлений');

  await setTelegram(false);
  const seventhResult = await submit(0, 2, 2, 'site', 2);
  const seventh = seventhResult.submissions.at(-1);
  assert.equal(seventh.status, 'partial', 'При сбое Telegram седьмая заявка должна стать partial');
  assert.equal(seventhResult.deals.length, 7, 'Сделка для седьмой заявки должна создаться сразу');
  assert.equal(seventhResult.notifications.length, 6, 'Уведомление для седьмой заявки ещё не должно быть доставлено');

  await setTelegram(true);
  const recoveredTg = await waitForStatus(seventh.id, 'sent');
  assert.equal(recoveredTg.deals.length, 7, 'Автоповтор Telegram не должен создавать дубль сделки');
  assert.equal(recoveredTg.notifications.length, 7, 'После автовосстановления Telegram должно быть 7 уведомлений');

  // 8) Финальный сброс
  await reset();
  console.log('Успешно: сброс, два канала, склейка контакта, повтор без дублей, частичный сбой Telegram + независимый досыл при оффлайн-CRM, сверка и автоповтор обеих очередей проверены; демо сброшена.');
}

main().catch((error) => {
  console.error(`Проверка не пройдена: ${error.message}`);
  process.exitCode = 1;
});
