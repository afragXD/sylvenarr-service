# Многостадийная сборка для компиляции в двоичный файл
FROM oven/bun:1.5.0 AS build

WORKDIR /app

# Кеширование установки зависимостей
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Копирование исходного кода
COPY . .
RUN R=$(sed -n 's/^ref: //p' .git/HEAD 2>/dev/null); \
    SHA=$( [ -n "$R" ] && { cat ".git/$R" 2>/dev/null || awk -v r="$R" '$2==r{print $1}' .git/packed-refs 2>/dev/null; } || head -c40 .git/HEAD 2>/dev/null ); \
    echo "${SHA:-unknown}" > /app/GIT_SHA && rm -rf .git

ARG GIT_SHA=unknown
ENV GIT_SHA=$GIT_SHA
ENV NODE_ENV=production

# AOT-компиляция в нативный двоичный файл с удалением неиспользуемых API и лишних локалей ICU
RUN bun compile \
    --trim \
    --trim-locales=ru,en \
    --minify-whitespace \
    --minify-syntax \
    --outfile server \
    src/index.ts

# Финальный минимальный runtime-образ без Bun, node_modules и Prisma CLI
FROM debian:trixie-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates webp \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -r -g 1001 app \
    && useradd -r -u 1001 -g app -s /usr/sbin/nologin app

WORKDIR /app

ARG GIT_SHA=unknown
ENV GIT_SHA=$GIT_SHA
ENV NODE_ENV=production

COPY --from=build /app/server /app/server
COPY --from=build /app/GIT_SHA /app/GIT_SHA
# Seed для volume `/app/static` (общий с Angie): public/avatars и т.п.
# Сцены новостей на volume кладутся руками / через POST /admin/news/upload.
COPY --from=build /app/static /app/static-seed
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh \
    && chown -R app:app /app

USER app

CMD ["/app/docker-entrypoint.sh"]

EXPOSE 4000
