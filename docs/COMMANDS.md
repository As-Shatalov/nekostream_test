# Справочник команд NekoStream

Все команды выполняются из корня репозитория в PowerShell. Node.js >= 22.12; для видео нужны FFmpeg и FFprobe.

## Запуск и сборка

| Команда | Назначение |
|---|---|
| `npm ci` | Установить зависимости из lock-файла |
| `npm run dev` | API и веб-интерфейс в режиме разработки |
| `npm run dev:api` | Только API с автоматическим перезапуском |
| `npm run dev:web` | Только Vite |
| `npm run build` | Проверка TypeScript и сборка веб-интерфейса |
| `npm start` | Запуск API (готовая сборка dist обслуживается сервером) |
| `npm run storage:doctor` | Проверка конфигурации локального хранилища |
| `npm run ffmpeg:doctor` | Проверка FFmpeg, FFprobe, энкодеров и тестового HLS |
| `npm run make-admin -- your@email.com` | Назначить admin существующему аккаунту; только для оператора с доступом к серверу |

Первичная настройка: если .env ещё нет, скопируй .env.example через `Copy-Item .env.example .env`. Не перезаписывай существующую конфигурацию. Для генерации каждого отдельного секрета:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

JWT_SECRET и PHONE_HASH_SECRET должны различаться; ключ телефона сохраняй неизменным. Не публикуй секреты.

## Тесты

| Команда | Назначение |
|---|---|
| `npm test` | Все тесты; автоматическое обнаружение tests/**/*.test.ts |
| `npm run test:retention` | Покрытие участков видео, перемотка, повторы и отчёт удержания ([руководство](ANALYTICS.md)) |
| `npm run test:analytics-budget` | Ограничения памяти, частоты запросов, объёма отчётов и очистки ресурсов |
| `npm run benchmark:analytics -- 10000 20` | Изолированный синтетический бенчмарк SQLite и трекера плеера; рабочая БД не используется ([руководство](ANALYTICS_RESOURCE_BUDGET.md)) |
| `npm run test:recommendations` | Снимки, режимы, региональные профили и автообновление рекомендаций ([руководство](ANALYTICS_RECOMMENDATIONS.md)) |
| `npm run test:recommendation-experiment` | Настройки экспериментальных рекомендаций, региональное наследование, аварийное отключение, аудит и предпросмотр ([руководство](RECOMMENDATION_EXPERIMENT.md)) |
| `npm run test:insights` | Сопоставимые видео, размер выборки, подсказки и права доступа ([руководство](ANALYTICS_INSIGHTS.md)) |
| `npm run test:traffic` | Показы, CTR, источники, атрибуция и лимиты ([руководство](ANALYTICS_TRAFFIC.md)) |
| `npm run test:analytics` | Отчёты автора и администратора, просматриваемость, выборки и экспериментальные сигналы рекомендаций ([руководство](ANALYTICS.md)) |
| `npm run test:studio` | Прямая загрузка, метаданные, приватность, обложки и очередь ([руководство](CREATOR_STUDIO.md)) |
| `npm run test:processing` | Очередь, квоты, повторная обработка, отмена и восстановление ([руководство](PROCESSING_QUEUE.md)) |
| `npm run test:upload-finalization` | Журнал завершения загрузок, восстановление, повторный complete и очередь ([руководство](UPLOAD_FINALIZATION.md)) |
| `npm run test:upload-sessions` | Сессии загрузок, лимиты, чанки, обложки и очистка ([руководство](UPLOAD_SESSIONS.md)) |
| `npm run test:collections` | Плейлисты, избранное, подписки, библиотека и права доступа ([руководство](COLLECTIONS.md)) |
| `npm run test:engagement` | Комментарии, ответы, реакции, права и транзакции ([руководство](ENGAGEMENT.md)) |
| `npm run test:views` | Просмотры, транзакции, аналитика и зачтённые просмотры в топе ([руководство](VIEW_ANALYTICS.md)) |
| `npm run test:videos` | Видео, формула рекомендаций, региональные фильтры, поиск и права ([руководство](VIDEO_DISCOVERY.md)) |
| `npm run test:profiles` | Профили, загрузка изображений, очистка файлов и откат |
| `npm run test:accounts` | Регистрация, вход, типизированный репозиторий аккаунтов и санкции |
| `npm run test:db` | Схема SQLite, миграции, репозитории и сидирование ([руководство](DATABASE.md)) |
| `npm run test:http` | Конфигурация HTTP, Origin, общие лимиты и порядок middleware |
| `npm run test:app` | Проверка собранного API на временной SQLite без FFmpeg |
| `npm run test:routes` | HTTP-регрессии вынесенных маршрутов |
| `npm run test:regions` | Региональные политики, маршрутизация, защита медиа, режимы, реестр |
| `npm run test:phone` | Подтверждение телефона |
| `npm run test:uploads` | Загрузки и проверка сигнатур |
| `npm run test:security` | JWT |
| `npm run test:files` | Сигнатуры файлов |
| `npm run test:backup` | Резервное копирование |
| `npm run test:nodes` | Реестр серверов |
| `npm run test:storage` | Локальный адаптер хранилища |
| `npm run test:s3` | S3-команды (подменённый исполнитель) |

