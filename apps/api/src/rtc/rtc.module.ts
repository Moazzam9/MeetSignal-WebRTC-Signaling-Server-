import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RtcController } from './rtc.controller';
import { TurnCredentialsService } from './turn-credentials.service';

@Module({
  imports: [AuthModule],
  controllers: [RtcController],
  providers: [TurnCredentialsService],
  exports: [TurnCredentialsService],
})
export class RtcModule {}
