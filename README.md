# NekoStream 6.6.0

**[Справочник всех команд NekoStream](docs/COMMANDS.md)** — запуск, диагностика, тесты, резервное копирование и восстановление.

## Модульная архитектура (6.6.4-a)

Разделение серверных маршрутов и клиентских страниц без изменения API. [Структура и план рефакторинга](docs/MODULAR_ARCHITECTURE.md).

## S3-совместимое хранилище (6.6.3-d1)

Необязательный операторский инструмент проверки и копирования отдельных медиафайлов в закрытый бакет через AWS CLI v2. Локальная выдача не изменена. [Руководство](docs/S3_STORAGE.md).

## Локальный адаптер хранилища (6.6.3-c)

Единая конфигурация медиа для API, FFmpeg и резервных копий. [Настройка и перенос](docs/STORAGE.md).

## Реестр региональных серверов (6.6.3-b)

Инвентаризация узлов в разделе «Регионы», без автоматической маршрутизации. [Руководство](docs/REGIONAL_NODES.md).

## Резервное копирование (6.6.3-a)

Офлайн-копия SQLite и локальных медиа с проверкой SHA-256 и восстановлением в новый каталог. [Инструкция](docs/BACKUP_RESTORE.md).

## Управление региональным обслуживанием (6.6.2-d, часть 4)

Необязательный HTTP-контроль active/read_only/disabled с аварийным доступом администратора. [Настройка и ограничения](docs/REGIONAL_SERVICE.md).

## Региональная защита воспроизведения (6.6.2-d, часть 3)

Отдельная вкладка «Регионы» в администрации и необязательная блокировка прямых запросов к локальному видео и HLS. [Настройка и ограничения](docs/REGIONAL_PLAYBACK.md).

## Региональная фильтрация выдачи (6.6.2-d, часть 2)

Необязательный фильтр для заданного региона экземпляра сервера. По умолчанию выключен; не блокирует прямое воспроизведение. [Настройка и ограничения](docs/REGIONAL_DISCOVERY.md).

## Disclaimer

This software is provided "as is" without warranty.
The author is not responsible for how this software is used.
Deployers are responsible for compliance with local laws.

## Лицензия

NekoStream распространяется под лицензией [GNU AGPL-3.0-only](LICENSE). Лицензии сторонних компонентов сохраняются.

## Регион аккаунта и SMS-подтверждение (6.6.2-c)

В профиле появилась необязательная настройка региона: страна подтверждённого номера для рекомендаций и **отдельно** заявленная страна проживания. SMS работает только с настроенным серверным Twilio Verify; по умолчанию выключено. Старые аккаунты, регистрация по email и место хранения медиа не изменились.

[Подключение SMS и меры безопасности](docs/PHONE_REGION.md)

## Региональная архитектура (проект 6.6.2-b)

Добавлена заготовка для отдельных регионов `GLOBAL / EU / RU / OTHER`: коэффициенты рекомендаций, региональные правила для видео, будущие зоны хранения аккаунтов и CDN, режимы работы. Настройки доступны в **Администрации**.

**Пока это архитектурная заготовка:** данные не перемещаются, региональные отключения и ограничения просмотра ещё не действуют. Привязка региона по номеру телефона будет реализована после подтверждения номера; существующая регистрация по email работает как раньше.

[Архитектура и ограничения: `docs/REGIONS.md`](docs/REGIONS.md)

## Автоматические проверки изменений

Для каждого pull request в `master` GitHub Actions проверяет тесты и сборку на Linux и Windows. Зелёная проверка не заменяет ручной тест видеозагрузок, но помогает не допустить случайных ошибок в рабочую ветку.

**[Как посмотреть результат и найти ошибки](docs/CI.md)** · Workflow: [`.github/workflows/ci.yml`](.github/workflows/ci.yml)


## NekoStream 6.6.0 — Creator pipeline и аппаратное кодирование

