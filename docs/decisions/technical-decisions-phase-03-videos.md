---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-06
scope_description: "Backend foundation for video upload and processing: object storage usage, upload strategy for files up to 10GB, background job queue, video worker (FFmpeg), unique public URL, streaming/download and video status lifecycle."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — API module `videos`, `storage` module, queue producer, migration, Docker Compose services (MinIO, Redis, video worker).
- `next-frontend/` — Out of scope for this phase (video UI is not part of the challenge). No open decision here.

_Fixed by the project (not open):_ object storage is **S3-compatible** (MinIO locally, S3 in production) — see `docs/diagrams/software-arch.mermaid` and `CLAUDE.md`. What is decided here is *how it is used*.

---

## TD-01: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The project plan leaves the queue as "TBD". The API must publish a processing job after upload completes; a separate worker consumes it. Needs retries with backoff, delayed retry, job persistence across restarts and good NestJS integration.

**Options:**

### Option A: BullMQ + Redis (`@nestjs/bullmq`)
- Job queue library on top of Redis, official NestJS package.
- **Pros:** Retries/backoff/attempts built in; job persistence; first-class NestJS integration (`@Processor`, `@InjectQueue`); one small extra container (Redis); good fit for "one job type, one consumer".
- **Cons:** Redis becomes another stateful component; no cross-language contract (jobs are JS-oriented).

### Option B: RabbitMQ (`@nestjs/microservices` RMQ)
- Full message broker (AMQP).
- **Pros:** Rich routing, language-agnostic, DLQ semantics.
- **Cons:** Heavier to operate; retry/backoff must be modeled manually with DLX/TTL queues; overkill for a single job type.

### Option C: PostgreSQL-based queue (pg-boss)
- Reuses the existing database.
- **Pros:** No new infrastructure.
- **Cons:** Long-running video jobs and polling add load on the primary DB; ties queue throughput to the transactional database.

### Option D: AWS SQS
- **Pros:** Managed in production.
- **Cons:** Needs LocalStack locally; project runs entirely in local Docker.

**Recommendation:** **Option A (BullMQ + Redis)** — least infrastructure for the requirements, retries with exponential backoff out of the box, native NestJS support.

**Decision:** A (BullMQ + Redis)

---

## TD-02: Upload Strategy for Files up to 10GB

**Scope:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** Passing a 10GB body through the API would hold a connection and bandwidth for the whole transfer and risk timeouts/memory pressure. The upload must not block the API.

**Options:**

### Option A: S3 multipart upload with presigned part URLs (client uploads directly to storage)
- API creates the multipart upload and signs one URL per part; the client `PUT`s parts directly to MinIO/S3 and sends back the ETags; API completes the multipart upload.
- **Pros:** The file never crosses the API; parallel and resumable parts (retry only failed part); S3 limit of 5GB for single PUT is bypassed (10GB needs multipart); works unchanged against real S3.
- **Cons:** More API round trips; client must implement the part loop; presigned URLs need a storage endpoint reachable by the client.

### Option B: Single presigned PUT URL
- **Pros:** Simplest.
- **Cons:** S3 single PUT is capped at 5GB — cannot satisfy 10GB.

### Option C: Upload through the API (multer/streaming to S3)
- **Pros:** Single endpoint.
- **Cons:** API proxies every byte; ties up the process; violates "sem travar".

### Option D: tus resumable protocol server
- **Pros:** Standard resumable uploads.
- **Cons:** Extra server component and protocol surface for no benefit over S3 multipart.

**Recommendation:** **Option A.**

**Decision:** A (S3 multipart upload with presigned part URLs)

**Parameters (derived):** max file size `10 GiB` (10 737 418 240 bytes); part size `64 MiB` → 160 parts (limit is 10 000); minimum part size 5 MiB (S3 rule, except the last part). Presigned URLs expire in 1 hour. Two S3 clients: internal (`S3_ENDPOINT`, e.g. `http://minio:9000`) for server operations and public (`S3_PUBLIC_ENDPOINT`, e.g. `http://localhost:9000`) used only to sign URLs consumed by the browser (documented exception to the "always use Compose service name" rule, because the signed host is part of the signature and is resolved by the client machine).

---

## TD-03: Storage Layout and Bucket Organization

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Options:**

### Option A: One bucket, prefixes by asset type (`videos/<videoId>/source`, `videos/<videoId>/thumbnail.jpg`)
- **Pros:** One bucket to provision; keys derived from the video id; easy cleanup per video.
- **Cons:** Cannot apply different bucket policies per asset type.

