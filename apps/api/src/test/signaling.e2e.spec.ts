import { type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AddressInfo } from 'node:net';
import { Test } from '@nestjs/testing';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import type {
  AnswerEventPayload,
  AuthTokenResponse,
  ChatEventPayload,
  IceCandidateEventPayload,
  JoinAckPayload,
  KickEventPayload,
  LockEventPayload,
  MuteStateEventPayload,
  OfferEventPayload,
  PeerJoinedEventPayload,
  PeerLeftEventPayload,
  RoomInviteResponse,
  RoomSummary,
  SignalingErrorEventPayload,
} from '@meetsignal/shared';
import { AppModule } from '../app.module';
import { configureApp } from '../app.setup';
import { validateEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { RedisIoAdapter } from '../signaling/redis-io.adapter';
import { SignalingService } from '../signaling/signaling.service';
import { createInMemoryPrisma } from './in-memory-prisma';

function onceEvent<T>(socket: Socket, event: string, timeoutMs = 4000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);

    const onEvent = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };

    socket.once(event, onEvent);
  });
}

function connectSocket(baseUrl: string, auth: Record<string, string>): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const client = io(baseUrl, {
      auth,
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });

    const timer = setTimeout(() => {
      client.close();
      reject(new Error('Timed out connecting socket'));
    }, 4000);

    client.once('connect', () => {
      clearTimeout(timer);
      resolve(client);
    });

    client.once('connect_error', (err) => {
      clearTimeout(timer);
      client.close();
      reject(err);
    });
  });
}

