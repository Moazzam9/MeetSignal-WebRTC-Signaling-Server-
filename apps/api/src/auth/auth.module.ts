import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { InviteTokenService } from './invite-token.service';

@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController],
  providers: [AuthService, InviteTokenService, JwtAuthGuard],
  exports: [JwtModule, JwtAuthGuard, InviteTokenService],
})
export class AuthModule {}
