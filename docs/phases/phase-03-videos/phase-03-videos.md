---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-04-08T14:58:57-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-06T16:20:00-03:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-05-12T12:23:19-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Let an authenticated channel owner upload a video of up to 10 GiB directly to object storage (multipart, presigned URLs) without loading the API, pre-register it as a draft, process it automatically in a separate worker (metadata + thumbnail) through a queue, give it a unique public URL, and serve it by streaming (HTTP Range) and download.

---

## Step Implementations

### SI-03.1 — Dependencies, Configuration Namespaces, and Docker Compose

**Description:** Install queue and S3 dependencies, add `storage` and `queue` config namespaces, extend Joi validation and `.env.example`, and add Redis, MinIO, bucket-init and the video worker to Docker Compose.

**Technical actions:**

- Install in nestjs-project: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `bullmq`, `@nestjs/bullmq`, `ioredis` (ranges in `library-refs.md`)
- Create `src/config/storage.config.ts` — `registerAs('storage', ...)` with `endpoint` (`S3_ENDPOINT`), `publicEndpoint` (`S3_PUBLIC_ENDPOINT`), `region` (`S3_REGION`, default `us-east-1`), `accessKeyId`, `secretAccessKey`, `bucket` (`S3_BUCKET`, default `streamtube`), `forcePathStyle` (`S3_FORCE_PATH_STYLE`, default `true`)
- Create `src/config/queue.config.ts` — `registerAs('queue', ...)` with `redisHost` (`REDIS_HOST`, default `redis`) and `redisPort` (`REDIS_PORT`, default `6379`)
- Update `src/config/env.validation.ts` and `.env.example` with all new variables
- Update `compose.yaml`: services `redis`, `minio` (ports 9000/9001), `minio-init` (one-shot `mc` creating the bucket), `video-worker` (build `Dockerfile.worker`, same volume as the API, runs the worker entrypoint)
- Create `Dockerfile.worker` (Dockerfile.dev base + `ffmpeg`)
- Add npm scripts `start:worker:dev` and `start:worker:prod`

**Dependencies:** None

**Acceptance criteria:**

- Application fails to boot when `S3_ENDPOINT` or credentials are missing (Joi error)
- `docker compose up -d` brings up `db`, `redis`, `minio`, `mailpit`, `nestjs-api` and `video-worker`; `minio-init` exits 0 after creating the bucket

---

### SI-03.2 — Video Domain Exceptions

**Description:** Add domain exceptions for the video flows, mapped by the existing `DomainExceptionFilter`.

**Technical actions:**

- Extend `src/common/exceptions/domain.exception.ts` with the exceptions in the Error Catalog
- Add cases to `domain-exception.filter.spec.ts`

**Dependencies:** None

**Acceptance criteria:**

- Each exception carries the `errorCode` and `httpStatus` from the Error Catalog and is rendered as `{ statusCode, error, message }`

---

### SI-03.3 — Video Entity and Migration

**Description:** Create the `Video` entity linked to `Channel` and the migration creating the `videos` table and status enum.

**Technical actions:**

- Create `src/videos/entities/video.entity.ts` (see Data Model)
- Create migration `src/database/migrations/<ts>-CreateVideos.ts` (enum type, table, unique index on `public_id`, index on `(channel_id)`, FK to `channels`)
- Update `cleanAllTables` in `src/test/create-test-data-source.ts` to delete from `videos` before `channels`
- Add `Video` to the entity lists used by existing integration specs where `cleanAllTables` runs

**Dependencies:** SI-03.1

**Acceptance criteria:**

- Migration runs up and down cleanly (covered by the migration runner spec pattern)
- `public_id` is unique; deleting a channel with videos is blocked by the FK

---

### SI-03.4 — Storage Module

**Description:** Encapsulate every S3 interaction in a `StorageService` (the only component that talks to S3, like `llm.py`-style isolation).

**Technical actions:**

- Create `src/storage/storage.module.ts`, `storage.service.ts`, `storage.constants.ts`, `storage.types.ts`
- Two `S3Client` instances: internal (`endpoint`) and signer (`publicEndpoint`)
- Methods: `createMultipartUpload(key, contentType)`, `presignUploadPart(key, uploadId, partNumber)`, `completeMultipartUpload(key, uploadId, parts)`, `abortMultipartUpload(key, uploadId)`, `headObject(key)`, `getObjectRange(key, range?)`, `putObject(key, body, contentType)`, `presignGetObject(key)` (internal endpoint, used by the worker), `ensureBucket()`
- Translate SDK errors to domain exceptions (`UPLOAD_NOT_FOUND`, `STORAGE_UNAVAILABLE`)

**Dependencies:** SI-03.1, SI-03.2

**Acceptance criteria:**

- Against MinIO from Compose: create → presign part → PUT part → complete → head returns the object size