Этот релиз объединяет три ближайшие задачи вокруг Creator Studio и обработки видео:

- **Обложки из видео:** после probe NekoStream автоматически снимает 5 кадров из ролика. В Studio можно выбрать любой из них, создать кадр по точному timestamp и назначить его обложкой без повторной загрузки видео. Пользовательская загруженная обложка остаётся приоритетной.
- **Очередь и история:** Creator Studio показывает encoder, число попыток, очередь, стадии, историю событий, friendly error и отдельный технический хвост FFmpeg. Активную обработку можно отменить, failed/cancelled job — повторить.
- **GPU encoder auto:** при старте NekoStream реально тестирует `h264_nvenc`, затем `h264_qsv`, затем `h264_amf`. Первый успешно стартовавший encoder используется для VOD. Если аппаратный encode падает на реальном ролике, текущий job автоматически переходит на `libx264`, а CPU fallback сериализуется в один слот.
- **До двух workers:** `TRANSCODE_WORKERS=auto` запускает 2 worker при рабочем GPU encoder и 1 worker на CPU. Максимум жёстко ограничен двумя.
- **FFmpeg doctor:** теперь не только ищет названия энкодеров, но и запускает короткий реальный encode каждым найденным hardware backend.

Рекомендуемые настройки:

```env
VIDEO_ENCODER=auto
TRANSCODE_WORKERS=auto
MAX_TRANSCODE_HEIGHT=1080
HLS_SEGMENT_SECONDS=4
X264_PRESET=veryfast
```

Можно принудительно выбрать `VIDEO_ENCODER=nvenc`, `qsv`, `amf` или `cpu`. Если выбранный hardware backend не проходит стартовый тест, NekoStream безопасно откатывается на CPU.

## NekoStream 6.5.0 — профиль и расширенные уведомления

- Уведомления получили кликабельное имя автора, текст комментария/ответа и превью нового видео с названием и обложкой.
- Колокольчик остаётся компактным мини-центром уведомлений; кнопка «Открыть полностью» ведёт в полную историю.
- Настройки профиля больше не требуют URL картинок: аватар и баннер загружаются с компьютера как JPEG/PNG/WebP.
- Перед сохранением можно выбрать видимую область изображения и проверить профиль в трёх режимах: компьютер, миниатюра и телефон.
- Аватар обрабатывается в браузере до 512×512 WebP, баннер — до 1600×400 WebP, поэтому сервер не хранит бессмысленно огромные исходники профиля.
- Добавлен явный выход из аккаунта в настройках профиля.
- Профиль без баннера использует локальную фирменную тему вместо случайной внешней картинки.
- Старые URL аватара/баннера остаются совместимыми, но новый интерфейс больше не предлагает вводить URL вручную.
- Notification context хранит содержимое новых комментариев; старые уведомления продолжают работать без миграции данных вручную.


## NekoStream 6.4.1 — уведомления и плейлисты

- Колокольчик в шапке открывает компактное окно последних уведомлений; каждое уведомление кликабельно и ведёт к видео, профилю или баг-репорту.
- В компактном окне есть счётчик непрочитанных, «Прочитать всё» и переход в полную историю уведомлений. Счётчик в шапке обновляется фоновым polling без перезагрузки страницы.
- Полная вкладка уведомлений стала списком действий: в заголовке видно автора события (`Display Name (@username)`), строка целиком открывает связанный объект и отмечается прочитанной.
- В меню «В плейлист» под видео можно создать новый плейлист на месте, выбрать видимость и сразу добавить текущее видео.
- Меню сохранения показывает, в каких плейлистах видео уже находится, и позволяет добавлять/удалять его без перезагрузки.
- Вкладка «Плейлисты» получила полноценную форму создания с названием, описанием и видимостью `Публичный / По ссылке / Приватный`.
- Плейлисты отображаются карточками с обложкой первого видео, количеством роликов и текущей видимостью. Название, описание и видимость можно менять; плейлист можно удалить без удаления самих видео.
- Публичные плейлисты на странице автора тоже показывают реальную обложку первого ролика.

