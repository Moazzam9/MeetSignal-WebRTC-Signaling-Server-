import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SignalingGateway } from './signaling.gateway';
import { SignalingService } from './signaling.service';

@Module({
  imports: [AuthModule],
  providers: [SignalingService, SignalingGateway],
  exports: [SignalingService, SignalingGateway],
})
export class SignalingModule {}
