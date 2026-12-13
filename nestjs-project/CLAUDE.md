# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`
- **MinIO:** `curl -s -o /dev/null -w "%{http_code}" http://localhost:9000/minio/health/live` — expect `200`

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `video-worker` — video processing worker (same codebase, entrypoint `src/worker.ts`, image from `Dockerfile.worker` with ffmpeg); runs `npm run start:worker:dev`
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `redis` — Redis 7, port `6379` (BullMQ backend)
- `minio` — S3-compatible storage (image `bitnamilegacy/minio`, data in `/bitnami/minio/data`), API port `9000`, console `9001` (user `streamtube`, password in `.env.example`); `minio-init` creates the `streamtube` bucket
- `mailpit` — SMTP `1025`, web UI `8025`

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run migration:run                  # e2e needs a migrated database
docker compose exec nestjs-api npm run test:e2e -- --runInBand
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.

## Videos, Storage, Queue and Worker (Phase 03)

Plan and decisions: `docs/phases/phase-03-videos/phase-03-videos.md`, `docs/decisions/technical-decisions-phase-03-videos.md`.

**Modules**

- `src/storage/` — `StorageService` is the only component that talks to S3 (AWS SDK v3). Two clients: internal (`S3_ENDPOINT`, Compose service name) for server operations and signer (`S3_PUBLIC_ENDPOINT`, reachable by the client) used only to presign part-upload URLs. Documented exception to the "always use the Compose service name" rule.
- `src/videos/` — `VideosController`, `VideosService`, `Video` entity (`videos` table, migration `1780000000000-CreateVideos.ts`), DTOs, `utils/range.util.ts` (HTTP Range parsing) and `utils/public-id.util.ts` (11-char base62 unique public id).
- `src/worker/` — standalone Nest application context (`src/worker.ts`, `WorkerModule`), `VideoProcessingProcessor` (BullMQ), `VideoProcessingService`, `FfmpegService` (spawns `ffprobe`/`ffmpeg`, reads the source through a presigned GET URL — the 10 GiB file is never downloaded in full).
- `src/auth/guards/optional-jwt-auth.guard.ts` — for `@Public()` routes that vary by caller (owner sees non-ready videos).

**Upload flow (never passes through the API)**: `POST /videos/uploads` (draft + multipart) → `POST /videos/:id/uploads/parts` (presigned URLs) → client `PUT`s each 64 MiB part to storage → `POST /videos/:id/uploads/complete` (status `processing`, job enqueued). `DELETE /videos/:id/uploads` aborts a draft.

**Endpoints**

| Method | Path | Auth |
|--------|------|------|
| POST | `/videos/uploads` | JWT |
| POST | `/videos/:id/uploads/parts` | JWT (owner) |
| POST | `/videos/:id/uploads/complete` | JWT (owner) |
| DELETE | `/videos/:id/uploads` | JWT (owner) |
| GET | `/videos/:publicId` | Public (owner sees non-ready) |
| GET | `/videos/:publicId/stream` | Public, `ready` only, honors `Range` (206) |
| GET | `/videos/:publicId/download` | Public, `ready` only, `Content-Disposition: attachment` |
| GET | `/videos/:publicId/thumbnail` | Public, `ready` only |

**Status lifecycle**: `draft → processing → ready | error`. Queue `video-processing`, job `process-video`, 3 attempts with exponential backoff (5s); `error` is set only after the last attempt fails.

**Commands (inside the container)**

```bash
docker compose exec nestjs-api npm run start:worker:dev    # worker in watch mode (normally run by the video-worker service)
docker compose logs video-worker                           # worker logs
docker compose exec nestjs-api npm run migration:run       # apply CreateVideos
```

**Environment**: `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE`, `REDIS_HOST`, `REDIS_PORT`, `VIDEO_WORKER_CONCURRENCY` (see `.env.example`).

**Tests**: e2e `test/videos.e2e-spec.ts` needs `db`, `redis` and `minio` up and an already migrated database (`npm run migration:run`); the presigned `PUT` connects to `minio:9000` keeping the signed `Host` header. One case uploads a real 2-part multipart (64 MiB + last part) to MinIO and checks part order with a Range read across the boundary. The worker (ffmpeg) is not exercised by e2e — processing results are simulated by updating the row; the real worker path was verified manually (see `docs/phases/phase-03-videos/progress.md`). Unit specs for the worker mock ffmpeg/storage.
