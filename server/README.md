# School OS server

The API, jobs, migrations and seeds for School OS (Node 22, TypeScript). For now it is a skeleton: `src/index.ts`
only prints a startup line. The Hono API arrives in Prompt 3.

All commands run from the repo root. There is one `package-lock.json`, at the root; `server/` is an npm workspace.

## First time

```sh
npm ci
cp .env.example .env   # local defaults; edit if port 5432 or the credentials clash with something on your machine
# The server reads .env in dev and start (Node --env-file-if-exists). Vitest does not load it yet (Prompt 3 adds config loading).
```

## The database

Postgres 16 runs in Docker (`docker-compose.yml` at the root). You need Docker Desktop running.

```sh
npm run db:up      # start Postgres and wait until it is healthy
npm run db:down    # stop it (the data is kept in the school_os_pgdata volume)
npm run db:reset   # stop it and delete the volume, so the next db:up starts empty
```

The first start creates two databases: `school_os` (dev, `DATABASE_URL`) and `school_os_test` (integration tests,
`TEST_DATABASE_URL`). The test database comes from `server/db/init/`, which only runs on an empty volume; run
`npm run db:reset` and then `npm run db:up` after changing anything there.

Postgres listens on `127.0.0.1` only, on port 5432 by default (`POSTGRES_PORT`). To connect with psql: `docker compose exec db psql -U school_os school_os`.

## The server

```sh
npm run server:dev     # run src/index.ts with tsx, restarting on changes
npm run server:build   # bundle into server/dist/index.js with esbuild (@shared/ imports are bundled in)
node server/dist/index.js
npx tsc -p server      # type-check the server (and shared/)
```

## Tests, lint and formatting

```sh
npm test               # Vitest, once: shared/**/*.test.ts and server/**/*.test.ts
npm run test:watch     # Vitest in watch mode
npm run lint           # oxlint on shared/ and server/ (src/ is not linted yet; see .oxlintrc.json)
npm run format         # Prettier, write
npm run format:check   # Prettier, check only
```