## NekoStream 6.4.0 — мобильная адаптация

Этот релиз посвящён адаптивному интерфейсу без изменений серверной модели данных.

- мобильная шапка теперь двухрядная: управление сверху, поиск отдельной строкой;
- нижняя навигация получила 5 основных разделов и safe-area для iPhone;
- страница видео на телефоне использует full-width плеер и компактный контент под ним;
- действия видео остаются доступными через горизонтальную прокрутку вместо выезда за экран;
- связанные видео, стримы и сетки перестраиваются под 1–2 колонки;
- Creator Studio на телефоне складывается в одну колонку, загрузка и карточки видео больше не разрывают layout;
- Me Center получил горизонтальные вкладки и компактные статистические карточки;
- профили, аналитика, модерация, admin-таблицы и bug-report адаптированы к узкому viewport;
- модальные окна на смартфоне превращаются в нижние sheets со своим scroll;
- добавлены touch-friendly размеры элементов и защита от горизонтального overflow.

Проверочные viewport: `360x800`, `390x844`, `412x915`, `768x1024`.

Локальный MVP видеохостинга: React/Vite + Express + встроенный `node:sqlite` + HLS/FFmpeg.

## Изменения 6.3.1

- Исправлен критичный UX-баг админской карточки Bug Report: модальное окно прокручивается внутри себя, фон блокируется, колесо/тач не уводят заднюю страницу. Добавлено закрытие по Escape.
- Добавлена ролевая модерация видео для `moderator` и `admin`: ограничить, удалить с платформы (soft delete), восстановить. `admin` наследует те же действия.
- Все модерационные действия пишутся в audit log и могут сопровождаться причиной; автор видео получает уведомление.
- В панель модератора добавлен блок управления контентом с поиском по видео/автору и быстрыми действиями.
- В очереди жалоб на видео появилась отдельная кнопка «Удалить видео + закрыть».
- На странице видео добавлено меню `⋯`: копирование ссылки, жалоба, owner-действия и staff-действия в зависимости от роли.
- Удаление модератором реализовано как обратимый soft delete: видео исчезает из публичных лент, но может быть восстановлено staff. Исходники и аудит не уничтожаются.

## Изменения 6.2.4

- Критически переработана загрузка больших локальных видео: вместо одного длинного multipart-запроса файл передаётся чанками по 8 МБ.
- При кратком обрыве туннеля/интернета клиент автоматически повторяет только потерянный чанк, а уже принятые мегабайты не отправляются заново.
- Сессия загрузки хранится на сервере и сверяет фактический размер временного файла, поэтому потерянный ответ на чанк не ломает смещение.
- Браузер сохраняет ID незавершённой загрузки по отпечатку файла (имя + размер + lastModified). Повторное нажатие «Опубликовать» с тем же файлом продолжает передачу.
- Завершение загрузки идемпотентно: если ответ потерялся после успешного создания видео, клиент может получить созданный `videoId` из upload session.
- Добавлен отдельный лимит chunk-запросов, чтобы обычный `writeLimit` не блокировал быструю локальную передачу.
- Оборванный HTTP-запрос больше не выглядит как фатальная ошибка сервера: API остаётся жив, а uploader повторяет участок.
- Старый multipart endpoint оставлен для импорта по URL и обратной совместимости.

## Изменения 6.2.3

- Bug Report принимает необязательный скриншот (JPEG/PNG/WebP до 6 МБ) и безопасный фрагмент консоли.
- К каждому багу сохраняется версия NekoStream, а изменения статуса/ответа админа пишутся в историю.
- Admin Bug Details показывает скриншот, console log, историю, `fixed in version` и связанный commit.
- Пользователь видит те же детали и историю собственных обращений.
- Уведомление о новом видео теперь называет автора и его `@username`.
- Действия Creator Studio устойчиво переносятся и не теряют SVG-иконки на узкой панели.
- Логотип на странице входа больше не наезжает на карточку формы при небольшом viewport.

