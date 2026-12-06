import { IsInt, IsOptional, Max, Min } from 'class-validator';

export class CreateInviteDto {
  @IsOptional()
  @IsInt()
  @Min(60)
  @Max(604800)
  expiresInSeconds?: number;
}
