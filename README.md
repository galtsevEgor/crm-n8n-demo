<div align="center">

# Маршрут заявки (CRM + n8n + Telegram)

**Локальный демонстрационный стенд приёма заявок в CRM без дублей и потерь на настоящем n8n, Node.js, SQLite и Docker Compose**

[![CI](https://github.com/galtsevEgor/crm-n8n-demo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/galtsevEgor/crm-n8n-demo/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-194C3F?style=flat-square)](LICENSE)
![n8n](https://img.shields.io/badge/n8n-Workflow%20(9%20nodes)-194C3F?style=flat-square)
![Node.js 22](https://img.shields.io/badge/Node.js-22%20(node:sqlite)-181715?style=flat-square&logo=nodedotjs&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-Outbox%20%26%20CRM-181715?style=flat-square&logo=sqlite&logoColor=white)
![Telegram](https://img.shields.io/badge/Telegram-Deduped%20Alerts-181715?style=flat-square&logo=telegram&logoColor=white)
![Docker Compose](https://img.shields.io/badge/Docker%20Compose-Private%20Network-181715?style=flat-square&logo=docker&logoColor=white)
![E2E Check](https://img.shields.io/badge/E2E-check.mjs%20%2B%20Playwright-194C3F?style=flat-square)

</div>

<p align="center">
  <img src="assets/01-deals-merged-contact.png" alt="Две сделки с сайта и из Telegram-бота на одном контакте и повтор без дубля" width="100%" />
</p>

> **Позиционирование проекта:** локальная реконструкция архитектуры для портфолио Егора Гальцева. Настоящий контейнер `n8n` обрабатывает вымышленные заявки (`+1 (202) 555-01xx`, учебные имена), а форма сайта, CRM и превью Telegram реализованы в изолированном Node.js-приложении. Здесь нет кода реального заказчика, токенов доступа, живых клиентов или статистики коммерческого проекта.

---

## Галерея стенда

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/02-telegram-alerts-no-dupe.png">
        <img src="assets/02-telegram-alerts-no-dupe.png" alt="Уведомления менеджерам в Telegram без дублей после повтора" width="100%" />
      </a>
      <p align="center"><sub><b>Превью Telegram без дублей</b> - уведомление приходит только при создании новой сделки (<code>created: true</code>), повтор вебхука не спамит чат.</sub></p>
    </td>
    <td width="50%" valign="top">
      <a href="assets/03-outage-queue-reconcile.png">
        <img src="assets/03-outage-queue-reconcile.png" alt="Сбой CRM 503, заявка в очереди SQLite и панель сверки" width="100%" />
      </a>
      <p align="center"><sub><b>Сбой 503, очередь SQLite и сверка</b> - при паузе автоповтора расхождение "Заявки vs Сделки" досылается точечно.</sub></p>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <a href="assets/04-n8n-workflow-graph.png">
        <img src="assets/04-n8n-workflow-graph.png" alt="Граф обработки заявок в n8n из 9 узлов" width="100%" />
      </a>
      <p align="center"><sub><b>Граф <code>workflow.json</code> (9 узлов)</b> - нормализация телефона, поиск контакта, ветка сбоя CRM 503 и фильтр повторных алертов в Telegram.</sub></p>
    </td>
  </tr>
</table>

---

## Как это работает

- **Запись заявки до вызова webhook:** приложение на Node.js (`server.mjs`) сохраняет каждую отправку в таблицу SQLite `submissions` с уникальным `submissionId` до отправки в `n8n`. Кнопка новой отправки создаёт новое обращение, а кнопка повтора переиспользует существующий `submissionId`.
- **9 узлов в `workflow.json`:** при старте контейнер `n8n` импортирует и публикует сценарий с ID `EgorCrmDemoFlow1`:
  1. `Входящая заявка` (`webhook`) принимает запрос с сайта или из Telegram-бота и ждёт финального ответа (`lastNode`).
  2. `Подготовить контакт` (`set`) очищает номер телефона от лишних символов и переносит `channel`, `source`, `utm` (`?start=`) и точку входа `entry`.
  3. `Найти или создать контакт` (`httpRequest`) ищет или создаёт контакт по нормализованному телефону (с `neverError` и таймаутом `3.5` с).
  4. `CRM доступна?` (`if`) проверяет наличие `contactId`; при ошибке `503` ветка `Вернуть в очередь` (`set`) оставляет заявку в статусе `queued`.
  5. `Создать сделку по ID заявки` (`httpRequest`) создаёт или возвращает сделку по уникальному ключу `UNIQUE(submissionId)` в SQLite.
  6. `Новая сделка?` (`if`) проверяет `$json.created === true`: новая сделка отправляет карточку в `Уведомить в Telegram` (`httpRequest`), а повтор уходит в `Без повторного алерта` (`set`, `notified: false`).
- **Outbox-очередь, пауза автоповтора и сверка:** после сбоя CRM приложение повторяет отправку из очереди SQLite с шагами `5`, `10`, `20` и далее по `30` секунд. Если автоповтор поставлен на паузу, панель сверки "Заявки vs Сделки" показывает точный список `missingIds` и позволяет точечно дослать только недостающие заявки.
- **Сетевая изоляция:** наружу на `127.0.0.1:8791` открыт только веб-интерфейс приложения. Внутренняя сеть `demo` (`internal: true`) изолирует контейнер `n8n` и учебные API (`/contacts`, `/deals`, `/telegram`) без выхода в интернет. База SQLite хранится в томе Docker и мигрирует идемпотентно при запуске.

---

## Структура проекта

| Файл / папка | Назначение |
| --- | --- |
| `server.mjs` | HTTP-сервер (`8791` UI/API + `8792` учебная CRM и модель Telegram), миграции SQLite и очередь outbox |
| `workflow.json` | Экспортируемый сценарий `n8n` из 9 узлов (`EgorCrmDemoFlow1`) |
| `compose.yaml` | Два сервиса (`n8n` + `app`), том `data` и внутренняя сеть `demo` (`internal: true`) |
| `public/` | Статический интерфейс (`index.html`, `app.js`, `style.css`, `icon.svg`) без внешних сборщиков |
| `check.mjs` | Сквозная 7-шаговая автопроверка через живой контейнер `n8n` |
| `validate.mjs` | Статическая проверка `workflow.json` (9 узлов и связей) и обязательных файлов |
| `start-demo.cmd`, `stop-demo.cmd` | Быстрый запуск и остановка стенда на Windows |
| `assets/` | Скриншоты работы стенда и схема графа `n8n` |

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

1. Выберите канал ("Сайт" или "Telegram-бот" с метками `?start=`), формат телефона и услугу "Замер помещения", затем отправьте заявку. Во вкладке "Сделки" видны номер сделки, ID заявки, контакт, канал и точка входа, а во вкладке "Telegram" появляется карточка новой сделки.
2. Нажмите "Повторить последнюю доставку". Во вкладке "Заявки" у этой же записи будет уже `2` попытки, но в "Сделках" и "Telegram" останется по одной записи без дублей.
3. Оставьте того же человека, переключите канал и формат телефона, выберите "Установка окон" и отправьте новую заявку. Контакт склеится по нормализованному номеру, а у двух сделок будут разные ID заявок и отдельные уведомления.
4. Поставьте автоповтор на паузу, выключите CRM переключателем сверху и отправьте заявку. Она останется в очереди, а в блоке сверки "Заявки vs Сделки" появится расхождение. Включите CRM, запустите точечный досыл сверки и затем верните автоповтор.

---

## Автопроверка

При запущенном стенде и Node.js 22 выполните:

```powershell
node check.mjs --reset-demo
```

Скрипт проходит 7 шагов: начальный сброс, отправку с сайта, повтор без дублей сделки и уведомления, вторую заявку того же контакта из Telegram с другим форматом телефона и меткой `?start=ads_spring`, ручную сверку при отключённом автоповторе, автоматическое восстановление очереди при сбое `503` и финальный сброс стенда. Для диагностики состояния контейнеров используйте `docker compose ps` и `docker compose logs --tail 15`.