## Изменения 6.2.2

- Исправлены пропадающие/битые обложки видео: клиент больше не показывает системный broken-image значок, а переключается на локальный NekoStream placeholder.
- Для локально загруженных видео без пользовательской обложки FFmpeg автоматически снимает кадр примерно на 10% длительности и сохраняет его как `/media/<videoId>/poster.jpg`.
- Плеер использует `thumbnail_url` как `poster`, поэтому до старта видео показывается нормальная обложка.
- Убрана зависимость новых загрузок без обложки от внешнего `picsum.photos`: временная обложка теперь локальная.
- В Creator Studio для локального исходника доступно **«Пересобрать качества/обложку»**, даже если ролик уже перешёл на HLS. Это позволяет починить обложки старых роликов 6.2.1 без повторной загрузки исходника.

## Изменения 6.2.1

- Админский список багов получил кнопку **«Подробнее»** и полноценную карточку обращения.
- В карточке админ видит описание, шаги воспроизведения, ожидаемый/фактический результат, страницу, автора, email, даты и техническое окружение.
- Статус и ответ пользователю редактируются внутри карточки, без `prompt()`.
- Bug Report автоматически прикладывает безопасный client context: тип устройства, ОС, браузер, platform, screen/viewport, язык, timezone и User-Agent. Cookies, JWT и localStorage не собираются.
- Пользователь видит устройство и раскрываемые детали в истории собственных баг-репортов.
- Схема БД обновляется additive migration (`bug_reports.client_context`), поэтому старые обращения и текущая база сохраняются.


## Что добавлено в v3

- Multi-quality HLS для локальных загрузок: 360p / 480p / 720p / 1080p (не выше исходника).
- `Auto` + ручной выбор качества в плеере через `hls.js`.
- FFmpeg processing queue с прогрессом, стадиями и восстановлением после перезапуска.
- Fair queue между авторами: при нескольких ожидающих пользователях очередь старается не запускать подряд задания одного автора и учитывает уже работающие задания этого автора.
- `TRANSCODE_WORKERS=auto|1|2` для числа параллельных worker'ов; `auto` = 2 на GPU и 1 на CPU.
- User Center `/me`: уведомления, плейлисты, избранное, Watch Later, история, подписки, профиль; раздел сообщений подготовлен архитектурно, UI пока помечен как будущий.
- Плейлисты и добавление видео в плейлист со страницы просмотра.
- Теги: до 12 на видео, поиск по тегам, дефолтный тег, редактирование после загрузки.
- Категории вынесены в таблицу; admin может добавлять/включать/отключать категории.
- Creator Studio позволяет менять название, описание, категорию, видимость и теги без повторной загрузки.
- Notification events: новый подписчик, комментарий, очередь/готовность/ошибка обработки, новое видео у подписки.
- Усилена защита: Origin guard, SameSite=Strict session cookie, production JWT check, CSP/Helmet, лимиты запросов, лимит очереди на пользователя, проверка magic bytes контейнера/обложки, серверная RBAC, audit log, duplicate-report protection.

## Требования

- Node.js 22.12+ или 24 LTS (Vite 8 требует Node.js 22.12+)
- npm
- FFmpeg + FFprobe для нескольких разрешений

Проверка:

```powershell
node --version
ffmpeg -version
ffprobe -version
```

Если FFmpeg не установлен, NekoStream **не теряет загрузку**: видео публикуется в исходном качестве и Studio показывает предупреждение. После установки FFmpeg admin может повторно поставить job в очередь.

### Windows: FFmpeg

Если у тебя доступен `winget`, обычно подходит:

```powershell
winget install --id Gyan.FFmpeg -e
```

После установки закрой и заново открой PowerShell и проверь:

```powershell
ffmpeg -version
ffprobe -version
```

