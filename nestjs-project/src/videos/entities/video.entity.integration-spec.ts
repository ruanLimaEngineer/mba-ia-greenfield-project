import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { VideoStatus } from '../video.types';
import { Video } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let channelId: string;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videos = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'video_owner@example.com', password: 'hashed' });
    const channel = await dataSource
      .getRepository(Channel)
      .save({ name: 'Owner', nickname: 'owner', user_id: user.id });
    channelId = channel.id;
  });

  const draft = (publicId: string): Partial<Video> => ({
    public_id: publicId,
    channel_id: channelId,
    title: 'Aula',
    original_filename: 'aula.mp4',
    content_type: 'video/mp4',
    size_bytes: '10737418240',
    source_key: 'videos/x/source',
  });

  it('defaults status to draft and keeps bigint sizes as strings', async () => {
    const saved = await videos.save(videos.create(draft('AAAAAAAAAAA')));
    const loaded = await videos.findOneByOrFail({ id: saved.id });

    expect(loaded.status).toBe(VideoStatus.DRAFT);
    expect(loaded.size_bytes).toBe('10737418240');
    expect(loaded.thumbnail_key).toBeNull();
  });

  it('enforces a unique public_id', async () => {
    await videos.save(videos.create(draft('BBBBBBBBBBB')));

    await expect(
      videos.save(videos.create(draft('BBBBBBBBBBB'))),
    ).rejects.toThrow();
  });

  it('requires an existing channel', async () => {
    await expect(
      videos.save(
        videos.create({
          ...draft('CCCCCCCCCCC'),
          channel_id: '00000000-0000-0000-0000-000000000000',
        }),
      ),
    ).rejects.toThrow();
  });

  it('stores processing results', async () => {
    const saved = await videos.save(videos.create(draft('DDDDDDDDDDD')));
    await videos.update(saved.id, {
      status: VideoStatus.READY,
      duration_seconds: '12.480',
      width: 1280,
      height: 720,
      thumbnail_key: 'videos/x/thumbnail.jpg',
    });

    const loaded = await videos.findOneByOrFail({ id: saved.id });
    expect(loaded.status).toBe(VideoStatus.READY);
    expect(loaded.duration_seconds).toBe('12.480');
    expect(loaded.width).toBe(1280);
  });
});
