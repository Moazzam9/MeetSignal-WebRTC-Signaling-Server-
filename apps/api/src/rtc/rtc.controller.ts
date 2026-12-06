import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Logger,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { IceServersResponse } from '@meetsignal/shared';
import { z } from 'zod';
import type { AuthenticatedUser } from '../auth/auth.constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AllowGuestInvite } from '../auth/decorators/public.decorator';
import { InviteTokenService } from '../auth/invite-token.service';
import { MetricsService } from '../metrics/metrics.service';
import { TurnCredentialsService } from './turn-credentials.service';

const clientTelemetrySchema = z
  .object({
    kind: z.enum([
      'ice_failed',
      'offer_failed',
      'answer_failed',
      'ice_candidate_failed',
      'media_device_error',
    ]),
    roomSlug: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9_-]+$/i)
      .optional(),
    code: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9_.-]+$/i)
      .optional(),
    peerConnectionState: z
      .enum(['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed'])
      .optional(),
    iceConnectionState: z
      .enum(['new', 'checking', 'connected', 'completed', 'failed', 'disconnected', 'closed'])
      .optional(),
  })
  .strict();

@Controller('rtc')
export class RtcController {
  private readonly logger = new Logger(RtcController.name);

  constructor(
    private readonly turnCredentialsService: TurnCredentialsService,
    private readonly inviteTokenService: InviteTokenService,
    private readonly metricsService: MetricsService,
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

  @AllowGuestInvite()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Post('telemetry')
  recordClientTelemetry(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('invite') inviteToken: string | undefined,
    @Body() rawBody: unknown,
  ): { ok: boolean } {
    let actorKind: 'user' | 'guest';
    if (user) {
      actorKind = 'user';
    } else if (inviteToken && inviteToken.trim().length > 0) {
      this.inviteTokenService.verifyInvite(inviteToken.trim());
      actorKind = 'guest';
    } else {
      throw new UnauthorizedException('Authentication or valid invite token required');
    }

    const parsed = clientTelemetrySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException('Invalid client telemetry payload');
    }

    this.metricsService.incClientWebRtcError(parsed.data.kind);
    this.logger.warn(
      {
        actorKind,
        kind: parsed.data.kind,
        ...(parsed.data.roomSlug ? { roomSlug: parsed.data.roomSlug } : {}),
        ...(parsed.data.code ? { code: parsed.data.code } : {}),
        ...(parsed.data.peerConnectionState
          ? { peerConnectionState: parsed.data.peerConnectionState }
          : {}),
        ...(parsed.data.iceConnectionState
          ? { iceConnectionState: parsed.data.iceConnectionState }
          : {}),
      },
      'Client WebRTC diagnostic reported',
    );
    return { ok: true };
  }
}