Если executable не находится через PATH, пропиши абсолютные пути в `.env`:

```env
FFMPEG_PATH=C:\ffmpeg\bin\ffmpeg.exe
FFPROBE_PATH=C:\ffmpeg\bin\ffprobe.exe
```

## Первый запуск

> **Безопасность (6.6.1-a):** перед запуском создай собственный `JWT_SECRET`, особенно если открываешь NekoStream в сеть. Команда для Windows PowerShell:
>
> ```powershell
> node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
> ```
>
> Вставь полученное значение в `.env` после `JWT_SECRET=`. **Не публикуй этот ключ**. В production (`NODE_ENV=production`) сервер откажется запускаться без ключа. В development без ключа создаётся случайный временный ключ: после перезапуска потребуется войти заново.
>
> Подробнее: [настройка и ротация JWT-ключа](docs/SECURITY_JWT.md).

```powershell
cd G:\Site\nekostream
npm install
Copy-Item .env.example .env
npm run dev
```

Открыть:

```text
http://127.0.0.1:5173
```

API:

```text
http://127.0.0.1:4000/api/health
```

Vite намеренно запускается с `--host 0.0.0.0`, потому что на некоторых Windows-конфигурациях привязка `localhost` давала `ERR_CONNECTION_REFUSED`.

## Обновление с v2

Базу удалять не надо. v3 делает только additive migrations и сохраняет старые данные.

Перед обновлением всё равно сделай backup:

```powershell
Copy-Item .\data .\data_backup -Recurse
```

Затем замени исходники v3 и запусти:

```powershell
npm install
npm run dev
```

Старые локальные видео не запускают тяжёлую обработку автоматически. В Creator Studio у них появляется кнопка **«Создать качества»** — она вручную ставит старый исходник в новую fair queue. Новые локальные загрузки попадают туда сразу.

## Как работает обработка

```text
Browser upload
     ↓
/data/uploads/original.mp4
     ↓
processing_jobs: queued
     ↓
Fair scheduler
     ↓
FFprobe
     ↓
360p → 480p → 720p → 1080p
(только ≤ высоты исходника)
     ↓
/data/transcoded/<videoId>/...
     ↓
master.m3u8
     ↓
status = published
     ↓
Hls.js: Auto / 1080p / 720p / 480p / 360p
```

При `TRANSCODE_WORKERS=auto` NekoStream сам выбирает безопасную конкуррентность: 2 параллельных job при реально работающем GPU encoder и 1 job при CPU-only. Явно можно задать только `1` или `2`. Если два GPU job одновременно вынуждены fallback'нуться на x264, CPU fallback выполняется последовательно.

## Fair queue

Очередь учитывает:

1. сколько заданий автора уже обрабатывается;
2. автора предыдущего задания worker'а;
3. priority;
4. время постановки в очередь.

Поэтому если Alice загрузила 10 роликов, а Bob — 1, Bob не обязан ждать все десять роликов Alice.

Creator Studio показывает:

- позицию в очереди;
- стадию (`probe`, `360p`, `480p`, `720p`, `1080p`, `packaging`);
- процент;
- ошибку;
- source-only fallback.

Admin видит общую processing queue и может retry failed job.

## Теги и категории

По умолчанию новый upload получает значение из:

```env
DEFAULT_VIDEO_TAG=NekoStream
```

Это только стартовое значение UI — автор может удалить его, заменить или добавить свои теги.

До 12 тегов на видео. Теги участвуют в поиске.

Категории хранятся в `categories`, а не зашиты только во frontend. Admin может добавлять и отключать категории. В Creator Studio можно менять категорию уже опубликованного ролика.

## User Center

Открыть:

```text
/me
```

Разделы:

- Обзор
- Уведомления
- Плейлисты
- Избранное
- Смотреть позже
- История
- Подписки
- Сообщения (schema уже есть, UI/антиспам включим позже)
- Профиль и настройки
- переход в Creator Studio

