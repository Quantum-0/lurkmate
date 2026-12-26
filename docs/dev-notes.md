# Заметки разработчика

Техническая справка по устройству LurkMate: движок, состояние, события, разметка Twitch, интеграция с сервисом. Пользовательская документация — в [README](../README.md).

Описание кода сверено с исходниками версии 1.5.0. Оценки надёжности разметки Twitch и список исправлений 1.5.0 перенесены из рабочих заметок предыдущей итерации и на живом Twitch не перепроверялись.

## Как работает движок

- `content.js` работает в одной вкладке `twitch.tv`. `tick()` вызывается раз в 5 с и по «пульсу» из background (раз в 30 с: в фоновой вкладке Chrome замедляет таймеры страницы). Web Lock не даёт Chrome заморозить страницу в фоне.
- `dispatch()` идёт по `settings.priority` и отдаёт ход первому занятию, у которого есть работа. Более важное занятие прерывает менее важное.
- Серии: `rotator.phase` = `idle` / `watching`. Кандидаты — карточки и блок «Сохраните серию» в левой панели, затем уведомления о прерванных сериях, затем (если включено) канал автора.
- Бейджи: `badges.current.step` = `goto → check → watch → verify`.
- Дропсы: `drops.current.step` = `scan / goto / check / watch`.
- Страница перезагружается между шагами, поэтому всё состояние лежит в `chrome.storage.local`.
- Все тексты ищутся по-русски; английские запасные варианты есть не везде.

## Состояние (`chrome.storage.local`)

| Ключ | Содержимое |
|---|---|
| `rotator` | Состояние движка: `tabId`, `phase`, `channel`, `key`, `watchStart`, `page`, `src`, `kind`, `baseline`, `done` (каналы на паузе), `noteDone`, `authorAt`, `nextSearchAt`, `nextNoteCheck`, `log` (последние 15 строк для popup) |
| `settings` | `watchMinutes`, `checkMinutes`, `cooldownMinutes`, `autoClaim`, `useNotifications`, `returnHome`, `orderMode`, `supportAuthor`, `debug`, `activities: {streaks, badges, drops}`, `priority` |
| `streamPrefs` | `order` (порядок стримеров), `excluded` (исключённые каналы) |
| `streaks` | `{login: {login, avatar, streak, ext, lastAt, lastExtAt}}` — до 200 записей, лишние отбрасываются по `lastAt` |
| `badges` | `catalog` (из streamdatabase, с пересчитанным `farm` / `reason`), `owned` (`setId: true` и `~нормализованное_название: true`), `ownedAt`, `skip`, `order`, `progress` (`{key: {status, days: {'ГГГГ-ММ-ДД': минуты}, sessions, nextAt, lastAt, fails, multi}}`), `current`, `catalogAt`, `syncError`, `syncTryAt` |
| `drops` | `catalog` (`{key, name, game, slug, dirHref, endAt, connect, rewards[], remainMin, waitUntil}`), `selected`, `order`, `progress`, `current`, `scannedAt` |
| `home` | `{tabId, url}` — страница, с которой расширение запущено |
| `server` | `token`, `entitlements`, `update`, `usage`, `queue` (события на отправку, до 500), `debugLog` (до 300) |

ID расширения зафиксирован ключом `key` в манифесте. Не меняйте его: пользователи потеряют данные.

## События для сервиса

`content.js` шлёт их через `chrome.runtime.sendMessage({type: 'event', event})`, `server.js: record()` складывает в `server.queue` и ведёт счётчики лимитов. Формат: `{type, ts (мс), v (версия расширения), data}`.

| Тип | `data` | Расходует лимит |
|---|---|---|
| `streak_extended` | `{channel, reason, streak}` | `streaks` |
| `streak_attempt` | `{channel, reason, streak}` | — |
| `badge_earned` | `{setId, title}` | `badges` |
| `drop_claimed` | `{}` | — |
| `drop_completed` | `{key}` | `drops` |
| `parse_error` | `{what, path, …}` | — |
| `debug` | `{tag, path, …}` | только локально, на сервер не уходит |

Заход на канал автора (`src === 'author'`) лимит не расходует.

## Резервная копия

`C.buildBackup(local)` сворачивает ключи `BACKUP_KEYS` (`settings`, `streamPrefs`, `badges`, `streaks`, `drops`) в объект версии 1:

```
{ v: 1, at: <мс>, settings, streamPrefs,
  badges: { skip, order, owned, ownedAt, progress },
  streaks: { login: { streak, ext, lastAt } },
  drops: { selected, order, progress } }
```

- `background.js: saveBackup()` пишет копию в `chrome.storage.sync` через минуту после изменения, кусками по 3500 символов (лимит sync — 8 КБ на запись). Если объект в JSON больше 60 000 символов, отбрасываются `streaks`, затем `badges.progress`.
- `restoreIfFresh()` восстанавливает копию после переустановки, если локально нет `settings`.
- `C.restoreFrom(bk, local)` накладывает копию на текущее состояние и возвращает ключи для записи. Ручной экспорт и импорт в popup работают с тем же объектом.

## Разметка Twitch

Оценки в последнем столбце — из рабочих заметок предыдущей итерации.

