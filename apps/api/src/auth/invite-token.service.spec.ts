import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env';
import { InviteTokenService } from './invite-token.service';

describe('InviteTokenService', () => {
  let service: InviteTokenService;

  beforeEach(() => {
    const configService = {
      get: (key: keyof EnvConfig) => {
        if (key === 'INVITE_SIGNING_SECRET') {
          return 'unit-test-invite-signing-secret-32-chars!!';
        }
        return undefined;
      },
    } as unknown as ConfigService<EnvConfig, true>;

    service = new InviteTokenService(configService);
  });

  it('signs and verifies a valid invite token for the matching room slug', () => {
    const { inviteToken } = service.signInvite({
      roomId: 'room-123',
      slug: 'standup-1',
      expiresInSeconds: 3600,
    });

    const verified = service.verifyInvite(inviteToken, 'standup-1');
    expect(verified.rid).toBe('room-123');
    expect(verified.slug).toBe('standup-1');
    expect(verified.role).toBe('PARTICIPANT');
  });

  it('rejects a tampered invite token', () => {
    const { inviteToken } = service.signInvite({
      roomId: 'room-123',
      slug: 'standup-1',
      expiresInSeconds: 3600,
    });
    const [payload, sig] = inviteToken.split('.');
    const tampered = `${payload ?? ''}.${(sig ?? '').slice(0, -1)}X`;

    expect(() => service.verifyInvite(tampered, 'standup-1')).toThrow(/signature/);
  });

  it('rejects an invite token used for a different room slug', () => {
    const { inviteToken } = service.signInvite({
      roomId: 'room-123',
      slug: 'room-a',
      expiresInSeconds: 3600,
    });

    expect(() => service.verifyInvite(inviteToken, 'room-b')).toThrow(/does not match/);
  });

  it('rejects an expired invite token', () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      const { inviteToken } = service.signInvite({
        roomId: 'room-123',
        slug: 'standup-1',
        expiresInSeconds: 60,
      });

      nowSpy.mockReturnValue(1_700_000_065_000);
      expect(() => service.verifyInvite(inviteToken, 'standup-1')).toThrow(/expired/);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