## Резервное копирование

Остановить API, все экземпляры, фоновые процессы и FFmpeg. Режима disabled недостаточно.

```powershell
New-Item -ItemType Directory -Force backups
npm run backup:create -- ./backups/neko-001 --offline
npm run backup:verify -- ./backups/neko-001
npm run backup:restore -- ./backups/neko-001 ./data_restored_001
```

Имена назначения должны быть новыми. Восстановление не перезаписывает рабочую data. .env сохраняется отдельно. [Полная инструкция](BACKUP_RESTORE.md).

## Хранилище медиа

По умолчанию MEDIA_STORAGE_DRIVER=local, MEDIA_STORAGE_ROOT=./data. Перед сменой корня останови сервер и обработчики, сохрани резервную копию и перенеси все пять каталогов. Диагностика: `npm run storage:doctor`. DATABASE_FILE независим от медиакорня. [Инструкция](STORAGE.md).

## S3-совместимое хранилище

Нужен AWS CLI v2 и отдельный закрытый бакет. Копирование не меняет живое хранилище. Перед copy/verify остановить все пишущие процессы. [Настройка и ограничения](S3_STORAGE.md).

```powershell
aws --version
aws configure --profile neko-media
npm run storage:s3:check
npm run storage:s3:copy -- uploads example.mp4 --offline
npm run storage:s3:verify -- uploads example.mp4 --offline
```

Подставь существующее имя файла. Копии могут быть приватными; не используй публичный бакет. Ключи не сохранять в Git.

## Региональные настройки

В .env (это настройки, не команды терминала):

```dotenv
REGION_INSTANCE_CODE=EU
REGION_NODE_ID=eu-api-01
REGION_DISCOVERY_FILTER=true
REGION_PLAYBACK_ENFORCEMENT=true
REGION_SERVICE_ENFORCEMENT=true
```

Пример для тестового экземпляра EU; новые механизмы по умолчанию выключены. Перед включением проверь сохранённые правила. Изменения .env требуют перезапуска API. Управление — /admin?tab=regions. Для аварийного снятия ограничений обслуживания установи REGION_SERVICE_ENFORCEMENT=false и перезапусти API. Для отключения контентной защиты сначала отключи playback, затем discovery.

- [Региональный реестр](REGIONAL_NODES.md)
- [Фильтр выдачи](REGIONAL_DISCOVERY.md)
- [Защита воспроизведения](REGIONAL_PLAYBACK.md)
- [Режимы обслуживания](REGIONAL_SERVICE.md)
- [Подключение SMS](PHONE_REGION.md)
- [CI и диагностика](CI.md)

[Модульная архитектура и план рефакторинга](MODULAR_ARCHITECTURE.md).

При добавлении или изменении npm-команд обновляй этот справочник вместе с package.json.
