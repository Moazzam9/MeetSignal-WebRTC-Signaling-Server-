import { type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AddressInfo } from 'node:net';
import { Test } from '@nestjs/testing';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import type {
  AnswerEventPayload,
  AuthTokenResponse,
  IceServersResponse,
  JoinAckPayload,
  OfferEventPayload,
  RoomInviteResponse,
  RoomSummary,
  SignalingErrorEventPayload,
} from '@meetsignal/shared';
import { AppModule } from '../app.module';
import { configureApp } from '../app.setup';
import { InviteTokenService } from '../auth/invite-token.service';
import { validateEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { RedisIoAdapter } from '../signaling/redis-io.adapter';
import { TurnCredentialsService } from '../rtc/turn-credentials.service';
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

function connectSocket(
  baseUrl: string,
  auth: Record<string, string>,
  extraHeaders: Record<string, string> = {},
): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const client = io(baseUrl, {
      auth,
      extraHeaders,
      transports: ['websocket'],
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 100,
      reconnectionDelayMax: 300,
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

describe('Stage 5 Resilience & Hardening (HTTP + Socket.IO)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let httpServer: Parameters<typeof request>[0];
  let inviteTokenService: InviteTokenService;
  let turnCredentialsService: TurnCredentialsService;
  const openSockets: Socket[] = [];
  const envBackup = { ...process.env };

  async function bootApp(envOverrides: Record<string, string> = {}): Promise<void> {
    process.env['NODE_ENV'] = 'test';
    process.env['LOG_LEVEL'] = 'fatal';
    process.env['CORS_ORIGIN'] = 'http://localhost:5173';
    process.env['DATABASE_URL'] = 'postgresql://user:pass@localhost:5432/meetsignal';
    process.env['JWT_ACCESS_SECRET'] = 'stage5-test-jwt-access-secret-32-chars!';
    process.env['JWT_ACCESS_TTL_SECONDS'] = '900';
    process.env['REFRESH_TOKEN_TTL_DAYS'] = '7';
    process.env['INVITE_SIGNING_SECRET'] = 'stage5-test-invite-secret-min-32-chars!';
    process.env['COOKIE_SECURE'] = 'false';
    process.env['THROTTLE_TTL_MS'] = '60000';
    process.env['THROTTLE_LIMIT'] = '100';
    process.env['SIGNALING_RECONNECT_GRACE_MS'] = '15000';
    process.env['SIGNALING_SESSION_TTL_MS'] = '60000';
    process.env['SIGNALING_CLEANUP_INTERVAL_MS'] = '5000';
    process.env['SIGNALING_RATE_LIMIT_MAX'] = '5';
    process.env['SIGNALING_RATE_LIMIT_WINDOW_MS'] = '5000';
    process.env['TURN_URLS'] = 'turn:turn.meetsignal.test:3478?transport=udp';
    process.env['TURN_SECRET'] = 'stage5-turn-hmac-secret-123456';
    process.env['TURN_TTL_SECONDS'] = '120';

    for (const [k, v] of Object.entries(envOverrides)) {
      if (v === '') {
        Reflect.deleteProperty(process.env, k);
      } else {
        process.env[k] = v;
      }
    }

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ConfigService)
      .useValue(new ConfigService(validateEnv(process.env)))
      .overrideProvider(PrismaService)
      .useValue(createInMemoryPrisma())
      .compile();

    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
    app = moduleRef.createNestApplication({ bodyParser: false });
    const configService = configureApp(app);
    const redisIoAdapter = new RedisIoAdapter(app, configService);
    app.useWebSocketAdapter(redisIoAdapter);

    await app.listen(0);
    const addr = (app.getHttpServer() as { address: () => AddressInfo }).address();
    baseUrl = `http://127.0.0.1:${String(addr.port)}`;
    httpServer = app.getHttpServer() as Parameters<typeof request>[0];
    inviteTokenService = app.get(InviteTokenService);
    turnCredentialsService = app.get(TurnCredentialsService);
  }

  afterEach(async () => {
    for (const sock of openSockets) {
      sock.disconnect();
    }
    openSockets.length = 0;
    await app.close();
    process.env = { ...envBackup };
  });

  async function registerAndCreateRoom(): Promise<{
    token: string;
    slug: string;
    inviteToken: string;
  }> {
    const reg = await request(httpServer)
      .post('/auth/register')
      .send({
        email: 'alice@stage5.test',
        displayName: 'Alice',
        password: 'StrongPassword123!',
      })
      .expect(201);
    const { accessToken } = reg.body as AuthTokenResponse;

    const roomRes = await request(httpServer)
      .post('/rooms')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ title: 'Hardening Room' })
      .expect(201);
    const room = roomRes.body as RoomSummary;

    const invRes = await request(httpServer)
      .post(`/rooms/${room.slug}/invites`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({})
      .expect(201);
    const inv = invRes.body as RoomInviteResponse;

    return { token: accessToken, slug: room.slug, inviteToken: inv.inviteToken };
  }

  it('issues time-limited TURN credentials for authenticated users & guests, and rejects unauthenticated or expired tokens', async () => {
    await bootApp();
    const { token, inviteToken } = await registerAndCreateRoom();

    await request(httpServer).get('/rtc/ice-servers').expect(401);

    const userIceRes = await request(httpServer)
      .get('/rtc/ice-servers')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const userIce = userIceRes.body as IceServersResponse;
    expect(userIce.turnConfigured).toBe(true);
    expect(userIce.ttlSeconds).toBe(120);
    expect(userIce.iceServers).toHaveLength(2);
    const turnCred = userIce.iceServers[1];
    expect(
      turnCredentialsService.verifyTurnCredentials(
        turnCred?.username ?? '',
        turnCred?.credential ?? '',
      ).valid,
    ).toBe(true);

    const guestIceRes = await request(httpServer)
      .get(`/rtc/ice-servers?invite=${encodeURIComponent(inviteToken)}`)
      .expect(200);
    expect((guestIceRes.body as IceServersResponse).turnConfigured).toBe(true);

    const expiredInvite = inviteTokenService.signInvite({
      roomId: 'room-1',
      slug: 'room-1',
      expiresInSeconds: -10,
    }).inviteToken;
    await request(httpServer)
      .get(`/rtc/ice-servers?invite=${encodeURIComponent(expiredInvite)}`)
      .expect(401);
  });

  it('enforces correlation IDs, 32KB JSON payload size limits, security headers, and HTTP rate limiting', async () => {
    await bootApp();

    const corrRes = await request(httpServer)
      .get('/health')
      .set('X-Correlation-Id', 'corr-trace-987654')
      .expect(200);
    expect(corrRes.headers['x-correlation-id']).toBe('corr-trace-987654');
    expect(corrRes.headers['referrer-policy']).toBe('no-referrer');
    const csp = corrRes.headers['content-security-policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src 'self' wss: ws:");
    expect(csp).toContain("frame-ancestors 'none'");

    const oversizedPayload = {
      email: 'big@example.com',
      password: 'x'.repeat(40 * 1024),
    };
    await request(httpServer).post('/auth/login').send(oversizedPayload).expect(413);

    // Trigger endpoint-level @Throttle(limit: 10) on /auth/login
    let hit429 = false;
    for (let i = 0; i < 12; i += 1) {
      const res = await request(httpServer)
        .post('/auth/login')
        .send({ email: 'nobody@example.com', password: 'wrong-password-123' });
      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });

  it('recovers automatically when Socket.IO transport drops mid-call, supports application resume + ICE restart relay, enforces WS throttling, and exposes live /metrics', async () => {
    await bootApp();
    const { token, slug, inviteToken } = await registerAndCreateRoom();

    const host = await connectSocket(
      baseUrl,
      { token },
      { 'x-correlation-id': 'ws-host-corr-111' },
    );
    const guest = await connectSocket(
      baseUrl,
      { inviteToken, guestName: 'Guest Bob' },
      { 'x-correlation-id': 'ws-guest-corr-222' },
    );
    openSockets.push(host, guest);

    const hostJoin = (await host.emitWithAck('join', {
      v: 1,
      roomSlug: slug,
    })) as JoinAckPayload;
    expect(hostJoin.ok).toBe(true);

    const peerJoinedPromise = onceEvent<{ peer: { peerId: string } }>(host, 'peer-joined');
    const guestJoin = (await guest.emitWithAck('join', {
      v: 1,
      roomSlug: slug,
    })) as JoinAckPayload;
    expect(guestJoin.ok).toBe(true);
    await peerJoinedPromise;

    const hostPeerId = hostJoin.self?.peerId ?? '';
    const guestPeerId = guestJoin.self?.peerId ?? '';
    const originalGuestSocketId = guest.id;

    // Ensure at least one room event/packet precedes drop so Socket.IO offset tracking is active
    const initMutePromise = onceEvent<{ audioMuted: boolean }>(guest, 'mute-state');
    host.emit('mute-state', {
      v: 1,
      roomSlug: slug,
      audioMuted: true,
      videoMuted: false,
    });
    await initMutePromise;

    // 1. Abruptly kill guest underlying WebSocket transport mid-call; emit an event while offline
    const recoveredPromise = new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Guest socket failed to reconnect automatically'));
      }, 6000);
      guest.once('connect', () => {
        clearTimeout(timer);
        resolve(guest.recovered);
      });
    });
    const missedMutePromise = onceEvent<{ audioMuted: boolean }>(guest, 'mute-state');

    const transport = guest.io.engine.transport as unknown as { ws?: { terminate: () => void } };
    if (transport.ws) {
      transport.ws.terminate();
    } else {
      guest.io.engine.close();
    }

    // Host sends mute-state while guest is temporarily disconnected
    await new Promise((r) => setTimeout(r, 40));
    host.emit('mute-state', {
      v: 1,
      roomSlug: slug,
      audioMuted: false,
      videoMuted: false,
    });

    const wasRecovered = await recoveredPromise;
    expect(wasRecovered).toBe(true);
    expect(guest.id).toBe(originalGuestSocketId);
    expect((await missedMutePromise).audioMuted).toBe(false);

    // 2. Application-level resume (e.g., fresh socket reconnect within grace window) + ICE restart relay
    guest.disconnect();
    const guestFresh = await connectSocket(baseUrl, { inviteToken, guestName: 'Guest Bob' });
    openSockets.push(guestFresh);

    const resumeAck = (await guestFresh.emitWithAck('join', {
      v: 1,
      roomSlug: slug,
    })) as JoinAckPayload;
    expect(resumeAck.ok).toBe(true);
    expect(resumeAck.resumed).toBe(true);
    expect(resumeAck.self?.peerId).toBe(guestPeerId);
    expect(resumeAck.peers).toHaveLength(1);

    const offerPromise = onceEvent<OfferEventPayload>(host, 'offer');
    guestFresh.emit('offer', {
      v: 1,
      roomSlug: slug,
      targetPeerId: hostPeerId,
      sdp: { type: 'offer', sdp: 'v=0\r\no=- ice-restart 2 IN IP4 127.0.0.1\r\n' },
    });
    const relayedOffer = await offerPromise;
    expect(relayedOffer.sdp.sdp).toContain('ice-restart');

    const answerPromise = onceEvent<AnswerEventPayload>(guestFresh, 'answer');
    host.emit('answer', {
      v: 1,
      roomSlug: slug,
      targetPeerId: guestPeerId,
      sdp: { type: 'answer', sdp: 'v=0\r\no=- ice-restart-answer 2 IN IP4 127.0.0.1\r\n' },
    });
    const relayedAnswer = await answerPromise;
    expect(relayedAnswer.sdp.sdp).toContain('ice-restart-answer');

    // 3. Socket rate limiting triggers cleanly (SIGNALING_RATE_LIMIT_MAX=5)
    const rateErrPromise = onceEvent<SignalingErrorEventPayload>(guestFresh, 'error');
    for (let i = 0; i < 8; i += 1) {
      guestFresh.emit('mute-state', {
        v: 1,
        roomSlug: slug,
        audioMuted: i % 2 === 0,
        videoMuted: false,
      });
    }
    const rateErr = await rateErrPromise;
    expect(rateErr.code).toBe('RATE_LIMITED');

    // 4. Verify Prometheus /metrics exposes real live room, socket, signaling & HTTP metrics
    const metricsRes = await request(httpServer).get('/metrics').expect(200);
    expect(metricsRes.text).toContain('meetsignal_active_rooms 1');
    expect(metricsRes.text).toContain('meetsignal_connected_sockets 2');
    expect(metricsRes.text).toContain('meetsignal_active_peers 2');
    expect(metricsRes.text).toContain(
      'meetsignal_signaling_events_total{event="offer",outcome="ok"} 1',
    );
    expect(metricsRes.text).toContain(
      'meetsignal_signaling_event_duration_seconds_count{event="join"}',
    );
    expect(metricsRes.text).toContain('meetsignal_http_requests_total');
  });

  it('protects /metrics with METRICS_TOKEN when configured and enforces throttling', async () => {
    await bootApp({
      METRICS_TOKEN: 'prom-metrics-secret-token-1234',
      THROTTLE_LIMIT: '100',
    });

    await request(httpServer).get('/metrics').expect(401);
    await request(httpServer)
      .get('/metrics')
      .set('Authorization', 'Bearer wrong-token')
      .expect(401);
    const okRes = await request(httpServer)
      .get('/metrics')
      .set('Authorization', 'Bearer prom-metrics-secret-token-1234')
      .expect(200);
    expect(okRes.text).toContain('meetsignal_active_rooms 0');

    let hitMetrics429 = false;
    for (let i = 0; i < 35; i += 1) {
      const res = await request(httpServer)
        .get('/metrics')
        .set('Authorization', 'Bearer prom-metrics-secret-token-1234');
      if (res.status === 429) {
        hitMetrics429 = true;
        break;
      }
    }
    expect(hitMetrics429).toBe(true);
  });

  it('records authenticated rate-limited client WebRTC telemetry into Prometheus without accepting SDP or secret fields', async () => {
    await bootApp({ THROTTLE_LIMIT: '100' });

    await request(httpServer)
      .post('/rtc/telemetry')
      .send({ kind: 'ice_failed', roomSlug: 'room-x' })
      .expect(401);

    const reg = await request(httpServer)
      .post('/auth/register')
      .send({
        email: 'telemetry@example.com',
        password: 'StrongPassword123!',
        displayName: 'Telemetry User',
      })
      .expect(201);
    const token = (reg.body as AuthTokenResponse).accessToken;

    await request(httpServer)
      .post('/rtc/telemetry')
      .set('Authorization', `Bearer ${token}`)
      .send({
        kind: 'offer_failed',
        roomSlug: 'room-x',
        sdp: 'v=0 secret sdp body',
      })
      .expect(400);

    const okRes = await request(httpServer)
      .post('/rtc/telemetry')
      .set('Authorization', `Bearer ${token}`)
      .send({
        kind: 'ice_failed',
        roomSlug: 'room-x',
        code: 'turn_fallback',
        iceConnectionState: 'failed',
      })
      .expect(201);
    expect(okRes.body).toEqual({ ok: true });

    const metricsRes = await request(httpServer).get('/metrics').expect(200);
    expect(metricsRes.text).toContain('meetsignal_client_webrtc_errors_total{kind="ice_failed"} 1');

    let hit429 = false;
    for (let i = 0; i < 25; i += 1) {
      const res = await request(httpServer)
        .post('/rtc/telemetry')
        .set('Authorization', `Bearer ${token}`)
        .send({ kind: 'ice_failed', roomSlug: 'room-x' });
      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });
});