---

### SI-03.5 — Public ID Generator and Channel Lookup

**Description:** Provide the unique URL identifier generator and the channel-by-user lookup required for ownership.

**Technical actions:**

- Create `src/videos/utils/public-id.util.ts` — `generatePublicId()` (11 chars, base62, `crypto.randomInt`)
- Add `ChannelsService.findByUserId(userId)` returning the channel or `null`

**Dependencies:** SI-03.3

**Acceptance criteria:**

- IDs are 11 chars in `[0-9A-Za-z]`; 10 000 generated IDs contain no collisions in tests
- `findByUserId` returns the user's channel

---

### SI-03.6 — Start Upload (Draft Pre-registration)

**Description:** `POST /videos/uploads` validates the declared file, creates the draft `Video`, starts the S3 multipart upload and returns what the client needs to upload parts.

**Technical actions:**

- DTO `InitUploadDto` (`filename`, `contentType` starting with `video/`, `sizeBytes` 1…10 GiB)
- `VideosService.initUpload(userId, dto)`: resolve channel → generate unique `public_id` (retry on unique violation) → `createMultipartUpload` → save draft with `source_key`, `upload_id`, `size_bytes`, `title` = filename without extension
- Compute `partSize` (64 MiB) and `totalParts = ceil(size / partSize)`
- If the DB save fails after creating the multipart upload, abort it (compensation)

**Dependencies:** SI-03.3, SI-03.4, SI-03.5

**Acceptance criteria:**

- Returns 201 with `videoId`, `publicId`, `uploadId`, `partSize`, `totalParts`, `status: "draft"`
- `sizeBytes` above 10 GiB → 400 `FILE_TOO_LARGE`; non-video content type → 400 validation error

---

### SI-03.7 — Presigned Part URLs

**Description:** `POST /videos/:id/uploads/parts` signs URLs for the requested part numbers.

**Technical actions:**

- DTO `PartUrlsDto` (`partNumbers`: int array, 1…`totalParts`, max 50 per call)
- Owner check, status must be `draft`
- `StorageService.presignUploadPart` per number (expires in 1h)

**Dependencies:** SI-03.6

**Acceptance criteria:**

- Returns `{ urls: [{ partNumber, url }] }`; PUT of bytes to a URL stores a part on MinIO
- Non-owner → 403; not draft → 409 `INVALID_VIDEO_STATE`; part number out of range → 400

---

### SI-03.8 — Complete Upload and Enqueue Processing

**Description:** `POST /videos/:id/uploads/complete` completes the multipart upload, moves the video to `processing` and publishes the processing job.

**Technical actions:**

- DTO `CompleteUploadDto` (`parts`: `[{ partNumber, etag }]`)
- Owner check, status `draft`; `completeMultipartUpload`; verify object size with `headObject` equals declared size
- Transactionally set `status = processing`, `upload_id = null`; then add job `process-video` to queue `video-processing` with `jobId = videoId` (idempotent enqueue), attempts 3, exponential backoff
- If enqueue fails, revert status to `draft` is NOT done — mark `error` with message and return 503 (see Error Catalog)

**Dependencies:** SI-03.6, SI-03.7

**Acceptance criteria:**

- Returns 202 `{ videoId, publicId, status: "processing" }`
- Calling complete twice → second call 409 `INVALID_VIDEO_STATE`
- A job with the payload in Events/Messages exists in Redis

---

### SI-03.9 — Abort Upload

**Description:** `DELETE /videos/:id/uploads` aborts the multipart upload and removes the draft.

**Technical actions:**

- Owner check, status `draft`; `abortMultipartUpload`; delete the row

**Dependencies:** SI-03.6

**Acceptance criteria:**

- Returns 204; the video no longer exists; `processing`/`ready` videos → 409 `INVALID_VIDEO_STATE`

---

### SI-03.10 — Video Worker (Metadata and Thumbnail)

**Description:** A separate process consumes `video-processing`, extracts metadata with `ffprobe`, generates a JPEG thumbnail with `ffmpeg`, and updates the video.

**Technical actions:**

