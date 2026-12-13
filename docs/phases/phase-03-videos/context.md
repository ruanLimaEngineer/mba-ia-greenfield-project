---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-04-08T14:58:57-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-06T16:20:00-03:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-05-12T12:23:19-03:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-05-12T12:23:19-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities**

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** edição de título/descrição/categoria/thumbnail customizada, visibilidade (público/unlisted), publicação, painel do canal (Fase 04); página de visualização e player (Fase 05); likes, comentários e inscrições (Fase 06). Interface (frontend) de vídeo não faz parte desta fase.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — sem UI de vídeo nesta fase.

**Sequencing notes:** Depends on Fase 01 (config base) and Fase 02 (auth/canais).

**Neighbors (for boundary detection only):** Fase 02 — Cadastro e Login (prior), Fase 04 — Gerenciamento de Vídeos e Canal (next).

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Backend | Message Queue Technology | decided | A (BullMQ + Redis) | bullmq@^6, @nestjs/bullmq@^12, ioredis@^5 |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Backend | Upload Strategy (≤10GB) | decided | A (S3 multipart + presigned part URLs) | @aws-sdk/client-s3@^3, @aws-sdk/s3-request-presigner@^3 |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Backend | Storage Layout | decided | A (one bucket, prefixes per video) | — |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Backend | Worker Runtime and Extraction | decided | A (separate container, NestJS standalone, ffprobe/ffmpeg via spawn, presigned GET) | — |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Backend | Unique Public URL | decided | A (base62 `public_id`, unique index + retry) | — |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Backend | Streaming and Download | decided | A (API honors Range, pipes from S3) | — |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Backend | Status Lifecycle | decided | A (`draft → processing → ready \| error`) | — |
| phase-03-videos/TD-08 | technical-decisions-phase-03-videos.md | Backend | Access Rules | decided | A (owner-only management, public read for `ready`) | — |

_Source files:_

- `docs/decisions/technical-decisions-phase-03-videos.md`

## Capability Coverage

| Capability | Decisions |
|------------|-----------|
| Armazenamento (vídeos e thumbnails) | TD-02, TD-03 |
| Processamento em segundo plano (filas) | TD-01, TD-04 |
| Upload até 10GB sem travar | TD-02 |
| Pré-cadastro como rascunho | TD-07 |
| Extração de duração e metadados | TD-04 |
| Thumbnail automático | TD-04 |
| URL única | TD-05 |
| Streaming | TD-06 |
| Download | TD-06 |

## Decisions Detail

### phase-03-videos/TD-01
BullMQ on Redis. Queue name `video-processing`, job name `process-video`, 3 attempts, exponential backoff (5s base), `removeOnComplete` kept short, failed jobs kept for inspection. Redis runs as Compose service `redis`.

### phase-03-videos/TD-02
Endpoints: init (creates draft + multipart upload), part-URL signing, complete (completes multipart, sets `processing`, enqueues job), abort. Max 10 GiB, part size 64 MiB (160 parts), presigned URLs valid 1h. Two S3 clients (internal and public endpoint).

### phase-03-videos/TD-03
Bucket `streamtube` (private). Keys: `videos/<videoId>/source`, `videos/<videoId>/thumbnail.jpg`. Created by `minio-init` Compose service.

### phase-03-videos/TD-04
Worker = NestJS standalone context (`src/worker.ts`) in its own Compose service built from `Dockerfile.worker` (adds ffmpeg). Reads source via presigned GET URL; `ffprobe` JSON → duration/metadata; `ffmpeg` extracts one JPEG frame.

### phase-03-videos/TD-05
`public_id`: 11 chars from `[0-9A-Za-z]` via `crypto.randomInt`; unique index; retry up to 5 times on unique violation.

### phase-03-videos/TD-06
`GET /videos/:publicId/stream` and `/download`: parse `Range`, call S3 `GetObject` with the range, respond `206`/`200`, set `Accept-Ranges`, `Content-Range`, `Content-Length`, `Content-Type`; pipe stream.

### phase-03-videos/TD-07
Statuses `draft`, `processing`, `ready`, `error`. `error_message` stored. Title defaults to the original file name.

### phase-03-videos/TD-08
Owner-only: init/part-urls/complete/abort. Public: `GET /videos/:publicId`, `/stream`, `/download` for `ready` videos. Non-owner on non-ready video → 404.

## Inherited Decisions Detail

### phase-02-auth/TD-02
Custom JWT guard registered as `APP_GUARD`; endpoints are protected by default and opt out with `@Public()`. `@CurrentUser()` returns `{ sub, email }`.

### phase-02-auth/TD-07
Domain exceptions (`DomainException` with `errorCode`/`httpStatus`) mapped by `DomainExceptionFilter` to `{ statusCode, error, message }`.

### phase-02-auth/TD-06
`class-validator` + `class-transformer` DTOs with global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`).

### phase-01-configuracao-base
`registerAs` config namespaces validated by a Joi schema; TypeORM with migrations (`synchronize: false`); everything in Docker using Compose service names as hosts.

## Inherited Conventions

- Layering: controller → service → repository (TypeORM repositories injected in services); one module per domain.
- Entities in `<module>/entities/`, snake_case columns, uuid PKs, `created_at`/`updated_at`.
- Tests: `*.spec.ts` unit, `*.integration-spec.ts` (real DB), `*.e2e-spec.ts` under `test/`; run with `--runInBand`.
- Migrations are hand-written/generated in `src/database/migrations`.

## Inherited Deferred Capabilities

- Frontend screens (Next.js) deferred.

## Non-UI / Deferred Capabilities

- Cleanup of abandoned drafts/orphan multipart uploads (lifecycle rule or scheduled job) — deferred.
- Transcoding to multiple renditions/HLS — deferred.
- Visibility, publication and metadata editing — Phase 04.

## Testing Requirements

- Unit: services (storage, videos, ffmpeg runner, processor), range parser, public-id generator, DTOs.
- Integration: Video entity and migration against the real DB; `VideosService` against real DB with storage/queue doubles only where the external service is not required; storage against MinIO and queue against Redis from Compose.
- E2E: upload init → part URL → complete flow (parts uploaded to MinIO), processing by the worker, public read/stream/download with Range.