### Option B: Separate buckets for videos and thumbnails
- **Pros:** Different policies per bucket.
- **Cons:** Two buckets to provision for no current requirement.

**Recommendation:** **Option A.** Bucket name `streamtube` (`S3_BUCKET`), created by a one-shot `minio-init` Compose service. The bucket is private; all reads go through the API or presigned URLs.

**Decision:** A

---

## TD-04: Worker Runtime and Metadata/Thumbnail Extraction

**Scope:** Backend

**Capability:** Processamento automático (duração e metadados) e geração de thumbnail

**Options:**

### Option A: Separate container running a NestJS standalone application (same codebase, different entrypoint) + `ffprobe`/`ffmpeg` binaries called with `child_process.spawn`
- Worker reads the source through a **presigned GET URL** (ffmpeg/ffprobe support HTTP range reads), so the 10GB file is never downloaded to disk.
- **Pros:** Reuses entities, config and repository code; independent scaling and failure isolation from the API; no heavy native npm wrapper.
- **Cons:** Needs a worker image with ffmpeg installed; remote-read throughput depends on storage.

### Option B: `fluent-ffmpeg` wrapper
- **Cons:** Library is deprecated/unmaintained.

### Option C: Worker as a separate repository/service
- **Cons:** Duplicates entities/config; premature split.

**Recommendation:** **Option A.** Duration, resolution, codecs and bitrate come from `ffprobe -print_format json -show_format -show_streams`. Thumbnail is one JPEG frame (`ffmpeg -ss <10% of duration, min 1s> -i <url> -frames:v 1 -vf scale=640:-2`), uploaded to the thumbnail key.

**Decision:** A

---

## TD-05: Unique Public URL

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Options:**

### Option A: Random 11-character base62 `public_id` with a unique index and collision retry
- **Pros:** Short, non-sequential (not enumerable), YouTube-like; collision handled by the unique constraint + retry.
- **Cons:** Needs retry loop (collisions are astronomically rare: 62^11).

### Option B: UUID as public identifier
- **Cons:** Long and ugly in URLs.

### Option C: Slug from title
- **Cons:** Title is not known at upload start and changes later; collisions common.

**Recommendation:** **Option A.** Public routes use `/videos/:publicId`; the internal UUID stays internal. Generated with `crypto.randomInt`, persisted on the draft at upload start.

**Decision:** A

---

## TD-06: Streaming and Download

**Scope:** Backend

**Capability:** Reprodução via streaming; download do vídeo

**Options:**

### Option A: API endpoint that honors `Range` and pipes the object from S3 (`206 Partial Content`)
- **Pros:** Keeps access rules in the API (only `ready` videos); stable URL for players (`<video src>`); no presigned expiry; same code for download with `Content-Disposition: attachment`.
- **Cons:** Streamed bytes pass through the API (backpressure-safe stream pipe, no buffering).

### Option B: Redirect (302) to a presigned GET URL
- **Pros:** Bytes flow storage → client directly.
- **Cons:** URL expires; leaks the storage host; harder to apply rules per request.

**Recommendation:** **Option A** for this phase (streams are piped, never buffered; `Accept-Ranges: bytes`, `Content-Range`, `416` for unsatisfiable ranges). Revisit Option B (or a CDN) if egress becomes a bottleneck.

**Decision:** A

---

## TD-07: Video Status Lifecycle and Failure Handling

**Scope:** Backend

**Capability:** Pré-cadastro como rascunho; ciclo de status

**Options:**

### Option A: `draft → processing → ready | error`
- `draft`: pre-registered when the upload starts (also covers "uploading").
- `processing`: upload completed, job enqueued.
- `ready`: metadata and thumbnail stored.
- `error`: job failed after all attempts; `error_message` recorded.
- Job attempts: 3, exponential backoff starting at 5s; status becomes `error` only after the last attempt fails.
- Abandoned drafts (no completion) remain `draft`; cleanup is deferred (see Deferred Capabilities).

### Option B: Separate `upload_status` and `processing_status` columns
- **Cons:** More states to keep consistent for little benefit in this phase.

**Recommendation:** **Option A.** Phase 04 owns publication/visibility (`public`/`unlisted`) — this phase does not add them.

**Decision:** A

---

## TD-08: Access Rules for Video Endpoints

**Scope:** Backend

**Options:**

### Option A: Owner-only for upload/management; public for `ready` videos' details, stream and download
- Owner = user whose channel owns the video. Non-owners get `404` for non-ready videos (no existence leak) and `403` on owner-only operations.
- **Recommendation / Decision:** A — matches "anônimo assiste livremente" in the project overview; uses the existing global JWT guard with `@Public()` on the three read routes.
