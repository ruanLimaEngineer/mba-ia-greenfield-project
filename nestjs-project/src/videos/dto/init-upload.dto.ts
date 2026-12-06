import {
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

export class InitUploadDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename: string;

  @IsString()
  @Matches(/^video\/[\w.+-]+$/, {
    message: 'contentType must be a video/* media type',
  })
  @MaxLength(100)
  contentType: string;

  @IsInt()
  @Min(1)
  sizeBytes: number;
}