## Права администратора

Сначала зарегистрируй обычный аккаунт, затем:

```powershell
npm run make-admin -- your@email.com
```

Перелогинься.

Admin:

```text
/admin
```

Moderator:

```text
/moderation
```

## Security notes

### Уже есть

- `httpOnly` signed JWT session cookie;
- `SameSite=Strict`;
- server-side role checks;
- Origin allowlist для mutation-запросов;
- Helmet + CSP;
- login/write/upload rate limits;
- bcrypt cost 12;
- file-size limits;
- MIME allowlist + basic magic-byte validation;
- FFprobe как дополнительная реальная проверка медиа перед transcoding;
- случайные серверные имена файлов и безопасное серверное расширение вместо слепого доверия имени пользователя;
- приватные исходники, обложки и HLS-файлы проходят серверную проверку доступа; прямой URL не обходит `private/restricted`;
- создание video + tags + processing job выполняется транзакционно: ошибка не оставляет битую запись, указывающую на уже удалённый файл;
- `spawn()` без shell для FFmpeg: пользовательские строки не исполняются как shell command;
- максимум 5 queued/processing uploads на пользователя;
- duplicate-report protection;
- audit logs для admin/moderator действий;
- private/unlisted/public visibility;
- processing-видео не попадает в публичную выдачу.

### Перед настоящим публичным production

Нужно заменить локальную архитектуру:

- SQLite → PostgreSQL;
- `/data/uploads` → S3/R2/MinIO;
- локальные worker loops → Redis/BullMQ/NATS/RabbitMQ или другая durable queue;
- FFmpeg → отдельные worker machines/containers;
- HLS files → object storage + CDN;
- добавить email verification, password reset, 2FA/passkeys;
- malware scan и более глубокую file validation;
- quotas по аккаунту/IP;
- abuse detection;
- signed upload URLs;
- backup/restore;
- observability + metrics + alerts;
- moderation appeal flow;
- отдельные secrets/keys для production.

## Следующие модули

Уже логично ложатся на текущую архитектуру:

- chapters;
- subtitles / WebVTT;
- Bilibili-like danmaku с пользовательским toggle и creator moderation;
- series/collections с подпиской на обновления;
- scheduled publish / premiere;
- community posts / dynamic feed;
- live chat replay;
- end screens / cards;
- channel-level upload defaults;
- notification preferences;
- личные сообщения с block/report/spam controls;
- clip creation;
- moderation keyword filters;
- multiple audio tracks / dubbing.

---

## v4 — crash-safe transcoder, bug reports and new logo

### Исправление падения transcoder

FFmpeg иногда может отдать неполную/нечисловую строку прогресса (`N/A`, пустое значение и т.п.).
В v3 такое значение превращалось в `NaN`, а `node:sqlite` записывал его как `NULL`, после чего `processing_jobs.progress NOT NULL` ронял API.

В v4:

- progress принимается только если `Number.isFinite(...)`;
- неверное значение заменяется последним валидным progress из БД;
- ошибки обновления telemetry логируются, но не убивают процесс API;
- ошибка при взятии следующей задачи не завершает worker loop;
- незавершённые `processing` jobs после перезапуска API снова ставятся в очередь.

Если API уже упал на старой версии, просто перезапустите `npm run dev` после обновления. Worker подхватит незавершённое задание заново.

### Bug Report

Авторизованный пользователь может открыть:

```text
/bug-report
```

или нажать иконку жука в верхней панели.

Форма хранит:

- заголовок;
- описание;
- шаги воспроизведения;
- ожидаемое/фактическое поведение;
- важность;
- страницу, где замечена ошибка;
- User-Agent браузера.

Не отправляйте пароли, JWT, API keys, cookies и другие секреты в баг-репорте.

Пользователь видит историю своих тикетов. Admin видит очередь багов в `/admin`, меняет статус и может оставить комментарий.

### Логотип

Новый NekoStream cat-N находится в:

