# phase-03-videos — Progress

**Status:** implemented — **verification pending** (nothing was executed in this delivery)
**SIs:** 14/14 implemented, 0/14 verified

> **Honesty note.** In this delivery no command was run: no `docker compose`, no `npm install`, no tests, no `tsc`, no `eslint`/`prettier`. Every "Tests" line below lists the tests that were **written** and states **not executed**. The Definition of Done (suite green + `npx tsc --noEmit` + `npm run lint`) has **not** been met yet.

## Known gaps to close before calling the phase done

- `package-lock.json` was not regenerated (new dependencies were added to `package.json` only) — run `docker compose exec nestjs-api npm install`.
- `npx tsc --noEmit`, `npm run lint` (auto-fix + Prettier formatting) and the full suite (`npm test -- --runInBand`, `npm run test:e2e`) were never run; expect to fix typing/format issues.
- `openapi.json` and `src/metadata.ts` (Swagger plugin metadata) were not regenerated for the new controller (`npm run openapi:export`).
- Library versions come from the npm registry, not from context7 (see `library-refs.md`); API usage of `@aws-sdk/*`, `bullmq` and `@nestjs/bullmq` must be re-checked against the installed versions.
- The worker image/command assumes `node_modules` already exists in the bind-mounted project (run `npm install` once in `nestjs-api`; `video-worker` restarts until it exists).
- Never exercised: real multipart upload against MinIO, ffprobe/ffmpeg against a real file, BullMQ retry/backoff, `Range` streaming. The `DELETE /videos/:id/uploads` and `GET` thumbnail paths have no e2e coverage beyond what is listed.
- Cleanup of abandoned drafts / orphan multipart uploads is deferred (not implemented).

### SI-03.1 — Dependencies, Configuration Namespaces, and Docker Compose
- **Status:** implemented
- **Tests:** none written (config/infra); not executed
- **Observations:** `storage.config.ts`, `queue.config.ts`, Joi schema, `.env.example`, `compose.yaml` (redis, minio, minio-init, video-worker), `Dockerfile.worker`, npm scripts `start:worker:dev|prod`. Compose not started.

### SI-03.2 — Video Domain Exceptions
- **Status:** implemented
- **Tests:** written, not executed — `domain-exception.filter.spec.ts` (8 new cases)
- **Observations:** added `INVALID_PART_NUMBER` (400) to the catalog during implementation (part number out of range is a 400, not a state error).

### SI-03.3 — Video Entity and Migration
- **Status:** implemented
- **Tests:** written, not executed — `video.entity.integration-spec.ts` (4), `migrations.integration-spec.ts` (updated to 3 migrations + unique `public_id` case)
- **Observations:** `cleanAllTables` deletes from `videos` only if the table exists, so existing integration specs that do not register `Video` keep working.

### SI-03.4 — Storage Module
- **Status:** implemented
- **Tests:** written, not executed — `storage.service.spec.ts` (5, SDK mocked; no MinIO integration spec written)
- **Observations:** `ensureBucket()` exists but is only called by the e2e spec; the bucket is normally created by `minio-init`.

### SI-03.5 — Public ID Generator and Channel Lookup
- **Status:** implemented
- **Tests:** written, not executed — `public-id.util.spec.ts` (2); no dedicated test for `ChannelsService.findByUserId`
- **Observations:** none

### SI-03.6 — Start Upload (Draft Pre-registration)
- **Status:** implemented
- **Tests:** written, not executed — `videos.service.spec.ts` (initUpload, 6), `videos.e2e-spec.ts`
- **Observations:** compensation path (abort + delete) when the second save fails is unit-tested only.

### SI-03.7 — Presigned Part URLs
- **Status:** implemented
- **Tests:** written, not executed — `videos.service.spec.ts` (presignParts, 5), `videos.e2e-spec.ts`
- **Observations:** none

### SI-03.8 — Complete Upload and Enqueue Processing
- **Status:** implemented
- **Tests:** written, not executed — `videos.service.spec.ts` (completeUpload, 4), `videos.e2e-spec.ts`
- **Observations:** when enqueue fails the video is marked `error` and 503 is returned (no revert to `draft`).

### SI-03.9 — Abort Upload
- **Status:** implemented
- **Tests:** written, not executed — `videos.service.spec.ts` (2), `videos.e2e-spec.ts` (1)
- **Observations:** none

### SI-03.10 — Video Worker (Metadata and Thumbnail)
- **Status:** implemented
- **Tests:** written, not executed — `ffmpeg.service.spec.ts` (8), `video-processing.service.spec.ts` (5), `video-processing.processor.spec.ts` (3)
- **Observations:** no test runs real `ffprobe`/`ffmpeg` or the BullMQ worker against Redis.

### SI-03.11 — Video Details
- **Status:** implemented
- **Tests:** written, not executed — `videos.service.spec.ts` (getVideo, 3), `optional-jwt-auth.guard.spec.ts` (3), `videos.e2e-spec.ts` (2)
- **Observations:** none

### SI-03.12 — Streaming with HTTP Range
- **Status:** implemented
- **Tests:** written, not executed — `range.util.spec.ts` (11), `videos.service.spec.ts` (openSource, 4), `videos.e2e-spec.ts` (3)
- **Observations:** multi-range requests are ignored (full resource served).

### SI-03.13 — Download
- **Status:** implemented
- **Tests:** written, not executed — `videos.e2e-spec.ts` (1)
- **Observations:** none

### SI-03.14 — Documentation and Contract Files
- **Status:** implemented
- **Tests:** none
- **Observations:** root and `nestjs-project/CLAUDE.md` updated, `api.http` extended. `docs/diagrams/software-arch.mermaid` still labels the queue "TBD" and was not edited.
