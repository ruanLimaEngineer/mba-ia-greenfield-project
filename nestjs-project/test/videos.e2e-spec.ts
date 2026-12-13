import * as http from 'node:http';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../src/videos/video-processing.types';
import { UPLOAD_PART_SIZE_BYTES, VideoStatus } from '../src/videos/video.types';

/**
 * Requires the Compose stack (db, redis, minio). The worker is NOT exercised
 * here (it needs ffmpeg): processing results are simulated by updating the row.
 */
describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let queue: Queue;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;

  const internalEndpoint = process.env.S3_ENDPOINT!;
  const FILE = Buffer.from('0123456789'.repeat(100)); // 1000 bytes, single (last) part

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    videos = dataSource.getRepository(Video);
    queue = moduleFixture.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    storage = moduleFixture.get(StorageService);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    await storage.ensureBucket();
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await app.close();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
  });

  async function registerAndLogin(email: string): Promise<string> {
    const authService = app.get(AuthService);
    const mailService = (authService as any).mailService;
    let token = '';
    jest
      .spyOn(mailService, 'sendConfirmationEmail')
      .mockImplementationOnce(async (_e: string, _n: string, t: string) => {
        token = t;
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password: 'password123' })
      .expect(201);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token })
      .expect(204);
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: 'password123' })
      .expect(200);
    return res.body.access_token as string;
  }

  /**
   * Presigned URLs are signed for the public endpoint (reachable from the host). Inside the
   * container we connect to MinIO by service name but keep the original Host header, otherwise
   * the signature would not match.
   */
  const putPresigned = (
    url: string,
    body: Buffer,
  ): Promise<{ status: number; etag: string | undefined }> =>
    new Promise((resolve, reject) => {
      const signed = new URL(url);
      const internal = new URL(internalEndpoint);
      const req = http.request(
        {
          host: internal.hostname,
          port: internal.port,
          path: `${signed.pathname}${signed.search}`,
          method: 'PUT',
          headers: { Host: signed.host, 'Content-Length': body.length },
        },
        (res) => {
          res.resume();
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              etag: res.headers.etag,
            }),
          );
        },
      );
      req.on('error', reject);
      req.end(body);
    });

  async function uploadWholeFile(
    token: string,
  ): Promise<{ videoId: string; publicId: string }> {
    const init = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${token}`)
      .send({
        filename: 'aula.mp4',
        contentType: 'video/mp4',
        sizeBytes: FILE.length,
      })
      .expect(201);

    const { videoId, publicId } = init.body;
    const parts = await request(app.getHttpServer())
      .post(`/videos/${videoId}/uploads/parts`)
      .set('Authorization', `Bearer ${token}`)
      .send({ partNumbers: [1] })
      .expect(200);

    const put = await putPresigned(parts.body.urls[0].url, FILE);
    expect(put.status).toBe(200);
    const etag = put.etag!;

    await request(app.getHttpServer())
      .post(`/videos/${videoId}/uploads/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts: [{ partNumber: 1, etag }] })
      .expect(202);

    return { videoId, publicId };
  }

  describe('upload flow', () => {
    it('pre-registers the video as a draft with a multipart upload id', async () => {
      const token = await registerAndLogin('owner@example.com');

      const init = await request(app.getHttpServer())
        .post('/videos/uploads')
        .set('Authorization', `Bearer ${token}`)
        .send({
          filename: 'aula.mp4',
          contentType: 'video/mp4',
          sizeBytes: FILE.length,
        })
        .expect(201);

      expect(init.body.status).toBe('draft');
      expect(init.body.publicId).toMatch(/^[0-9A-Za-z]{11}$/);
      expect(init.body.totalParts).toBe(1);
      const draft = await videos.findOneByOrFail({ id: init.body.videoId });
      expect(draft.status).toBe(VideoStatus.DRAFT);
      expect(draft.title).toBe('aula');
      expect(draft.upload_id).toBeTruthy();
    });

    it('moves to processing and publishes the job on complete', async () => {
      const token = await registerAndLogin('owner@example.com');

      const { videoId } = await uploadWholeFile(token);

      const video = await videos.findOneByOrFail({ id: videoId });
      expect(video.status).toBe(VideoStatus.PROCESSING);
      const job = await queue.getJob(videoId);
      expect(job?.name).toBe('process-video');
      expect(job?.data).toEqual({
        videoId,
        sourceKey: `videos/${videoId}/source`,
      });
    });

    it('assembles a real multipart upload with more than one part in storage', async () => {
      const token = await registerAndLogin('owner@example.com');
      const firstPart = Buffer.alloc(UPLOAD_PART_SIZE_BYTES, 'a'); // full 64 MiB part
      const sizeBytes = firstPart.length + FILE.length;

      const init = await request(app.getHttpServer())
        .post('/videos/uploads')
        .set('Authorization', `Bearer ${token}`)
        .send({ filename: 'longa.mp4', contentType: 'video/mp4', sizeBytes })
        .expect(201);
      expect(init.body.partSize).toBe(UPLOAD_PART_SIZE_BYTES);
      expect(init.body.totalParts).toBe(2);
      const { videoId, publicId } = init.body;

      const signed = await request(app.getHttpServer())
        .post(`/videos/${videoId}/uploads/parts`)
        .set('Authorization', `Bearer ${token}`)
        .send({ partNumbers: [1, 2] })
        .expect(200);
      expect(signed.body.urls).toHaveLength(2);

      const bodies = [firstPart, FILE];
      const parts: { partNumber: number; etag: string }[] = [];
      for (const { partNumber, url } of signed.body.urls as {
        partNumber: number;
        url: string;
      }[]) {
        const put = await putPresigned(url, bodies[partNumber - 1]);
        expect(put.status).toBe(200);
        parts.push({ partNumber, etag: put.etag! });
      }

      await request(app.getHttpServer())
        .post(`/videos/${videoId}/uploads/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts })
        .expect(202);
      expect((await videos.findOneByOrFail({ id: videoId })).status).toBe(
        VideoStatus.PROCESSING,
      );

      // The assembled object must keep part order: read across the part boundary.
      await videos.update(videoId, { status: VideoStatus.READY });
      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}/stream`)
        .set(
          'Range',
          `bytes=${UPLOAD_PART_SIZE_BYTES - 5}-${UPLOAD_PART_SIZE_BYTES + 4}`,
        )
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(206);

      expect(res.headers['content-range']).toBe(
        `bytes ${UPLOAD_PART_SIZE_BYTES - 5}-${UPLOAD_PART_SIZE_BYTES + 4}/${sizeBytes}`,
      );
      expect((res.body as Buffer).toString()).toBe('aaaaa01234');
    }, 60000);

    it('rejects completing twice with INVALID_VIDEO_STATE', async () => {
      const token = await registerAndLogin('owner@example.com');
      const { videoId } = await uploadWholeFile(token);

      const res = await request(app.getHttpServer())
        .post(`/videos/${videoId}/uploads/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [{ partNumber: 1, etag: '"x"' }] })
        .expect(409);

      expect(res.body.error).toBe('INVALID_VIDEO_STATE');
    });

    it('rejects files above 10 GiB with FILE_TOO_LARGE', async () => {
      const token = await registerAndLogin('owner@example.com');

      const res = await request(app.getHttpServer())
        .post('/videos/uploads')
        .set('Authorization', `Bearer ${token}`)
        .send({
          filename: 'x.mp4',
          contentType: 'video/mp4',
          sizeBytes: 10 * 1024 ** 3 + 1,
        })
        .expect(400);

      expect(res.body.error).toBe('FILE_TOO_LARGE');
    });

    it('rejects non-video content types and anonymous callers', async () => {
      const token = await registerAndLogin('owner@example.com');

      await request(app.getHttpServer())
        .post('/videos/uploads')
        .set('Authorization', `Bearer ${token}`)
        .send({
          filename: 'x.pdf',
          contentType: 'application/pdf',
          sizeBytes: 10,
        })
        .expect(400);
      await request(app.getHttpServer())
        .post('/videos/uploads')
        .send({ filename: 'x.mp4', contentType: 'video/mp4', sizeBytes: 10 })
        .expect(401);
    });

    it("forbids another user from touching someone else's upload", async () => {
      const owner = await registerAndLogin('owner@example.com');
      const other = await registerAndLogin('other@example.com');
      const init = await request(app.getHttpServer())
        .post('/videos/uploads')
        .set('Authorization', `Bearer ${owner}`)
        .send({ filename: 'a.mp4', contentType: 'video/mp4', sizeBytes: 10 })
        .expect(201);

      const res = await request(app.getHttpServer())
        .post(`/videos/${init.body.videoId}/uploads/parts`)
        .set('Authorization', `Bearer ${other}`)
        .send({ partNumbers: [1] })
        .expect(403);

      expect(res.body.error).toBe('VIDEO_FORBIDDEN');
    });

    it('aborts a draft upload and removes the video', async () => {
      const token = await registerAndLogin('owner@example.com');
      const init = await request(app.getHttpServer())
        .post('/videos/uploads')
        .set('Authorization', `Bearer ${token}`)
        .send({ filename: 'a.mp4', contentType: 'video/mp4', sizeBytes: 10 })
        .expect(201);

      await request(app.getHttpServer())
        .delete(`/videos/${init.body.videoId}/uploads`)
        .set('Authorization', `Bearer ${token}`)
        .expect(204);

      expect(await videos.findOneBy({ id: init.body.videoId })).toBeNull();
    });
  });

  describe('read, streaming and download', () => {
    async function readyVideo(): Promise<{
      publicId: string;
      token: string;
      videoId: string;
    }> {
      const token = await registerAndLogin('owner@example.com');
      const { videoId, publicId } = await uploadWholeFile(token);
      await storage.putObject(
        `videos/${videoId}/thumbnail.jpg`,
        Buffer.from('jpeg'),
        'image/jpeg',
      );
      await videos.update(videoId, {
        status: VideoStatus.READY,
        duration_seconds: '12.480',
        width: 1280,
        height: 720,
        thumbnail_key: `videos/${videoId}/thumbnail.jpg`,
      });
      return { publicId, token, videoId };
    }

    it('shows a ready video to anonymous users with unique stream/download URLs', async () => {
      const { publicId } = await readyVideo();

      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}`)
        .expect(200);

      expect(res.body).toMatchObject({
        publicId,
        status: 'ready',
        durationSeconds: 12.48,
        streamUrl: `/videos/${publicId}/stream`,
        downloadUrl: `/videos/${publicId}/download`,
      });
    });

    it('hides a processing video from anonymous users but shows it to the owner', async () => {
      const token = await registerAndLogin('owner@example.com');
      const { publicId } = await uploadWholeFile(token);

      await request(app.getHttpServer()).get(`/videos/${publicId}`).expect(404);
      const owner = await request(app.getHttpServer())
        .get(`/videos/${publicId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(owner.body.status).toBe('processing');
    });

    it('streams the full file with 200 and Accept-Ranges', async () => {
      const { publicId } = await readyVideo();

      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}/stream`)
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);

      expect(res.headers['accept-ranges']).toBe('bytes');
      expect(res.headers['content-type']).toContain('video/mp4');
      expect((res.body as Buffer).equals(FILE)).toBe(true);
    });

    it('serves partial content with 206 for a Range request', async () => {
      const { publicId } = await readyVideo();

      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}/stream`)
        .set('Range', 'bytes=10-19')
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(206);

      expect(res.headers['content-range']).toBe(`bytes 10-19/${FILE.length}`);
      expect(res.headers['content-length']).toBe('10');
      expect((res.body as Buffer).toString()).toBe(
        FILE.subarray(10, 20).toString(),
      );
    });

    it('returns 416 for an unsatisfiable Range', async () => {
      const { publicId } = await readyVideo();

      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}/stream`)
        .set('Range', 'bytes=5000-')
        .expect(416);

      expect(res.body.error).toBe('INVALID_RANGE');
    });

    it('downloads as an attachment', async () => {
      const { publicId } = await readyVideo();

      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}/download`)
        .expect(200);

      expect(res.headers['content-disposition']).toContain('attachment');
      expect(res.headers['content-disposition']).toContain('aula.mp4');
    });

    it('serves the thumbnail', async () => {
      const { publicId } = await readyVideo();

      const res = await request(app.getHttpServer())
        .get(`/videos/${publicId}/thumbnail`)
        .expect(200);

      expect(res.headers['content-type']).toContain('image/jpeg');
    });

    it('returns 404 for streaming a video that is not ready or unknown', async () => {
      const token = await registerAndLogin('owner@example.com');
      const { publicId } = await uploadWholeFile(token);

      await request(app.getHttpServer())
        .get(`/videos/${publicId}/stream`)
        .expect(404);
      await request(app.getHttpServer())
        .get('/videos/doesnotexist/stream')
        .expect(404);
    });
  });
});
