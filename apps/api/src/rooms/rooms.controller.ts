import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type {
  AuditLogEntry,
  MeetingHistoryEntry,
  RoomInviteResponse,
  RoomJoinInfo,
  RoomJoinResponse,
  RoomSummary,
} from '@meetsignal/shared';
import type { AuthenticatedUser } from '../auth/auth.constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AllowGuestInvite } from '../auth/decorators/public.decorator';
import { CreateInviteDto } from './dto/create-invite.dto';
import { CreateRoomDto } from './dto/create-room.dto';
import { JoinRoomDto } from './dto/join-room.dto';
import { RoomsService } from './rooms.service';

@Controller('rooms')
export class RoomsController {
  constructor(private readonly roomsService: RoomsService) {}

  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Post()
  async createRoom(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: CreateRoomDto,
  ): Promise<RoomSummary> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.roomsService.createRoom(user, dto);
  }

  @Get()
  async listMyRooms(@CurrentUser() user: AuthenticatedUser | undefined): Promise<RoomSummary[]> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.roomsService.listMyRooms(user.id);
  }

  @Get('history')
  async meetingHistory(
    @CurrentUser() user: AuthenticatedUser | undefined,
  ): Promise<MeetingHistoryEntry[]> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.roomsService.listMeetingHistory(user.id);
  }

  @AllowGuestInvite()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Get(':slug')
  async getJoinInfo(
    @Param('slug') slug: string,
    @Query('invite') inviteToken: string | undefined,
    @CurrentUser() user: AuthenticatedUser | undefined,
  ): Promise<RoomJoinInfo> {
    return this.roomsService.getJoinInfo(slug, user, inviteToken);
  }

  @AllowGuestInvite()
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @Post(':slug/join')
  async joinRoom(
    @Param('slug') slug: string,
    @Body() dto: JoinRoomDto,
    @CurrentUser() user: AuthenticatedUser | undefined,
  ): Promise<RoomJoinResponse> {
    return this.roomsService.joinRoom(slug, user, dto);
  }

  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Post(':slug/invites')
  async createInvite(
    @Param('slug') slug: string,
    @Body() dto: CreateInviteDto,
    @CurrentUser() user: AuthenticatedUser | undefined,
  ): Promise<RoomInviteResponse> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.roomsService.createInvite(slug, user, dto);
  }

  @Get(':slug/audit-logs')
  async auditLogs(
    @Param('slug') slug: string,
    @CurrentUser() user: AuthenticatedUser | undefined,
  ): Promise<AuditLogEntry[]> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.roomsService.getAuditLogs(slug, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post(':slug/close')
  async closeRoom(
    @Param('slug') slug: string,
    @CurrentUser() user: AuthenticatedUser | undefined,
  ): Promise<RoomSummary> {
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.roomsService.closeRoom(slug, user);
  }
}
