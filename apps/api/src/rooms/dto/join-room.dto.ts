import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class JoinRoomDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  passcode?: string;

  @IsOptional()
  @IsString()
  @MinLength(10)
  @MaxLength(1024)
  inviteToken?: string;

  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  guestName?: string;
}
