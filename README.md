# sylvenarr-service

Базовый шаблон API на [ElysiaJS](https://elysiajs.com/).

### Stack
- Web framework - [ElysiaJS](https://elysiajs.com/)
- Linter - [Biome](https://biomejs.dev/)
- ORM - [Prisma](https://www.prisma.io/) ([PostgreSQL](https://www.postgresql.org/))
- Elysia plugins - [CORS](https://elysiajs.com/plugins/cors.html), [Swagger](https://elysiajs.com/plugins/swagger.html), [Static](https://elysiajs.com/plugins/static.html)

## Development

Скопируйте `.env.example` в `.env` и при необходимости поправьте значения.

```bash
bun install
bunx prisma generate
bun dev
```

Healthcheck: `GET /healthcheck`

## Migrations

Generate new migration (локально):

```bash
bunx prisma migrate dev
```

Apply migrations (локально):

```bash
bun run prisma:migrate:deploy
```

### Применение миграций в проде (Dokploy)

В прод-образе (`debian:trixie-slim` AOT) нет `bun` и `node_modules`, автомиграции при старте контейнера отключены, а внешний порт PostgreSQL (`5432`) закрыт (`externalPort: null` — база доступна только внутри сети `dokploy-network`).

**Способ 1 (рекомендуемый — через SSH-туннель без открытия порта наружу):**

```bash
# 1. Узнать внутренний IP контейнера PostgreSQL на VPS:
ssh <user>@<vps-host> "docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' \$(docker ps -qf name=sylvenarr-pg)"

# 2. Открыть SSH-туннель на локальный порт 15432:
ssh -N -L 15432:<PG_CONTAINER_IP>:5432 <user>@<vps-host>

# 3. В другом терминале (из sylvenarr-service/) накатить миграции:
DATABASE_URL="postgresql://wormgod:<PASSWORD>@127.0.0.1:15432/sylvenarr" bun run prisma:migrate:deploy
```

**Способ 2 (без SSH — временно через Dokploy UI):**
1. В Dokploy → `Sylvenarr → pg → External Port` временно открыть порт `5432`.
2. Локально из `sylvenarr-service/` выполнить `DATABASE_URL="postgresql://wormgod:<PASSWORD>@<vps-host>:5432/sylvenarr" bun run prisma:migrate:deploy`.
3. Сразу после наката снова очистить `External Port` (закрыть `5432`).

> Прод никогда не запускает `prisma/seed.ts` — все изменения данных и статов героев должны оформляться SQL-миграциями в `prisma/migrations/`.

## Production

```bash
bun run start
```

Или соберите образ через `Dockerfile`.
