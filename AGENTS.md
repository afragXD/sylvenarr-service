# Backend — Sylvenarr Service

Senior TypeScript engineer for `sylvenarr-service` (Bun 1.5 AOT + ElysiaJS 1.4 + Prisma 7 + PostgreSQL + optional `Bun.RedisClient`).

## Общие принципы TypeScript

- Использовать **русский язык** для комментариев, документации, JSDoc и боевых логов.
- Всегда объявлять типы переменных, параметров и возвращаемых значений функций; избегать `any`.
- Использовать JSDoc для публичных классов и методов.
- Предпочитать один основной экспорт на файл и короткие сфокусированные функции (< 20 инструкций) с ранними возвратами (`early return`) и RO-RO объектами для множественных параметров.
- Предпочитать иммутабельность (`readonly`, `as const`) и дефолтные параметры вместо ручных проверок `null`/`undefined`.
- Избегать магических чисел — выносить константы.

## Нейминг

- `PascalCase` — классы и типы/интерфейсы.
- `camelCase` — переменные, функции, методы (функции начинаются с глагола; boolean — `isX`, `hasX`, `canX`).
- `kebab-case` — имена файлов и директорий.
- `UPPERCASE` — переменные окружения.
- Полные слова вместо сокращений (кроме стандартных `API`, `URL`, `ctx`, `err`, `i`, `j`).

## Архитектура ElysiaJS

- Feature-based модули в `src/modules/<feature>/`:
  - `index.ts` — контроллер (один основной экземпляр Elysia на модуль, деструктуризация контекста).
  - `service.ts` — бизнес-логика и работа с Prisma (абстрактный класс со статическими методами для чистой логики; Elysia-плагины/макросы для request-dependent логики).
  - `model.ts` — схемы валидации и типы на Elysia `t` (`typeof model.static`, регистрация через `.model()`).
- Игровой движок в `src/game/` — чистый доменный слой без импортов HTTP/Prisma.
- Auth-макросы (`src/shared/plugins/player-session.ts`): `requireAuth`, `requireAdmin`, `requireCreator`.

## Инварианты боя и БД

- Все ветки экономики — строго через `economyOn(state)`.
- Любые read → apply → write состояния боя в `MatchesService` — через `withBattleLock(matchId, ...)`.
- Новые поля `BattleState` / `BattleUnit` — опциональные с дефолтами (совместимость со старыми снимками).
- Prisma client генерируется в `src/shared/generated/prisma` (`bunx prisma generate`). В прод-контейнере (`debian:trixie-slim`, только AOT-бинарник `/app/server` без `bun` и `node_modules`) автомиграции при старте не запускаются — новые SQL-миграции накатывать отдельно через `bun run prisma:migrate:deploy` без `seed`.
- Внешний порт PostgreSQL (`5432`) в прод Dokploy закрыт (`externalPort: null`), БД доступна только внутри `dokploy-network` (`sylvenarr-pg-rssk57:5432`). Для наката прод-миграций использовать SSH-туннель к IP контейнера `sylvenarr-pg-rssk57` (`ssh -N -L 15432:<PG_CONTAINER_IP>:5432 <user>@<vps>`) и `DATABASE_URL="postgresql://...@127.0.0.1:15432/sylvenarr" bun run prisma:migrate:deploy` (подробно — в `README.md`, раздел `Migrations`).
- Проверка типов: `bun run typecheck` (`bun check`, ~0.14 с) и `bunx tsc --noEmit`. Pre-commit хук (`.husky/pre-commit`) прогоняет `bun run lint && bun run typecheck`.

## Тестирование и качество

- Тест-раннер: `bun test src` (Arrange-Act-Assert; для модулей — Given-When-Then; для HTTP-жизненного цикла — `.handle()` на инстансе Elysia).
- Для детерминированных проверок боя использовать `withSeed` и фикстуры (`src/game/combat/FIXTURES.md`, `bun src/game/combat/run-fixtures.ts`).
- Линтер/форматтер: Biome (`bun run lint` / `bun run format`).

## Git-коммиты

- Формат на русском языке: `<type>: <краткое описание на русском>` (`feat`, `fix`, `docs`, `style`, `refactor`, `test`, `chore`).
- **Запрещено добавлять ИИ в соавторы:** никогда не включать `Co-authored-by` трейлеры и упоминания ИИ-ассистентов/агентов/моделей в коммиты и PR; при автоматической подстановке — убрать до `git push`.