| Что | Селектор или признак | Оценка в заметках |
|---|---|---|
| Офлайн-канал | `.channel-status-info--offline` | живой HTML |
| Эфир | `.tw-channel-status-text-indicator` внутри `a[href="/login"]` | живой HTML |
| Значок и статус серии | `[data-test-selector="community-points-summary"]`, `[role=status]`, `.ws-background` | живой HTML |
| Плашка «Достигнута серия» | `[data-test-selector="chat-private-callout__hover-container"]` | живой HTML |
| Инвентарь Drops | подпись «N% от …», «a/b мин», «Дата окончания», ссылка `?filter=drops` | живой HTML |
| Кнопки Drops и уведомлений | `[data-a-target="drops-button"]`, `aria-label="Открыть уведомления"` | живой HTML |
| Зрители, меню бейджей, карточки каталога | `animated-channel-viewers-count`, `chat-badge-carousel-badge-icon`, `data-badge-id`, `preview-card-image-link` | анализ JS-бандла, не проверено |
| Боковая панель, зрители на карточке | `a.side-nav-card__link`, `side-nav-live-status` | частично догадка |
| Получение Drops, «День завершён» | `DropsCampaignInProgressRewardPresentation-claim-button`, текст панели | догадка |

## Отладка: «идёт не туда», «ждёт офлайн-стрим»

1. Включите в popup «Подробные логи», воспроизведите проблему, нажмите «Диагностика → Скопировать диагностику».
2. В `debugLog` смотрите:
   - `turn` — какое занятие получило ход и через сколько проверка серий;
   - `nav` — куда и по чьей инициативе ушла вкладка;
   - `series-pick`, `series-left`, `badge-offline`, `drops-offline`.
3. В `events` смотрите `parse_error`: `badge-not-in-menu` (в `menu` — id, которые отдаёт Twitch), `badge-menu`, `points-panel`, `notifications-button`, `directory-cards`, `drops-inventory`.

### Исправления, заявленные в 1.5.0

Список из рабочих заметок предыдущей итерации; на живой странице не подтверждён.

- VOD на офлайн-странице считался эфиром (`isLiveStream`).
- Канал, с которого пользователь ушёл, сразу выбирался снова (`watchStep`).
- Офлайн-стример оставался в `badges.current.login` (теперь есть список `skip`).
- Пока боковая панель грузилась, ход забирали дропсы (`seriesSearch`).
- Бейдж не засчитывался из-за разного написания id, например `extractionin` / `extraction_in` (`ownedHas`).

### Известные ограничения

- Во время сбора бейджа серии проверяются раз в минуту.
- Панель Twitch сама обновляется не мгновенно.
- Кампании Drops без ссылки на категорию не собираются.

## Интеграция с сервисом

Всё выключено, пока в `config.js` пуст `SERVER_BASE`: запросов нет, лимитов нет, события копятся локально.

Что уже есть в коде:

- `server.js: api()` — запросы с заголовками `X-Extension-Version` и `Authorization: Bearer <token>`; токен читается из `storage.local.server.token`.
- `checkUpdate()` — `{latest, minSupported, url, notes}` в `server.update`, баннер в popup. Обработки `update.required` нет.
- `refreshEntitlements()` и `quotaCheck()` — движок спрашивает `quota('streaks' | 'badges' | 'drops')` перед новой задачей. Счёт ведётся локально, за календарные сутки по UTC.
- `record()` и `flush()` — очередь событий, отправка пакетами до 100 штук.
- `syncSettings()` — только отправка (`PUT`). Чтения и применения удалённого состояния нет.
- `periodic()` — по будильнику раз в 30 минут: права, отправка событий, синхронизация; проверка версии — раз в 6 часов.

Чего не хватает (отмечено `TODO` в коде):

1. Получения токена — привязка к аккаунту.
2. Двусторонней синхронизации состояния.
3. Остановки движка при обязательном обновлении.

Пути и форма ответов сервиса — в `config.js`. MV3 запрещает загружать и исполнять код с сервера: вся логика остаётся в расширении.

### Целевой контракт с сервисом

Не реализован: ни пути в `config.js`, ни серверная часть пока не соответствуют ему. Базовый адрес — `SERVER_BASE`; все пути — под `/api/lurkmate/v1`; заголовки — `X-Extension-Version` и `Authorization: Bearer <token>`; поля ответов — в snake_case.

| Метод и путь | Авторизация | Что делает |
|---|---|---|
| `GET /version` | нет | `{latest, min_supported, url, notes}` — последний релиз |
| `POST /pair` | код | `{code, device_name, extension_version}` → `{token, device_id, user}` |
| `POST /unpair` | Bearer | отозвать токен этого устройства |
| `GET /entitlements` | Bearer | `{allowed, plan, limits, usage, expires_at, boosty_url}` |
| `POST /events` | Bearer | `{events: [...]}` → `{accepted, duplicates, usage}` |
| `GET /settings`, `PUT /settings` | Bearer | документ состояния: `{state, revision}`; запись с `base_revision`, конфликт — `409 {current}` |

Вход — через `chrome.identity.launchWebAuthFlow`: страница `/lurkmate/link` сервиса после подтверждения возвращает в redirect одноразовый код, расширение меняет его на токен через `POST /pair`. Запасной способ — ввод кода с сайта вручную.

Демо-лимиты задаёт сервер: `streaks` — 3 за 24 часа, `badges` и `drops` — 2 за 7 суток, окна скользящие.