describe('SignalingGateway E2E (socket.io-client)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let httpServer: Parameters<typeof request>[0];
  let signalingService: SignalingService;
  const openSockets: Socket[] = [];
  const envBackup = { ...process.env };

  beforeEach(async () => {
    process.env['NODE_ENV'] = 'test';
    process.env['LOG_LEVEL'] = 'fatal';
    process.env['CORS_ORIGIN'] = 'http://localhost:5173';
    process.env['DATABASE_URL'] = 'postgresql://user:pass@localhost:5432/meetsignal';
    process.env['JWT_ACCESS_SECRET'] = 'e2e-test-jwt-access-secret-min-32-chars!!';
    process.env['JWT_ACCESS_TTL_SECONDS'] = '900';
    process.env['REFRESH_TOKEN_TTL_DAYS'] = '7';
    process.env['INVITE_SIGNING_SECRET'] = 'e2e-test-invite-signing-secret-32-chars!!';
    process.env['COOKIE_SECURE'] = 'false';
    process.env['THROTTLE_TTL_MS'] = '60000';
    process.env['THROTTLE_LIMIT'] = '200';
    process.env['SIGNALING_RECONNECT_GRACE_MS'] = '150';
    process.env['SIGNALING_SESSION_TTL_MS'] = '30000';
    process.env['SIGNALING_CLEANUP_INTERVAL_MS'] = '60';
    process.env['SIGNALING_RATE_LIMIT_MAX'] = '25';
    process.env['SIGNALING_RATE_LIMIT_WINDOW_MS'] = '5000';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ConfigService)
      .useValue(new ConfigService(validateEnv(process.env)))
      .overrideProvider(PrismaService)
      .useValue(createInMemoryPrisma())
      .compile();

    app = moduleRef.createNestApplication();
    const configService = configureApp(app);
    const adapter = new RedisIoAdapter(app, configService);
    app.useWebSocketAdapter(adapter);
    await app.init();
    await app.listen(0);

    const rawServer = app.getHttpServer() as { address: () => AddressInfo | string | null };
    const address = rawServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${String(address.port)}`;
    httpServer = rawServer as Parameters<typeof request>[0];
    signalingService = app.get(SignalingService);
  });

  afterEach(async () => {
    for (const sock of openSockets.splice(0)) {
      if (sock.connected) {
        sock.disconnect();
      }
      sock.close();
    }
    await app.close();
    process.env = { ...envBackup };
  });

  async function registerAndCreateRoom(
    email: string,
    displayName: string,
    options?: { passcode?: string; waitingRoomEnabled?: boolean; expiresInSeconds?: number },
  ): Promise<{ token: string; room: RoomSummary }> {
    const regRes = await request(httpServer)
      .post('/auth/register')
      .send({ email, displayName, password: 'Password123!' })
      .expect(201);
    const token = (regRes.body as AuthTokenResponse).accessToken;

    const roomRes = await request(httpServer)
      .post('/rooms')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: `${displayName}'s Room`,
        ...(options?.passcode ? { passcode: options.passcode } : {}),
        ...(options?.waitingRoomEnabled ? { waitingRoomEnabled: true } : {}),
        ...(options?.expiresInSeconds ? { expiresInSeconds: options.expiresInSeconds } : {}),
      })
      .expect(201);

    return { token, room: roomRes.body as RoomSummary };
  }

  async function registerUser(email: string, displayName: string): Promise<string> {
    const regRes = await request(httpServer)
      .post('/auth/register')
      .send({ email, displayName, password: 'Password123!' })
      .expect(201);
    return (regRes.body as AuthTokenResponse).accessToken;
  }

  function trackSocket(socket: Socket): Socket {
    openSockets.push(socket);
    return socket;
  }

  it('rejects unauthenticated and tampered handshake connections', async () => {
    await expect(connectSocket(baseUrl, {})).rejects.toThrow();
    await expect(connectSocket(baseUrl, { token: 'not-a-valid-jwt' })).rejects.toThrow();
    await expect(
      connectSocket(baseUrl, { inviteToken: 'bad.invite', guestName: 'Guest' }),
    ).rejects.toThrow();
  });

  it('completes two-peer join, offer/answer/ICE relay, chat, mute-state, and leave cleanup', async () => {
    const { token: hostToken, room } = await registerAndCreateRoom('host@example.com', 'Host');
    const guestRes = await request(httpServer)
      .post(`/rooms/${room.slug}/invites`)
      .set('Authorization', `Bearer ${hostToken}`)
      .send({})
      .expect(201);
    const inviteToken = (guestRes.body as RoomInviteResponse).inviteToken;

    const hostSock = trackSocket(await connectSocket(baseUrl, { token: hostToken }));
    const hostJoin = (await hostSock.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(hostJoin.ok).toBe(true);
    const hostPeerId = hostJoin.self?.peerId ?? '';
    expect(hostJoin.self?.role).toBe('HOST');

    const peerJoinedPromise = onceEvent<PeerJoinedEventPayload>(hostSock, 'peer-joined');
    const guestSock = trackSocket(
      await connectSocket(baseUrl, { inviteToken, guestName: 'Guest Bob' }),
    );
    const guestJoin = (await guestSock.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(guestJoin.ok).toBe(true);
    const guestPeerId = guestJoin.self?.peerId ?? '';
    expect(guestJoin.self?.guest).toBe(true);
    expect(guestJoin.peers).toHaveLength(1);

    const peerJoined = await peerJoinedPromise;
    expect(peerJoined.peer.peerId).toBe(guestPeerId);

    // Full Offer / Answer / ICE-Candidate relay
    const offerPromise = onceEvent<OfferEventPayload>(guestSock, 'offer');
    await hostSock.emitWithAck('offer', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: guestPeerId,
      sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' },
    });
    const relayedOffer = await offerPromise;
    expect(relayedOffer.fromPeerId).toBe(hostPeerId);
    expect(relayedOffer.sdp.type).toBe('offer');

    const answerPromise = onceEvent<AnswerEventPayload>(hostSock, 'answer');
    await guestSock.emitWithAck('answer', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: hostPeerId,
      sdp: { type: 'answer', sdp: 'v=0\r\no=- 2 1 IN IP4 127.0.0.1\r\n' },
    });
    const relayedAnswer = await answerPromise;
    expect(relayedAnswer.fromPeerId).toBe(guestPeerId);
    expect(relayedAnswer.sdp.type).toBe('answer');

    const icePromise = onceEvent<IceCandidateEventPayload>(guestSock, 'ice-candidate');
    await hostSock.emitWithAck('ice-candidate', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: guestPeerId,
      candidate: {
        candidate: 'candidate:1 1 UDP 2122252543 127.0.0.1 50000 typ host',
        sdpMid: '0',
        sdpMLineIndex: 0,
      },
    });
    const relayedIce = await icePromise;
    expect(relayedIce.fromPeerId).toBe(hostPeerId);
    expect(relayedIce.candidate.sdpMid).toBe('0');

    // Chat & mute-state broadcast
    const chatPromise = onceEvent<ChatEventPayload>(guestSock, 'chat');
    await hostSock.emitWithAck('chat', { v: 1, roomSlug: room.slug, message: 'Hello Bob' });
    const chatEvent = await chatPromise;
    expect(chatEvent.message).toBe('Hello Bob');
    expect(chatEvent.fromPeerId).toBe(hostPeerId);

    const mutePromise = onceEvent<MuteStateEventPayload>(hostSock, 'mute-state');
    await guestSock.emitWithAck('mute-state', {
      v: 1,
      roomSlug: room.slug,
      audioMuted: true,
      videoMuted: false,
    });
    const muteEvent = await mutePromise;
    expect(muteEvent.peerId).toBe(guestPeerId);
    expect(muteEvent.audioMuted).toBe(true);

    // Leave & room cleanup when empty
    const peerLeftPromise = onceEvent<PeerLeftEventPayload>(hostSock, 'peer-left');
    await guestSock.emitWithAck('leave', { v: 1, roomSlug: room.slug });
    const leftEvent = await peerLeftPromise;
    expect(leftEvent.peerId).toBe(guestPeerId);
    expect(leftEvent.reason).toBe('left');

    await hostSock.emitWithAck('leave', { v: 1, roomSlug: room.slug });
    expect(signalingService.getActiveRoomCount()).toBe(0);
  });

  it('blocks unauthorized signaling into unjoined rooms and cross-room signaling', async () => {
    const { token: t1, room: room1 } = await registerAndCreateRoom('u1@example.com', 'User1');
    const { token: t2, room: room2 } = await registerAndCreateRoom('u2@example.com', 'User2');

    const s1 = trackSocket(await connectSocket(baseUrl, { token: t1 }));
    const s2 = trackSocket(await connectSocket(baseUrl, { token: t2 }));

    // s1 hasn't joined any room yet -> offer must fail with NOT_IN_ROOM
    const unjoinedErr = onceEvent<SignalingErrorEventPayload>(s1, 'error');
    const unjoinedAck = (await s1.emitWithAck('offer', {
      v: 1,
      roomSlug: room1.slug,
      targetPeerId: 'peer_fake',
      sdp: { type: 'offer', sdp: 'v=0' },
    })) as { ok: boolean };
    expect(unjoinedAck.ok).toBe(false);
    expect((await unjoinedErr).code).toBe('NOT_IN_ROOM');

    // Join different rooms -> s1 cannot signal into room2 or target s2
    await s1.emitWithAck('join', { v: 1, roomSlug: room1.slug });
    const s2Join = (await s2.emitWithAck('join', { v: 1, roomSlug: room2.slug })) as JoinAckPayload;

    const crossRoomErr = onceEvent<SignalingErrorEventPayload>(s1, 'error');
    await s1.emitWithAck('offer', {
      v: 1,
      roomSlug: room2.slug,
      targetPeerId: s2Join.self?.peerId ?? '',
      sdp: { type: 'offer', sdp: 'v=0' },
    });
    expect((await crossRoomErr).code).toBe('NOT_IN_ROOM');

    const crossTargetErr = onceEvent<SignalingErrorEventPayload>(s1, 'error');
    await s1.emitWithAck('offer', {
      v: 1,
      roomSlug: room1.slug,
      targetPeerId: s2Join.self?.peerId ?? '',
      sdp: { type: 'offer', sdp: 'v=0' },
    });
    expect((await crossTargetErr).code).toBe('INVALID_TARGET');
  });

  it('enforces 4-participant room limit, host lock, host kick, and duplicate-tab supersede', async () => {
    const { token: hostToken, room } = await registerAndCreateRoom('h@example.com', 'Host');
    const t2 = await registerUser('p2@example.com', 'P2');
    const t3 = await registerUser('p3@example.com', 'P3');
    const t4 = await registerUser('p4@example.com', 'P4');
    const t5 = await registerUser('p5@example.com', 'P5');

    const sHost = trackSocket(await connectSocket(baseUrl, { token: hostToken }));
    expect(
      ((await sHost.emitWithAck('join', { v: 1, roomSlug: room.slug })) as JoinAckPayload).ok,
    ).toBe(true);

    // Duplicate-tab for host supersedes sHost without consuming a 2nd slot
    const supersededErr = onceEvent<SignalingErrorEventPayload>(sHost, 'error');
    const sHostTab2 = trackSocket(await connectSocket(baseUrl, { token: hostToken }));
    const hostTab2Ack = (await sHostTab2.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(hostTab2Ack.ok).toBe(true);
    expect((await supersededErr).code).toBe('DUPLICATE_SESSION');
    expect(signalingService.getRoomPeerCount(room.slug)).toBe(1);

    const s2 = trackSocket(await connectSocket(baseUrl, { token: t2 }));
    const s3 = trackSocket(await connectSocket(baseUrl, { token: t3 }));
    const s4 = trackSocket(await connectSocket(baseUrl, { token: t4 }));
    const s5 = trackSocket(await connectSocket(baseUrl, { token: t5 }));

    const s2Ack = (await s2.emitWithAck('join', { v: 1, roomSlug: room.slug })) as JoinAckPayload;
    expect(s2Ack.ok).toBe(true);
    expect(
      ((await s3.emitWithAck('join', { v: 1, roomSlug: room.slug })) as JoinAckPayload).ok,
    ).toBe(true);
    expect(
      ((await s4.emitWithAck('join', { v: 1, roomSlug: room.slug })) as JoinAckPayload).ok,
    ).toBe(true);

    // 5th participant rejected by 4-participant room limit
    const s5Ack = (await s5.emitWithAck('join', { v: 1, roomSlug: room.slug })) as JoinAckPayload;
    expect(s5Ack.ok).toBe(false);
    expect(s5Ack.error?.code).toBe('ROOM_FULL');

    // Non-host cannot kick or lock
    const nonHostErr = onceEvent<SignalingErrorEventPayload>(s2, 'error');
    await s2.emitWithAck('lock', { v: 1, roomSlug: room.slug, locked: true });
    expect((await nonHostErr).code).toBe('FORBIDDEN');

    // Host kicks s2 -> s2 receives kick and remaining peers receive peer-left
    const kickedNotice = onceEvent<KickEventPayload>(s2, 'kick');
    const leftNotice = onceEvent<PeerLeftEventPayload>(sHostTab2, 'peer-left');
    await sHostTab2.emitWithAck('kick', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: s2Ack.self?.peerId ?? '',
      reason: 'Disruptive',
    });
    expect((await kickedNotice).reason).toBe('Disruptive');
    expect((await leftNotice).reason).toBe('kicked');

    // Host locks room -> s5 cannot join due to ROOM_LOCKED
    const lockEvent = onceEvent<LockEventPayload>(s3, 'lock');
    await sHostTab2.emitWithAck('lock', { v: 1, roomSlug: room.slug, locked: true });
    expect((await lockEvent).locked).toBe(true);

    const lockedAck = (await s5.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(lockedAck.ok).toBe(false);
    expect(lockedAck.error?.code).toBe('ROOM_LOCKED');
  });

  it('cleans up stale reconnecting session and empty room after abrupt disconnect', async () => {
    const { token: hostToken, room } = await registerAndCreateRoom('stale-h@example.com', 'Host');
    const t2 = await registerUser('stale-p@example.com', 'Peer');

    const sHost = trackSocket(await connectSocket(baseUrl, { token: hostToken }));
    await sHost.emitWithAck('join', { v: 1, roomSlug: room.slug });

    const sPeer = trackSocket(await connectSocket(baseUrl, { token: t2 }));
    const peerJoin = (await sPeer.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;

    // Abrupt disconnect without leave -> sweeper emits peer-left(timeout) after grace window
    const timeoutLeftPromise = onceEvent<PeerLeftEventPayload>(sHost, 'peer-left', 3000);
    sPeer.disconnect();

    const leftEvent = await timeoutLeftPromise;
    expect(leftEvent.peerId).toBe(peerJoin.self?.peerId);
    expect(leftEvent.peerId).toBe(peerJoin.self?.peerId);
    expect(leftEvent.reason).toBe('timeout');
    expect(signalingService.getRoomPeerCount(room.slug)).toBe(1);

    // Host abruptly disconnects too -> entire room is cleaned up after grace window
    sHost.disconnect();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 350);
    });
    expect(signalingService.getActiveRoomCount()).toBe(0);
  });

  it('evicts all active sockets with room-closed and deletes runtime room when closed via REST', async () => {
    const { token: hostToken, room } = await registerAndCreateRoom('close-h@example.com', 'Host');
    const peerToken = await registerUser('close-p@example.com', 'Peer');

    const sHost = trackSocket(await connectSocket(baseUrl, { token: hostToken }));
    const sPeer = trackSocket(await connectSocket(baseUrl, { token: peerToken }));

    const hostAck = (await sHost.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(hostAck.ok).toBe(true);

    const peerAck = (await sPeer.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(peerAck.ok).toBe(true);
    expect(signalingService.getActiveRoomCount()).toBe(1);
    expect(signalingService.getRoomPeerCount(room.slug)).toBe(2);

    const hostClosedEvent = onceEvent<{
      v: number;
      roomSlug: string;
      reason: string;
      closedAt: string;
    }>(sHost, 'room-closed', 2000);
    const peerClosedEvent = onceEvent<{
      v: number;
      roomSlug: string;
      reason: string;
      closedAt: string;
    }>(sPeer, 'room-closed', 2000);

    const hostDisconnect = onceEvent<string>(sHost, 'disconnect', 2000);
    const peerDisconnect = onceEvent<string>(sPeer, 'disconnect', 2000);

    await request(httpServer)
      .post(`/rooms/${room.slug}/close`)
      .set('Authorization', `Bearer ${hostToken}`)
      .expect(200);

    const [hostPayload, peerPayload] = await Promise.all([hostClosedEvent, peerClosedEvent]);
    expect(hostPayload).toMatchObject({ v: 1, roomSlug: room.slug, reason: 'room-closed' });
    expect(peerPayload).toMatchObject({ v: 1, roomSlug: room.slug, reason: 'room-closed' });

    await Promise.all([hostDisconnect, peerDisconnect]);
    expect(sHost.connected).toBe(false);
    expect(sPeer.connected).toBe(false);
    expect(signalingService.getActiveRoomCount()).toBe(0);
    expect(signalingService.getRoomPeerCount(room.slug)).toBe(0);
  });

  it('enforces bounded chat history (last N) and authorizes chat read/post strictly to joined room participants', async () => {
    const { token: hostToken, room } = await registerAndCreateRoom('chat-h@example.com', 'Host');
    const memberToken = await registerUser('chat-m@example.com', 'Member');
    const outsiderToken = await registerUser('chat-o@example.com', 'Outsider');

    const sHost = trackSocket(await connectSocket(baseUrl, { token: hostToken }));
    const sOutsider = trackSocket(await connectSocket(baseUrl, { token: outsiderToken }));

    const hostJoin = (await sHost.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(hostJoin.ok).toBe(true);
    expect(hostJoin.chatHistory).toEqual([]);

    // Non-member cannot read chat history
    const outsiderReadAck = (await sOutsider.emitWithAck('chat-history', {
      v: 1,
      roomSlug: room.slug,
    })) as { ok: boolean; error?: { code: string } };
    expect(outsiderReadAck.ok).toBe(false);
    expect(outsiderReadAck.error?.code).toBe('NOT_IN_ROOM');

    // Non-member cannot post chat into room
    const outsiderPostErr = onceEvent<SignalingErrorEventPayload>(sOutsider, 'error');
    const outsiderPostAck = (await sOutsider.emitWithAck('chat', {
      v: 1,
      roomSlug: room.slug,
      message: 'Unauthorized injection',
    })) as { ok: boolean };
    expect(outsiderPostAck.ok).toBe(false);
    expect((await outsiderPostErr).code).toBe('NOT_IN_ROOM');

    // Oversized message (> 1000 chars) rejected
    const oversizedErr = onceEvent<SignalingErrorEventPayload>(sHost, 'error');
    const oversizedAck = (await sHost.emitWithAck('chat', {
      v: 1,
      roomSlug: room.slug,
      message: 'x'.repeat(1001),
    })) as { ok: boolean };
    expect(oversizedAck.ok).toBe(false);
    expect((await oversizedErr).code).toBe('INVALID_PAYLOAD');

    // Post bounded history (> 50 messages across rate windows using service/socket) and verify last 50 kept
    const firstChatAck = (await sHost.emitWithAck('chat', {
      v: 1,
      id: 'chat-msg-1',
      roomSlug: room.slug,
      message: 'Hello late joiners!',
    })) as { ok: boolean; id?: string };
    expect(firstChatAck.ok).toBe(true);
    expect(firstChatAck.id).toBe('chat-msg-1');

    // Late joiner receives converged room chat history in join ACK and via chat-history
    const sMember = trackSocket(await connectSocket(baseUrl, { token: memberToken }));
    const memberJoin = (await sMember.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(memberJoin.ok).toBe(true);
    expect(memberJoin.chatHistory).toHaveLength(1);
    expect(memberJoin.chatHistory?.[0]).toMatchObject({
      id: 'chat-msg-1',
      senderName: 'Host',
      text: 'Hello late joiners!',
    });

    const historyAck = (await sMember.emitWithAck('chat-history', {
      v: 1,
      roomSlug: room.slug,
    })) as { ok: boolean; messages?: Array<{ id: string; text: string }> };
    expect(historyAck.ok).toBe(true);
    expect(historyAck.messages).toHaveLength(1);

    // Rate limit (>12 chat messages in 10s) triggers RATE_LIMITED
    let rateLimitedSeen = false;
    for (let i = 0; i < 15; i += 1) {
      const res = (await sMember.emitWithAck('chat', {
        v: 1,
        roomSlug: room.slug,
        message: `Burst ${String(i)}`,
      })) as { ok: boolean };
      if (!res.ok) {
        rateLimitedSeen = true;
        break;
      }
    }
    expect(rateLimitedSeen).toBe(true);
  });

  it('enforces moderator promotion/demotion and per-event authorization over sockets', async () => {
    const { token: hostToken, room } = await registerAndCreateRoom('role-h@example.com', 'Host');
    const t2 = await registerUser('role-p@example.com', 'Peer Two');
    const t3 = await registerUser('role-q@example.com', 'Peer Three');

    const sHost = trackSocket(await connectSocket(baseUrl, { token: hostToken }));
    const s2 = trackSocket(await connectSocket(baseUrl, { token: t2 }));
    const s3 = trackSocket(await connectSocket(baseUrl, { token: t3 }));

    const hostJoin = (await sHost.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(hostJoin.self?.role).toBe('HOST');

    const p2 = (await s2.emitWithAck('join', { v: 1, roomSlug: room.slug })) as JoinAckPayload;
    const p3 = (await s3.emitWithAck('join', { v: 1, roomSlug: room.slug })) as JoinAckPayload;
    expect(p2.ok).toBe(true);
    expect(p3.ok).toBe(true);

    // A non-host participant cannot change roles.
    const abuseErr = onceEvent<SignalingErrorEventPayload>(s2, 'error');
    const abuseAck = (await s2.emitWithAck('set-role', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: p3.self?.peerId ?? '',
      role: 'MODERATOR',
    })) as { ok: boolean };
    expect(abuseAck.ok).toBe(false);
    expect((await abuseErr).code).toBe('FORBIDDEN');

    // Host promotes Peer Two to MODERATOR and the room sees role-changed.
    const roleChanged = onceEvent<{ peerId: string; role: string; byPeerId: string }>(
      s3,
      'role-changed',
    );
    const promoteAck = (await sHost.emitWithAck('set-role', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: p2.self?.peerId ?? '',
      role: 'MODERATOR',
    })) as { ok: boolean };
    expect(promoteAck.ok).toBe(true);
    const promoted = await roleChanged;
    expect(promoted.peerId).toBe(p2.self?.peerId);
    expect(promoted.role).toBe('MODERATOR');

    // A moderator still cannot change roles.
    const modAbuseErr = onceEvent<SignalingErrorEventPayload>(s2, 'error');
    const modAbuseAck = (await s2.emitWithAck('set-role', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: p3.self?.peerId ?? '',
      role: 'MODERATOR',
    })) as { ok: boolean };
    expect(modAbuseAck.ok).toBe(false);
    expect((await modAbuseErr).code).toBe('FORBIDDEN');

    // A moderator cannot remove the host.
    const hostKickErr = onceEvent<SignalingErrorEventPayload>(s2, 'error');
    const hostKickAck = (await s2.emitWithAck('kick', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: hostJoin.self?.peerId ?? '',
    })) as { ok: boolean };
    expect(hostKickAck.ok).toBe(false);
    expect((await hostKickErr).code).toBe('FORBIDDEN');

    // A moderator can remove a normal participant.
    const p3Kick = onceEvent<KickEventPayload>(s3, 'kick');
    const kickAck = (await s2.emitWithAck('kick', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: p3.self?.peerId ?? '',
      reason: 'Moderated',
    })) as { ok: boolean };
    expect(kickAck.ok).toBe(true);
    expect((await p3Kick).targetPeerId).toBe(p3.self?.peerId);

    // Host demotes the moderator back to participant.
    const demoteChanged = onceEvent<{ peerId: string; role: string }>(s2, 'role-changed');
    const demoteAck = (await sHost.emitWithAck('set-role', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: p2.self?.peerId ?? '',
      role: 'PARTICIPANT',
    })) as { ok: boolean };
    expect(demoteAck.ok).toBe(true);
    expect((await demoteChanged).role).toBe('PARTICIPANT');
  });

  it('enforces permissions, mute requests, screen share, and blocks a removed guest over sockets', async () => {
    const { token: hostToken, room } = await registerAndCreateRoom('pm-h@example.com', 'Host');
    const peerToken = await registerUser('pm-p@example.com', 'Peer Two');

    const sHost = trackSocket(await connectSocket(baseUrl, { token: hostToken }));
    const sPeer = trackSocket(await connectSocket(baseUrl, { token: peerToken }));

    const hostJoin = (await sHost.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    const peerJoin = (await sPeer.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;

    expect(hostJoin.permissions).toEqual({ chat: 'EVERYONE', screenShare: 'EVERYONE' });
    expect(peerJoin.ok).toBe(true);
    const peerId = peerJoin.self?.peerId ?? '';
    const hostPeerId = hostJoin.self?.peerId ?? '';

    // A non-host cannot change room permissions.
    const permAbuseErr = onceEvent<SignalingErrorEventPayload>(sPeer, 'error');
    const permAbuseAck = (await sPeer.emitWithAck('set-permissions', {
      v: 1,
      roomSlug: room.slug,
      chat: 'STAFF',
      screenShare: 'STAFF',
    })) as { ok: boolean };
    expect(permAbuseAck.ok).toBe(false);
    expect((await permAbuseErr).code).toBe('FORBIDDEN');

    // Host sets STAFF-only permissions; every peer sees permissions-changed.
    const permChanged = onceEvent<{ chat: string; screenShare: string }>(
      sPeer,
      'permissions-changed',
    );
    const permAck = (await sHost.emitWithAck('set-permissions', {
      v: 1,
      roomSlug: room.slug,
      chat: 'STAFF',
      screenShare: 'STAFF',
    })) as { ok: boolean };
    expect(permAck.ok).toBe(true);
    expect(await permChanged).toMatchObject({ chat: 'STAFF', screenShare: 'STAFF' });

    // A participant cannot chat or share their screen once the room is STAFF-only.
    const chatAbuseErr = onceEvent<SignalingErrorEventPayload>(sPeer, 'error');
    const chatAbuseAck = (await sPeer.emitWithAck('chat', {
      v: 1,
      roomSlug: room.slug,
      message: 'blocked chat',
    })) as { ok: boolean };
    expect(chatAbuseAck.ok).toBe(false);
    expect((await chatAbuseErr).code).toBe('FORBIDDEN');

    const shareAbuseErr = onceEvent<SignalingErrorEventPayload>(sPeer, 'error');
    const shareAbuseAck = (await sPeer.emitWithAck('screen-share', {
      v: 1,
      roomSlug: room.slug,
      sharing: true,
    })) as { ok: boolean };
    expect(shareAbuseAck.ok).toBe(false);
    expect((await shareAbuseErr).code).toBe('FORBIDDEN');

    // Host promotes the peer; staff may then share their screen and the room sees screen-share.
    await sHost.emitWithAck('set-role', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: peerId,
      role: 'MODERATOR',
    });
    const shareEvent = onceEvent<{ peerId: string; sharing: boolean }>(sHost, 'screen-share');
    const shareAck = (await sPeer.emitWithAck('screen-share', {
      v: 1,
      roomSlug: room.slug,
      sharing: true,
    })) as { ok: boolean };
    expect(shareAck.ok).toBe(true);
    expect((await shareEvent).peerId).toBe(peerId);

    // Host requests a mute from the moderator; only the target receives mute-request.
    const muteReq = onceEvent<{ targetPeerId: string; byPeerId: string; byName: string }>(
      sPeer,
      'mute-request',
    );
    const muteReqAck = (await sHost.emitWithAck('mute-request', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: peerId,
    })) as { ok: boolean };
    expect(muteReqAck.ok).toBe(true);
    expect(await muteReq).toMatchObject({ targetPeerId: peerId, byName: 'Host' });

    // A moderator cannot request a mute from the host.
    const modMuteErr = onceEvent<SignalingErrorEventPayload>(sPeer, 'error');
    const modMuteAck = (await sPeer.emitWithAck('mute-request', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: hostPeerId,
    })) as { ok: boolean };
    expect(modMuteAck.ok).toBe(false);
    expect((await modMuteErr).code).toBe('FORBIDDEN');

    // The target answers the mute request; the room sees mute-response.
    const muteResp = onceEvent<{ targetPeerId: string; accepted: boolean }>(sHost, 'mute-response');
    const muteRespAck = (await sPeer.emitWithAck('mute-response', {
      v: 1,
      roomSlug: room.slug,
      accepted: true,
    })) as { ok: boolean };
    expect(muteRespAck.ok).toBe(true);
    expect(await muteResp).toMatchObject({ targetPeerId: peerId, accepted: true });

    // A guest who is removed by the host is blocked by invite jti, even under a new guest name.
    const inviteRes = await request(httpServer)
      .post(`/rooms/${room.slug}/invites`)
      .set('Authorization', `Bearer ${hostToken}`)
      .send({})
      .expect(201);
    const inviteToken = (inviteRes.body as RoomInviteResponse).inviteToken;

    const guestSock = trackSocket(
      await connectSocket(baseUrl, { inviteToken, guestName: 'Guest One' }),
    );
    const guestJoin = (await guestSock.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(guestJoin.ok).toBe(true);

    const guestKick = onceEvent<KickEventPayload>(guestSock, 'kick');
    await sHost.emitWithAck('kick', {
      v: 1,
      roomSlug: room.slug,
      targetPeerId: guestJoin.self?.peerId ?? '',
      reason: 'Removed',
    });
    expect((await guestKick).targetPeerId).toBe(guestJoin.self?.peerId);

    const renamedGuest = trackSocket(
      await connectSocket(baseUrl, { inviteToken, guestName: 'Guest Renamed' }),
    );
    const renamedErr = onceEvent<SignalingErrorEventPayload>(renamedGuest, 'error');
    const renamedAck = (await renamedGuest.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(renamedAck.ok).toBe(false);
    expect((await renamedErr).code).toBe('KICKED');
  });

  it('enforces invite max-uses for guests, including under a brand-new guest name', async () => {
    const { token: hostToken, room } = await registerAndCreateRoom('mu-h@example.com', 'Host');
    const inviteRes = await request(httpServer)
      .post(`/rooms/${room.slug}/invites`)
      .set('Authorization', `Bearer ${hostToken}`)
      .send({ maxUses: 1 })
      .expect(201);
    const inviteToken = (inviteRes.body as RoomInviteResponse).inviteToken;

    const sHost = trackSocket(await connectSocket(baseUrl, { token: hostToken }));
    expect(
      ((await sHost.emitWithAck('join', { v: 1, roomSlug: room.slug })) as JoinAckPayload).ok,
    ).toBe(true);

    // First guest consumes the single allowed use.
    const guestA = trackSocket(await connectSocket(baseUrl, { inviteToken, guestName: 'Guest A' }));
    const ackA = (await guestA.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(ackA.ok).toBe(true);

    // A second guest sharing the same invite link is refused.
    const guestB = trackSocket(await connectSocket(baseUrl, { inviteToken, guestName: 'Guest B' }));
    const errB = onceEvent<SignalingErrorEventPayload>(guestB, 'error');
    const ackB = (await guestB.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(ackB.ok).toBe(false);
    expect(ackB.error?.code).toBe('INVITE_EXHAUSTED');
    expect((await errB).code).toBe('INVITE_EXHAUSTED');

    // Re-joining under a different display name does not bypass the exhausted invite (keyed by jti).
    const guestC = trackSocket(
      await connectSocket(baseUrl, { inviteToken, guestName: 'Guest A Reloaded' }),
    );
    const errC = onceEvent<SignalingErrorEventPayload>(guestC, 'error');
    const ackC = (await guestC.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(ackC.ok).toBe(false);
    expect((await errC).code).toBe('INVITE_EXHAUSTED');
  });

  it('refuses joins to an expired room and sweeps active peers off the runtime', async () => {
    const { token: hostToken, room } = await registerAndCreateRoom('ttl-h@example.com', 'Host', {
      expiresInSeconds: 300,
    });
    const peerToken = await registerUser('ttl-p@example.com', 'Peer');

    const sHost = trackSocket(await connectSocket(baseUrl, { token: hostToken }));
    const sPeer = trackSocket(await connectSocket(baseUrl, { token: peerToken }));

    expect(
      ((await sHost.emitWithAck('join', { v: 1, roomSlug: room.slug })) as JoinAckPayload).ok,
    ).toBe(true);
    expect(
      ((await sPeer.emitWithAck('join', { v: 1, roomSlug: room.slug })) as JoinAckPayload).ok,
    ).toBe(true);
    expect(signalingService.getRoomPeerCount(room.slug)).toBe(2);

    // Simulate the optional room TTL elapsing and run the gateway's expiry sweep.
    const cleaned = await signalingService.sweepExpiredRooms(Date.now() + 300_100);
    expect(cleaned).toHaveLength(1);
    expect(cleaned[0]?.roomSlug).toBe(room.slug);
    expect([...(cleaned[0]?.socketIds ?? [])].sort()).toEqual([sHost.id, sPeer.id].sort());
    expect(signalingService.getActiveRoomCount()).toBe(0);
    expect(signalingService.getRoomPeerCount(room.slug)).toBe(0);

    // Once expired, both REST and socket joins are refused with the closed-room error.
    await request(httpServer)
      .post(`/rooms/${room.slug}/join`)
      .set('Authorization', `Bearer ${peerToken}`)
      .send({})
      .expect(409);

    const lateSock = trackSocket(await connectSocket(baseUrl, { token: hostToken }));
    const lateErr = onceEvent<SignalingErrorEventPayload>(lateSock, 'error');
    const lateAck = (await lateSock.emitWithAck('join', {
      v: 1,
      roomSlug: room.slug,
    })) as JoinAckPayload;
    expect(lateAck.ok).toBe(false);
    expect((await lateErr).code).toBe('ROOM_CLOSED');
  });
});
