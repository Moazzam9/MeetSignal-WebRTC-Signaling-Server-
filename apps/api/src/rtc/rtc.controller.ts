import { Controller, Get, Query, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { IceServersResponse } from '@meetsignal/shared';
import type { AuthenticatedUser } from '../auth/auth.constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AllowGuestInvite } from '../auth/decorators/public.decorator';
import { InviteTokenService } from '../auth/invite-token.service';
import { TurnCredentialsService } from './turn-credentials.service';

@Controller('rtc')
export class RtcController {
  constructor(
    private readonly turnCredentialsService: TurnCredentialsService,
    private readonly inviteTokenService: InviteTokenService,
  ) {}

  @AllowGuestInvite()
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @Get('ice-servers')
  getIceServers(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('invite') inviteToken: string | undefined,
  ): IceServersResponse {
    if (user) {
      return this.turnCredentialsService.issueIceServers(`u_${user.id}`);
    }

    if (inviteToken && inviteToken.trim().length > 0) {
      const verified = this.inviteTokenService.verifyInvite(inviteToken.trim());
      return this.turnCredentialsService.issueIceServers(`g_${verified.jti}`);
    }

    throw new UnauthorizedException('Authentication or valid invite token required');
  }
}
