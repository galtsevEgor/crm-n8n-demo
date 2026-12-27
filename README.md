<div align="center">

# Маршрут заявки (CRM + n8n + Telegram)

**Локальный демонстрационный стенд приёма заявок в CRM без дублей и потерь на настоящем n8n, Node.js, SQLite и Docker Compose**

[![CI](https://github.com/galtsevEgor/crm-n8n-demo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/galtsevEgor/crm-n8n-demo/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-194C3F?style=flat-square)](LICENSE)
![n8n](https://img.shields.io/badge/n8n-Workflow%20(14%20nodes)-194C3F?style=flat-square)
![Node.js 22](https://img.shields.io/badge/Node.js-22%20(node:sqlite)-181715?style=flat-square&logo=nodedotjs&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-Outbox%20%26%20CRM-181715?style=flat-square&logo=sqlite&logoColor=white)
![Telegram](https://img.shields.io/badge/Telegram-Independent%20Retry-181715?style=flat-square&logo=telegram&logoColor=white)
![Docker Compose](https://img.shields.io/badge/Docker%20Compose-Private%20Network-181715?style=flat-square&logo=docker&logoColor=white)
![E2E Check](https://img.shields.io/badge/E2E-check.mjs%20%2B%20Restart%20Suite-194C3F?style=flat-square)

</div>

**[Открыть интерактивную модель в браузере](https://galtsevegor.github.io/galtsevEgor/demos/crm/index.html)** · [Портфолио](https://galtsevegor.github.io/galtsevEgor/?case=crm-n8n)

<p align="center">
  <img src="assets/06-live-3d-delivery-route.png" alt="Живой 3D-маршрут заявки с закреплением ID через n8n, учебную CRM и Telegram" width="100%" />
</p>

> **Позиционирование проекта:** локальная реконструкция архитектуры для портфолио Егора Гальцева. Настоящий контейнер `n8n` обрабатывает вымышленные заявки (`+1 (202) 555-01xx`, учебные имена), а форма сайта, CRM и модель Telegram реализованы в изолированном Node.js-приложении. Здесь нет кода реального заказчика, токенов доступа, живых клиентов или статистики коммерческого проекта.

---

**Маршрут заявки и автономная сцена.** Отправьте заявку и выберите её номер над 3D-схемой. Выбор сохраняется при обновлении очереди. Подсветка опирается на найденную сделку и связанное с ней уведомление. Выключите Telegram, отправьте ещё одну заявку и включите Telegram снова, чтобы увидеть повторную доставку. Для быстрого ознакомления без запуска очереди доступна автономная 3D-сцена `/showcase.html`.

## Галерея стенда

<table>
  <tr>
    <td colspan="2" valign="top">
      <a href="assets/01-deals-merged-contact.png">
        <img src="assets/01-deals-merged-contact.png" alt="Две сделки с сайта и из Telegram-бота на одном контакте и повтор без дубля" width="100%" />
      </a>
      <p align="center"><sub><b>Склейка контакта и дедупликация</b> - две заявки с сайта и из Telegram-бота объединяются по нормализованному номеру без дублей.</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/02-telegram-alerts-no-dupe.png">
        <img src="assets/02-telegram-alerts-no-dupe.png" alt="Уведомления менеджерам в Telegram без дублей после повтора" width="100%" />
      </a>
      <p align="center"><sub><b>Превью Telegram без дублей</b> - уведомление приходит по ключу идемпотентности <code>tg:&lt;submissionId&gt;</code>; повтор вебхука или досыл после рестарта не спамит чат.</sub></p>
    </td>
    <td width="50%" valign="top">
      <a href="assets/03-outage-queue-reconcile.png">
        <img src="assets/03-outage-queue-reconcile.png" alt="Сбой CRM 503, заявка в очереди SQLite и панель сверки" width="100%" />
      </a>
      <p align="center"><sub><b>Очередь SQLite, сбои 503 и сверка</b> - отслеживаются оба этапа доставки (CRM и Telegram), расхождения досылаются точечно.</sub></p>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <a href="assets/04-n8n-workflow-graph.png">
        <img src="assets/04-n8n-workflow-graph.png" alt="Базовый граф обработки заявок в n8n" width="100%" />
      </a>
      <p align="center"><sub><b>Сценарий <code>workflow.json</code></b> - расширен до 14 узлов: нормализация телефона, ветка независимого досыла Telegram (<code>mode: "telegram"</code>), сбой CRM 503, сбой Telegram 503 и защита от повторных алертов.</sub></p>
    </td>
  </tr>
</table>

---

## Как это работает

- **Двухэтапная персистентная доставка (Outbox в SQLite):** приложение (`server.mjs`, SQLite в режиме `WAL`) сохраняет заявку в `submissions` с уникальным `submissionId` до вызова `n8n` и раздельно хранит статус этапов:
  - **Этап 1 (CRM):** `status` (`queued` → `processing` → `partial` / `sent`), `attempts`, `due`.
  - **Этап 2 (Telegram):** `alertStatus` (`pending` → `queued` → `processing` → `sent`), `alertAttempts`, `alertDue`, `alertError` и ключ идемпотентности `tg:<submissionId>` с уникальными индексами в `notifications` (`UNIQUE(submissionId)`, `UNIQUE(dealId)`, `UNIQUE(idempotencyKey)`).
- **14 узлов в `workflow.json` (`EgorCrmDemoFlow1`):**
  1. `Входящая заявка` (`webhook`, `POST /webhook/crm-demo`, `responseMode: lastNode`) принимает как полный запуск (`mode: "full"`), так и независимый досыл алерта (`mode: "telegram"`).
  2. `Подготовить данные` (`set`) очищает телефон от лишних символов и формирует `mode`, `dealId`, `contactId`, `idempotencyKey`.
  3. `Только алерт Telegram?` (`if`) при `mode === "telegram"` направляет запрос напрямую в `Уведомить в Telegram`, **полностью минуя CRM** — поэтому пропущенный алерт можно дослать даже при выключенной CRM.
  4. `Найти или создать контакт` (`httpRequest`) и `CRM доступна?` (`if`) выполняют поиск/создание контакта с `neverError: true`; при `503` ветка `Вернуть в очередь` оставляет заявку в `queued`.
  5. `Создать сделку по ID заявки` (`httpRequest`) и `Сделка готова?` (`if`) идемпотентно создают сделку по `UNIQUE(submissionId)` и возвращают `created` и `needsNotification`.
  6. `Нужен алерт в Telegram?` (`if`) пропускает в `Уведомить в Telegram` новую сделку **или** существующую сделку с ещё не доставленным алертом (`needsNotification === true`); при уже доставленном уведомлении срабатывает ветка `Без повторного алерта`.
  7. `Уведомить в Telegram` (`httpRequest`) → `Алерт доставлен?` (`if`) → `Алерт подтверждён` / `Алерт в очередь`: если сделка в CRM уже создана, а Telegram вернул `503`, сделка сохраняется, заявка переходит в `partial`, а алерт встаёт в собственную очередь с экспоненциальным повтором (`5`, `10`, `20`, `30` с).
- **Восстановление после рестарта и сбоя в полёте:** при старте `server.mjs` сверяет таблицу `submissions` с реально зафиксированными строками `deals` и `notifications`: прерванная между `/deals` и `/telegram` заявка автоматически переводится в `partial` / `alertStatus='queued'` для досыла алерта, а прерванная уже после записи в `notifications` — в `sent` без дубликатов.
- **Наблюдаемость в UI и сверка:** в шапке доступны независимые переключатели `CRM` и `Telegram`, на карточках сделок, заявок и во вкладке `Telegram` отображаются статус алерта, причина сбоя, число попыток и кнопка ручного досыла `Повторить алерт`. Панель сверки отслеживает и пропавшие сделки (`missingIds`), и пропавшие алерты (`missingNotificationIds`).
- **Сетевая изоляция:** наружу на `127.0.0.1:8791` открыт только веб-интерфейс. Внутренняя сеть `demo` (`internal: true`) изолирует `n8n` и учебные API (`/contacts`, `/deals`, `/telegram`) без выхода в интернет.

---

## Сверка по источникам

![Из трёх заявок одна осталась без уведомления в Telegram](assets/05-delivery-audit.png)

Отключите автоматические повторы в «Заявках». Выключите Telegram, отправьте заявку и откройте «Сверка». В строке источника будет одна сделка и ноль доставок. Включите Telegram, нажмите «Дослать в Telegram» и проверьте, что число сделок осталось прежним. Скачайте CSV до и после восстановления и сравните строки по ID.

Отчёт соединяет заявки, сделки и уведомления по идентификаторам. Два обращения с одним телефоном учитываются отдельно. «Сделки» считает заявки с одной сделкой, «Доставлено» дополнительно требует одно уведомление с правильными ID сделки и контакта. При дублях или перепутанных связях автоматическая кнопка повтора в отчёте скрыта. CSV включает ID заявки, канал, источник, два счётчика и статус. Имена, телефоны и тексты сообщений в него не входят.

## Структура проекта

| Файл / папка | Назначение |
| --- | --- |
| `server.mjs` | HTTP-сервер (`8791` UI/API + `8792` учебная CRM и модель Telegram), миграции SQLite, двухэтапная очередь outbox и crash-recovery при старте |
| `workflow.json` | Экспортируемый сценарий `n8n` из 14 узлов (`EgorCrmDemoFlow1`) с независимой веткой досыла Telegram |
| `compose.yaml` | Два сервиса (`n8n` + `app`), том `data` и внутренняя сеть `demo` (`internal: true`) |
| `public/` | Статический интерфейс (`index.html`, `app.js`, `style.css`, `icon.svg`) без внешних сборщиков |
| `check.mjs` | Сквозная 8-шаговая E2E-проверка через живой `n8n` (включая частичный сбой и независимый повтор Telegram) |
| `test-reliability.mjs` | Изолированный набор тестов устойчивости: рестарт процесса, crash-recovery в полёте и идемпотентность после перезапуска |
| `validate.mjs` | Статическая проверка `workflow.json` (14 узлов, все ветки `IF`, маршрут Telegram, отсутствие живых токенов), `compose.yaml` и файлов |
| `start-demo.cmd`, `stop-demo.cmd` | Быстрый запуск и остановка стенда на Windows |
| `assets/` | Скриншоты работы стенда и схема базового графа `n8n` |

---

## Запуск за минуту

Понадобится запущенный Docker Desktop (Linux-контейнеры). На Windows откройте `start-demo.cmd` или выполните из папки `crm-n8n-demo`:

```powershell
docker compose up -d --wait --wait-timeout 240
```

После старта интерфейс откроется на http://127.0.0.1:8791/. Остановка без потери базы:

```powershell
docker compose down
```

Кнопка "Сбросить демо" в интерфейсе очищает только таблицы этого стенда (`submissions`, `contacts`, `deals`, `notifications`, `events`, `settings`).

---

## Показ сценариев за минуту

1. Выберите канал ("Сайт" или "Telegram-бот" с метками `?start=`), формат телефона и услугу "Замер помещения", затем отправьте заявку. Во вкладке "Сделки" виден статус `Telegram ✓`, а во вкладке "Telegram" появляется карточка новой сделки с ключом идемпотентности `tg:<id>`.
2. Нажмите "Повторить последнюю доставку". Во вкладке "Заявки" у этой записи станет `CRM: 2 · TG: 1`, а в "Сделках" и "Telegram" останется по одной записи без дублей.
3. Оставьте того же человека, переключите канал и формат телефона, выберите "Установка окон" и отправьте новую заявку. Контакт склеится по нормализованному номеру, создастся вторая сделка и второе уведомление.
4. **Частичный сбой (CRM работает, Telegram недоступен):** выключите переключатель `Telegram` сверху и отправьте заявку. Сделка сразу сохранится в CRM, а заявка перейдёт в статус `Сделка · алерт ждёт` (`Telegram 503`). Включите `Telegram` (можно даже при выключенной `CRM`) и нажмите `Повторить алерт` или дождитесь автоповтора — уведомление придёт ровно один раз без дубля сделки.
5. **Сверка без автоповтора:** поставьте автоповтор на паузу, выключите `CRM` и/или `Telegram`, отправьте заявки, затем включите сервисы и нажмите `Дослать пропавшие` — сверка закроет расхождения по обоим этапам.

---

## Автопроверка

Локальные проверки без запуска Docker (Node.js 22):

```powershell
node validate.mjs
node --test test-audit.cjs
node test-reliability.mjs
```

Полная сквозная проверка против запущенного Docker-стека с настоящим `n8n`:

```powershell
node check.mjs --reset-demo
```

`check.mjs` проходит 8 шагов: сброс, отправку с сайта, повтор без дублей, склейку контакта из Telegram, **умышленный частичный сбой (`CRM OK + Telegram 503`) с независимым досылом при оффлайн-CRM и проверкой отсутствия дублей**, ручную сверку обоих типов расхождений, автоповтор обеих очередей и финальный сброс. В CI дополнительно проверяется сохранение частичного состояния и идемпотентность после `docker compose restart app`. Для диагностики контейнеров используйте `docker compose ps` и `docker compose logs --tail 15`.
