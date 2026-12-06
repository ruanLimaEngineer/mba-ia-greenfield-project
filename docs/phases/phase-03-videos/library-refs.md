---
kind: phase
name: phase-03-videos
generated: 2026-12-06
---

# phase-03-videos — Library References

> Versions were read from the npm registry (`npm view`). They were **not** cross-checked with context7 in this session — re-verify APIs against the official docs before the first install (see CLAUDE.md "Library Documentation Lookup").

| Library | Pinned range | Used for | Docs to consult | Notes |
|---------|--------------|----------|-----------------|-------|
| `bullmq` | `^6.7.12` | Queue / Worker / Job, retries, backoff | docs.bullmq.io | Peer deps listed by the registry: `ioredis`, `pg`, `redis` (optional alternatives). We use Redis via `ioredis`. |
| `@nestjs/bullmq` | `11.0.5` | `BullModule.forRootAsync`, `registerQueue`, `@Processor`, `@InjectQueue` | docs.nestjs.com/techniques/queues | A 12.x é ESM-only e quebra o Jest (CommonJS) do projeto; fixada na última 11.x (CJS). Peer: `@nestjs/core ^11` ok, `bullmq ^6` ok. |
| `ioredis` | `^5` | Redis connection used by BullMQ | github.com/redis/ioredis | Declared explicitly. |
| `@aws-sdk/client-s3` | `^3.1185.0` | `CreateMultipartUpload`, `UploadPart`, `CompleteMultipartUpload`, `AbortMultipartUpload`, `HeadObject`, `GetObject` (with `Range`), `PutObject`, `CreateBucket`/`HeadBucket` | docs.aws.amazon.com/AWSJavaScriptSDK/v3 | Use `forcePathStyle: true` for MinIO. |
| `@aws-sdk/s3-request-presigner` | `^3.1185.0` | `getSignedUrl` for `UploadPartCommand` and `GetObjectCommand` | same | Sign with the **public** endpoint client. |
| `ffmpeg` / `ffprobe` (system binaries) | distro package in `Dockerfile.worker` | Metadata (`ffprobe -show_format -show_streams`) and thumbnail (`ffmpeg -frames:v 1`) | ffmpeg.org/documentation.html | Called with `child_process.spawn`; no npm wrapper (fluent-ffmpeg is deprecated). |
| MinIO (`bitnamilegacy/minio`) and `bitnamilegacy/minio-client` images | `latest` in Compose | Local S3-compatible storage; `mc` creates the bucket | min.io/docs | Console on 9001. `minio/minio` and `minio/mc` are no longer pullable from Docker Hub and `quay.io/minio/*` requires login, so the legacy Bitnami images are used (data dir `/bitnami/minio/data`). Upload, ranged GET and download verified on this image. |
| Redis (`redis:7-alpine`) | 7.x | BullMQ backend | redis.io/docs | |

## Compatibility notes

- Node in `Dockerfile.dev` is `node:25.6.0-slim`; `Dockerfile.worker` uses the same base plus `ffmpeg`.
- AWS SDK v3 `UploadPartCommand` presigning: do not hoist `Content-Length`/checksum headers into the signature; the browser sets them.
- Multipart ETags returned by `PUT` must be sent back by the client (CORS on MinIO must expose `ETag`; MinIO's default API allows it).
