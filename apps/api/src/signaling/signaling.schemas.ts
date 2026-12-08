import { SIGNALING_PROTOCOL_VERSION, type SignalingErrorCode } from '@meetsignal/shared';
import { z } from 'zod';

const slugSchema = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[a-z0-9_-]+$/i, 'Invalid room slug format');

const peerIdSchema = z.string().trim().min(4).max(64);

const versionSchema = z.number().int();

export const joinEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    passcode: z.string().min(1).max(64).optional(),
  })
  .strict();

export const offerEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    targetPeerId: peerIdSchema,
    sdp: z
      .object({
        type: z.literal('offer'),
        sdp: z.string().min(1).max(32768),
      })
      .strict(),
  })
  .strict();

export const answerEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    targetPeerId: peerIdSchema,
    sdp: z
      .object({
        type: z.literal('answer'),
        sdp: z.string().min(1).max(32768),
      })
      .strict(),
  })
  .strict();

export const iceCandidateEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    targetPeerId: peerIdSchema,
    candidate: z
      .object({
        candidate: z.string().max(2048),
        sdpMid: z.string().max(128).nullable().optional(),
        sdpMLineIndex: z.number().int().min(0).max(128).nullable().optional(),
        usernameFragment: z.string().max(256).nullable().optional(),
      })
      .strict(),
  })
  .strict();

export const leaveEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
  })
  .strict();

export const chatEventSchema = z
  .object({
    v: versionSchema,
    id: z.string().trim().min(1).max(64).optional(),
    roomSlug: slugSchema,
    message: z.string().trim().min(1).max(1000),
  })
  .strict();

export const chatHistoryEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
  })
  .strict();

export const muteStateEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    audioMuted: z.boolean(),
    videoMuted: z.boolean(),
  })
  .strict();

export const kickEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    targetPeerId: peerIdSchema,
    reason: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export const lockEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    locked: z.boolean(),
  })
  .strict();

export const admitEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    targetPeerId: peerIdSchema,
  })
  .strict();

export const denyEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    targetPeerId: peerIdSchema,
    reason: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export const admitAllEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
  })
  .strict();

export const setWaitingRoomEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    enabled: z.boolean(),
  })
  .strict();

export const setRoleEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    targetPeerId: peerIdSchema,
    role: z.enum(['MODERATOR', 'PARTICIPANT']),
  })
  .strict();

const roomPermissionSchema = z.enum(['EVERYONE', 'STAFF']);

export const muteRequestEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    targetPeerId: peerIdSchema,
  })
  .strict();

export const muteResponseEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    accepted: z.boolean(),
  })
  .strict();

export const setPermissionsEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    chat: roomPermissionSchema,
    screenShare: roomPermissionSchema,
  })
  .strict();

export const screenShareEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    sharing: z.boolean(),
  })
  .strict();

export const raiseHandEventSchema = z
  .object({
    v: versionSchema,
    roomSlug: slugSchema,
    raised: z.boolean(),
  })
  .strict();

export type ValidationResult<T> =
  { ok: true; data: T } | { ok: false; code: SignalingErrorCode; message: string };

export function parseVersionedPayload<T extends { v: number }>(
  schema: z.ZodType<T>,
  raw: unknown,
): ValidationResult<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'payload'}: ${issue.message}`)
      .join('; ');
    return {
      ok: false,
      code: 'INVALID_PAYLOAD',
      message: `Invalid event payload: ${details}`,
    };
  }

  if (parsed.data.v !== SIGNALING_PROTOCOL_VERSION) {
    return {
      ok: false,
      code: 'UNSUPPORTED_VERSION',
      message: `Unsupported protocol version ${String(parsed.data.v)}; expected ${String(SIGNALING_PROTOCOL_VERSION)}`,
    };
  }

  return { ok: true, data: parsed.data };
}
