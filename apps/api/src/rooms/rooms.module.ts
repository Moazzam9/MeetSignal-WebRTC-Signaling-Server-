import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RateLimitService } from '../common/rate-limit.service';
import { SignalingModule } from '../signaling/signaling.module';
import { RoomsController } from './rooms.controller';
import { RoomsService } from './rooms.service';

@Module({
  imports: [AuthModule, SignalingModule],
  controllers: [RoomsController],
  providers: [RoomsService, RateLimitService],
  exports: [RoomsService],
})
export class RoomsModule {}