```text
public/nekostream-logo.png
public/favicon.png
```

Источник в runtime не нужен — в проект добавлены оптимизированные прозрачные PNG.

## V5: устойчивый HLS transcoder

Проверить FFmpeg до загрузки большого ролика:

```powershell
npm run ffmpeg:doctor
```

Настройки транскодера в `.env`:

```env
TRANSCODE_WORKERS=auto
VIDEO_ENCODER=auto
MAX_TRANSCODE_HEIGHT=1080
HLS_SEGMENT_SECONDS=4
X264_PRESET=veryfast
FFMPEG_PATH=ffmpeg
FFPROBE_PATH=ffprobe
```

`MAX_TRANSCODE_HEIGHT=1080` специально выбран консервативно для локального ПК. 1440p/2160p профили уже описаны, но включать их стоит только если CPU/диск действительно тянут обработку.

V5 исправляет ошибку `width not divisible by 2`: для landscape используется `scale=-2:<quality>`, а для portrait — `scale=<quality>:-2`. Это сохраняет соотношение сторон и заставляет FFmpeg выбирать чётный размер второй оси.


## V6: honest view counting + per-video analytics

NekoStream no longer treats a page open or a seek as a public view.

Defaults:

```env
VIEW_COUNT_AFTER_SECONDS=10
VIEW_DEDUPE_MINUTES=60
```

Rules:

- the browser accumulates active playback time instead of sending the current playhead as watch time;
- seeks do not add skipped seconds;
- playback rate is compensated, so 10 media seconds at 2× do not instantly become 10 real watch seconds;
- a normal video becomes a public view after 10 seconds of active playback;
- if the entire video is shorter than the threshold, more than roughly 50% must be watched;
- the same authenticated user (or hashed anonymous viewer key) does not increment the public counter again for the same video inside the dedupe window;
- watch history still stores the current playhead separately from watch time.

This follows the useful shape of PeerTube's public implementation: its default config uses a 10-second `count_view_after`, short videos use a >50% rule, and view accounting is session/viewer aware instead of counting a page load.

Owners see **Статистика видео** instead of **Подписаться** on their own video.
Per-video analytics:

```text
/studio/videos/:id/analytics
```

shows credited views, unique credited viewers, total/average watch time, average completion, engagement and a seven-day table.

## Development origin policy (v6.1)

NekoStream keeps origin checks enabled for write requests, but local development no longer requires manually listing every LAN IP.

Preferred configuration:

```env
APP_ORIGINS=http://127.0.0.1:5173,http://localhost:5173
DEV_ALLOW_LAN_ORIGINS=true
```

With `NODE_ENV` not equal to `production`, the API also accepts HTTP origins from private IPv4 ranges:

- `10.0.0.0/8`
- `172.16.0.0/12`
- `192.168.0.0/16`
- localhost / `127.0.0.1` / `::1`

So opening the dev UI as `http://192.168.0.10:5173` works without editing `.env` every time the LAN address changes.

In production this automatic LAN allowance is disabled. Add every real HTTPS application/tunnel origin explicitly to `APP_ORIGINS`, for example:

```env
NODE_ENV=production
APP_ORIGINS=https://test.example.com,https://nekostream.example.com
```

`ALLOWED_ORIGINS` is still accepted as a backwards-compatible alias for older `.env` files, but `APP_ORIGINS` is preferred.

## NekoStream 6.3.0 — social UI

This release moves video interactions away from page-reload behavior:

- video likes/dislikes update immediately and reconcile with server counts;
- subscriptions update the button and follower count without a reload;
- favorites/watch-later update immediately;
- comments support replies in compact one-level threads;
- comments support like/dislike reactions with optimistic UI;
- users can choose whether comments display their display name or `@username`;
- comment sorting supports `Лучшие` and `Новые`;
- reply notifications identify the replying user.

Database changes are additive. Existing users default to `display_name`, and existing comments default to `0` dislikes.