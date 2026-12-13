import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { pipeline } from 'stream';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { InitUploadDto } from './dto/init-upload.dto';
import { PartUrlsDto } from './dto/part-urls.dto';
import {
  CompleteUploadResponseDto,
  InitUploadResponseDto,
  PartUrlsResponseDto,
  VideoResponseDto,
} from './dto/video-responses.dto';
import { MediaStream, VideosService } from './videos.service';

const errorSchema = { $ref: getSchemaPath(ApiErrorEnvelope) };

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post('uploads')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Pre-registers the video as a draft and starts an S3 multipart upload. The client then uploads each part directly to storage using presigned URLs.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created',
    type: InitUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or file too large',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Caller has no channel',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 503,
    description: 'Storage unavailable',
    schema: errorSchema,
  })
  initUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InitUploadDto,
  ): Promise<InitUploadResponseDto> {
    return this.videosService.initUpload(user.sub, dto);
  }

  @Post(':id/uploads/parts')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get presigned URLs for upload parts',
    description:
      'Returns one presigned PUT URL per requested part number. Send the raw part bytes to the URL and keep the returned ETag header.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned URLs',
    type: PartUrlsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or part number out of range',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 403,
    description: 'Video belongs to another channel',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not in draft state',
    schema: errorSchema,
  })
  presignParts(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PartUrlsDto,
  ): Promise<PartUrlsResponseDto> {
    return this.videosService.presignParts(user.sub, id, dto.partNumbers);
  }

  @Post(':id/uploads/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Complete the upload and start processing',
    description:
      'Completes the multipart upload, moves the video to processing and enqueues the processing job.',
  })
  @ApiResponse({
    status: 202,
    description: 'Processing started',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or size mismatch',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 403,
    description: 'Video belongs to another channel',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not in draft state',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 503,
    description: 'Storage or queue unavailable',
    schema: errorSchema,
  })
  completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    return this.videosService.completeUpload(user.sub, id, dto);
  }

  @Delete(':id/uploads')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Abort an upload',
    description: 'Aborts the multipart upload and removes the draft video.',
  })
  @ApiResponse({ status: 204, description: 'Upload aborted' })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 403,
    description: 'Video belongs to another channel',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not in draft state',
    schema: errorSchema,
  })
  abortUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.videosService.abortUpload(user.sub, id);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':publicId')
  @ApiOperation({
    summary: 'Get a video',
    description:
      'Public for ready videos. Videos that are not ready are visible only to the owner (send the access token).',
  })
  @ApiResponse({
    status: 200,
    description: 'Video details',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  getVideo(
    @Param('publicId') publicId: string,
    @CurrentUser() user?: JwtPayload,
  ): Promise<VideoResponseDto> {
    return this.videosService.getVideo(publicId, user?.sub);
  }

  @Public()
  @Get(':publicId/stream')
  @ApiOperation({
    summary: 'Stream a video',
    description:
      'Streams the video honoring the HTTP Range header (206 Partial Content).',
  })
  @ApiResponse({ status: 200, description: 'Full video' })
  @ApiResponse({ status: 206, description: 'Partial content' })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not ready',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 416,
    description: 'Range not satisfiable',
    schema: errorSchema,
  })
  async stream(
    @Param('publicId') publicId: string,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const media = await this.videosService.openSource(publicId, range);
    this.sendMedia(res, media);
  }

  @Public()
  @Get(':publicId/download')
  @ApiOperation({
    summary: 'Download a video',
    description:
      'Same as streaming but with Content-Disposition: attachment. Range is honored for resumable downloads.',
  })
  @ApiResponse({ status: 200, description: 'Full video as attachment' })
  @ApiResponse({ status: 206, description: 'Partial content' })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not ready',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 416,
    description: 'Range not satisfiable',
    schema: errorSchema,
  })
  async download(
    @Param('publicId') publicId: string,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const media = await this.videosService.openSource(publicId, range);
    this.sendMedia(res, media, true);
  }

  @Public()
  @Get(':publicId/thumbnail')
  @ApiOperation({
    summary: 'Get the video thumbnail',
    description: 'JPEG frame generated by the worker.',
  })
  @ApiResponse({ status: 200, description: 'Thumbnail image' })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not ready',
    schema: errorSchema,
  })
  async thumbnail(
    @Param('publicId') publicId: string,
    @Res() res: Response,
  ): Promise<void> {
    const media = await this.videosService.openThumbnail(publicId);
    this.sendMedia(res, media);
  }

  private sendMedia(
    res: Response,
    media: MediaStream,
    asAttachment = false,
  ): void {
    res.status(media.statusCode);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader(
      'Content-Type',
      media.contentType ?? 'application/octet-stream',
    );
    res.setHeader('Content-Length', String(media.contentLength));
    if (media.range) {
      res.setHeader(
        'Content-Range',
        `bytes ${media.range.start}-${media.range.end}/${media.totalSize}`,
      );
    }
    if (asAttachment) {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(media.filename)}`,
      );
    }
    // pipeline destroys the S3 stream if the client disconnects
    pipeline(media.body, res, () => undefined);
  }
}
