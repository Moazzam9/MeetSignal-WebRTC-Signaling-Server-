export interface BitrateEvaluationInput {
  totalPeers: number;
  maxPacketLossPct: number | null;
  maxRttMs: number | null;
}

export interface BitrateDecision {
  targetBitrateBps: number;
  baseCeilingBps: number;
  degradationLevel: 0 | 1 | 2;
  degraded: boolean;
}

const DEGRADE_CONSECUTIVE_POLLS = 2;
const RECOVER_CONSECUTIVE_POLLS = 3;
const LOSS_DEGRADE_THRESHOLD_PCT = 2;
const LOSS_RECOVER_THRESHOLD_PCT = 1;
const RTT_DEGRADE_THRESHOLD_MS = 250;
const RTT_RECOVER_THRESHOLD_MS = 160;
const MIN_FLOOR_BPS = 120_000;

export function baseBitrateForPeerCount(totalPeers: number): number {
  if (totalPeers >= 4) {
    return 250_000;
  }
  if (totalPeers === 3) {
    return 500_000;
  }
  return 1_200_000;
}

/**
 * Hysteresis-protected adaptive outbound video bitrate controller for full-mesh WebRTC calls.
 * Scales base target bitrate by room size and steps down/up based on sustained loss/RTT stats.
 */
export class AdaptiveBitrateController {
  private degradationLevel: 0 | 1 | 2 = 0;
  private badStreak = 0;
  private goodStreak = 0;
  private lastAppliedBps: number | null = null;

  evaluate(input: BitrateEvaluationInput): BitrateDecision {
    const baseCeilingBps = baseBitrateForPeerCount(input.totalPeers);
    const loss = input.maxPacketLossPct ?? 0;
    const rtt = input.maxRttMs;

    const isBad =
      loss > LOSS_DEGRADE_THRESHOLD_PCT || (rtt !== null && rtt >= RTT_DEGRADE_THRESHOLD_MS);
    const isGood =
      loss <= LOSS_RECOVER_THRESHOLD_PCT && (rtt === null || rtt <= RTT_RECOVER_THRESHOLD_MS);

    if (isBad) {
      this.badStreak += 1;
      this.goodStreak = 0;
      if (this.badStreak >= DEGRADE_CONSECUTIVE_POLLS && this.degradationLevel < 2) {
        this.degradationLevel = (this.degradationLevel + 1) as 1 | 2;
        this.badStreak = 0;
      }
    } else if (isGood) {
      this.goodStreak += 1;
      this.badStreak = 0;
      if (this.goodStreak >= RECOVER_CONSECUTIVE_POLLS && this.degradationLevel > 0) {
        this.degradationLevel = (this.degradationLevel - 1) as 0 | 1;
        this.goodStreak = 0;
      }
    } else {
      // Neutral hysteresis band: hold current level without flapping
      this.badStreak = 0;
      this.goodStreak = 0;
    }

    const scale = this.degradationLevel === 0 ? 1 : this.degradationLevel === 1 ? 0.6 : 0.35;
    const targetBitrateBps = Math.max(MIN_FLOOR_BPS, Math.round(baseCeilingBps * scale));

    return {
      targetBitrateBps,
      baseCeilingBps,
      degradationLevel: this.degradationLevel,
      degraded: this.degradationLevel > 0,
    };
  }

  getLastAppliedBps(): number | null {
    return this.lastAppliedBps;
  }

  reset(): void {
    this.degradationLevel = 0;
    this.badStreak = 0;
    this.goodStreak = 0;
    this.lastAppliedBps = null;
  }

  async applyToSenders(senders: RTCRtpSender[], targetBitrateBps: number): Promise<boolean> {
    if (senders.length === 0) {
      return false;
    }
    const result = { updatedAny: false };
    await Promise.all(
      senders.map(async (sender) => {
        if (
          typeof sender.getParameters !== 'function' ||
          typeof sender.setParameters !== 'function'
        ) {
          return;
        }
        const params = sender.getParameters();
        const encodings = params.encodings.length > 0 ? params.encodings : [{}];
        const first = encodings[0];
        if (!first) return;
        if (first.maxBitrate === targetBitrateBps) {
          return;
        }
        first.maxBitrate = targetBitrateBps;
        params.encodings = encodings;
        try {
          await sender.setParameters(params);
          result.updatedAny = true;
        } catch {
          // Ignore transient setParameters errors while sender track is unconfigured
        }
      }),
    );
    if (result.updatedAny || this.lastAppliedBps === null) {
      this.lastAppliedBps = targetBitrateBps;
    }
    return result.updatedAny;
  }
}