- Create `src/worker/worker.module.ts`, `src/worker.ts` (`NestFactory.createApplicationContext`), `src/worker/video-processing.processor.ts` (`@Processor('video-processing')`), `src/worker/ffmpeg.service.ts`
- Processor: load video → `presignGetObject(source_key)` → `ffprobe` (JSON) → pick thumbnail timestamp (10% of duration, min 1s, 0 if shorter) → `ffmpeg` frame to a temp file → `putObject(thumbnail_key)` → save `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `bitrate`, `format_name`, `thumbnail_key`, `status = ready`
- On failure: rethrow so BullMQ retries; on the last attempt (`@OnWorkerEvent('failed')` with `attemptsMade >= attempts`) set `status = error`, `error_message`
- Child processes use `spawn` with argument arrays (no shell), a timeout, and bounded stdout size

**Dependencies:** SI-03.4, SI-03.8

**Acceptance criteria:**

- After complete, a valid video becomes `ready` with duration > 0 and a thumbnail object in storage
- A corrupt file ends in `error` after 3 attempts with `error_message` set; the API process is unaffected

---

### SI-03.11 — Video Details

**Description:** `GET /videos/:publicId` returns the video; public for `ready`, owner-only otherwise.

**Technical actions:**

- `@Public()` route with optional authentication context: owner of a non-ready video sees it; others get 404
- Response includes `streamUrl`, `downloadUrl` and `thumbnailUrl` (API paths)
- `GET /videos/:publicId/thumbnail` streams the thumbnail (public, `ready` only)

**Dependencies:** SI-03.10

**Acceptance criteria:**

- `ready` video → 200 for anonymous users; non-ready → 404 for non-owners, 200 for the owner

---

### SI-03.12 — Streaming with HTTP Range

**Description:** `GET /videos/:publicId/stream` serves the source with Range support.

**Technical actions:**

- `src/videos/utils/range.util.ts` — `parseRange(header, size)` returning `{ start, end }`, `null` (no range) or throwing on invalid/unsatisfiable
- Without `Range`: `200` full stream; with valid `Range`: `206` + `Content-Range`; invalid → `416` with `Content-Range: bytes */<size>`
- Always `Accept-Ranges: bytes`; stream is piped (no buffering); abort the S3 stream when the client disconnects

**Dependencies:** SI-03.11

**Acceptance criteria:**

- `Range: bytes=0-1023` → 206 with exactly 1024 bytes
- Non-ready video → 404; unsatisfiable range → 416

---

### SI-03.13 — Download

**Description:** `GET /videos/:publicId/download` serves the file as an attachment.

**Technical actions:**

- Same pipeline as streaming, `Content-Disposition: attachment; filename*=UTF-8''<encoded title+ext>`, honoring `Range` for resumable downloads

**Dependencies:** SI-03.12

**Acceptance criteria:**

- 200 with `Content-Disposition: attachment`; body length equals `size_bytes`

---

### SI-03.14 — Documentation and Contract Files

**Description:** Update `CLAUDE.md` files, `api.http`, README and OpenAPI export so documentation matches the code.

**Technical actions:**

- Update root and `nestjs-project/CLAUDE.md` (architecture: queue = BullMQ/Redis; videos module; worker; storage; new commands and env)
- Add the new endpoints to `api.http`
- Document in `progress.md` which tests were written and that they were **not executed** in this delivery

**Dependencies:** SI-03.13

**Acceptance criteria:**

- Every file path and command cited in `CLAUDE.md` exists

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, generated | Internal id |
| public_id | varchar(11) | unique, not null | URL identifier |
| channel_id | uuid | FK → channels.id, not null, indexed | Owner channel |
| title | varchar(150) | not null | Defaults to file name without extension |
| original_filename | varchar(255) | not null | |
| content_type | varchar(100) | not null | e.g. `video/mp4` |
| size_bytes | bigint | not null | Declared at init, verified at complete (stored as string in TypeORM) |
| status | enum `draft`,`processing`,`ready`,`error` | not null, default `draft` | |
| source_key | varchar(255) | not null | `videos/<id>/source` |
| thumbnail_key | varchar(255) | nullable | `videos/<id>/thumbnail.jpg` |
| upload_id | varchar(255) | nullable | S3 multipart upload id while `draft` |
| duration_seconds | numeric(10,3) | nullable | |
| width / height | int | nullable | |
| video_codec / audio_codec / format_name | varchar(50) | nullable | |
| bitrate | bigint | nullable | bits per second |
| error_message | text | nullable | Set when `status = error` |
| created_at / updated_at | timestamp | not null | |

**Relations:** Video → Channel (many-to-one). **Indexes:** `(public_id)` unique, `(channel_id)`.

### API Contracts

#### POST /videos/uploads (SI-03.6)
Request: `{ "filename": "aula.mp4", "contentType": "video/mp4", "sizeBytes": 734003200 }`
Response 201: `{ "videoId": "uuid", "publicId": "aB3dE5fG7hJ", "uploadId": "…", "partSize": 67108864, "totalParts": 11, "status": "draft" }`

#### POST /videos/:id/uploads/parts (SI-03.7)
Request: `{ "partNumbers": [1, 2, 3] }`
Response 200: `{ "urls": [{ "partNumber": 1, "url": "http://localhost:9000/streamtube/videos/…?X-Amz-…" }] }`
The client `PUT`s the raw bytes of each part to its URL and reads the `ETag` response header.

#### POST /videos/:id/uploads/complete (SI-03.8)
Request: `{ "parts": [{ "partNumber": 1, "etag": "\"abc…\"" }] }`
Response 202: `{ "videoId": "uuid", "publicId": "aB3dE5fG7hJ", "status": "processing" }`

#### DELETE /videos/:id/uploads (SI-03.9)
Response 204.

#### GET /videos/:publicId (SI-03.11)
Response 200: `{ "publicId", "title", "status", "durationSeconds", "width", "height", "sizeBytes", "contentType", "streamUrl": "/videos/<publicId>/stream", "downloadUrl": "/videos/<publicId>/download", "thumbnailUrl": "/videos/<publicId>/thumbnail", "createdAt" }`

#### GET /videos/:publicId/stream (SI-03.12) · GET /videos/:publicId/download (SI-03.13) · GET /videos/:publicId/thumbnail
Headers in: `Range: bytes=start-end` (optional). Out: `200`/`206`, `Accept-Ranges`, `Content-Range`, `Content-Length`, `Content-Type`.

### Authorization Matrix

| Endpoint | Public | Authenticated | Notes |
|----------|--------|---------------|-------|
| POST /videos/uploads | | ✓ | Caller must have a channel |
| POST /videos/:id/uploads/parts | | ✓ owner | `:id` is the internal uuid |
| POST /videos/:id/uploads/complete | | ✓ owner | |
| DELETE /videos/:id/uploads | | ✓ owner | |
| GET /videos/:publicId | ✓ | | Non-ready: owner only (token optional) |
| GET /videos/:publicId/stream | ✓ | | `ready` only |
| GET /videos/:publicId/download | ✓ | | `ready` only |
| GET /videos/:publicId/thumbnail | ✓ | | `ready` only |

### Error Catalog

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| FILE_TOO_LARGE | 400 | File exceeds the 10 GiB limit | `sizeBytes` > 10 GiB at init |
| CHANNEL_NOT_FOUND | 404 | Channel not found for user | Caller has no channel |
| VIDEO_NOT_FOUND | 404 | Video not found | Unknown id, or non-ready video requested by a non-owner |
| VIDEO_FORBIDDEN | 403 | You do not own this video | Owner-only route by another user |
| INVALID_VIDEO_STATE | 409 | Operation not allowed in the current video state | e.g. complete on a non-draft video |
| UPLOAD_INCOMPLETE | 400 | Uploaded size does not match the declared size | Size mismatch at complete |
| INVALID_RANGE | 416 | Requested range not satisfiable | Bad `Range` header |
| STORAGE_UNAVAILABLE | 503 | Storage service unavailable | S3 errors |
| QUEUE_UNAVAILABLE | 503 | Processing queue unavailable | Enqueue fails (video marked `error`) |

### Events/Messages

**Queue:** `video-processing` (BullMQ on Redis) · **Job name:** `process-video` · **Job id:** `<videoId>` (idempotent enqueue)

Payload:
```json
{ "videoId": "uuid", "sourceKey": "videos/<videoId>/source" }
```
Options: `attempts: 3`, `backoff: { type: "exponential", delay: 5000 }`, `removeOnComplete: { age: 3600 }`, `removeOnFail: false`.

Producer: `VideosService` (API). Consumer: `VideoProcessingProcessor` (worker, concurrency 1 by default, configurable).
Outcome events: success → video `ready`; final failure → video `error` with `error_message`.

---

## Dependency Map

```
SI-03.1 (no deps)
├── SI-03.3
│   ├── SI-03.5
│   └── (with SI-03.4, SI-03.5) SI-03.6
└── SI-03.4 (also needs SI-03.2)

SI-03.2 (no deps)

SI-03.6
├── SI-03.7
│   └── SI-03.8
└── SI-03.9

SI-03.4 + SI-03.8
└── SI-03.10
    └── SI-03.11
        └── SI-03.12
            └── SI-03.13
                └── SI-03.14
```

Linearized order: SI-03.1 → SI-03.2 → SI-03.3 → SI-03.4 → SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8 → SI-03.9 → SI-03.10 → SI-03.11 → SI-03.12 → SI-03.13 → SI-03.14

## Deliverables

- [ ] Object storage (MinIO/S3) with bucket, multipart upload and presigned part URLs — files up to 10 GiB never pass through the API
- [ ] Draft video pre-registered when the upload starts
- [ ] Redis + BullMQ queue `video-processing` with retries and backoff
- [ ] Separate `video-worker` service (ffmpeg) extracting duration/metadata and generating a thumbnail
- [ ] Unique 11-char `public_id` per video
- [ ] Streaming with HTTP Range (206) and download with `Content-Disposition`
- [ ] Status lifecycle `draft → processing → ready | error` persisted
- [ ] Migration `CreateVideos`
- [ ] Tests written at unit, integration and e2e levels (execution pending)
- [ ] `CLAUDE.md` updated to the real state of the code
