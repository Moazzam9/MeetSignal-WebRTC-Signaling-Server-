import { describe, expect, it, vi } from 'vitest';
import { AdaptiveBitrateController, baseBitrateForPeerCount } from './bitrate-controller';

describe('AdaptiveBitrateController (Stage 5D-4)', () => {
  it('scales base outbound video bitrate by total peer count', () => {
    expect(baseBitrateForPeerCount(2)).toBe(1_200_000);
    expect(baseBitrateForPeerCount(3)).toBe(500_000);
    expect(baseBitrateForPeerCount(4)).toBe(250_000);
  });

  it('degrades on sustained >2% packet loss or high RTT and recovers cleanly with hysteresis without flapping', async () => {
    const controller = new AdaptiveBitrateController();

    // Baseline 2-peer room -> 1200 kbps
    expect(
      controller.evaluate({ totalPeers: 2, maxPacketLossPct: 0, maxRttMs: 40 }).targetBitrateBps,
    ).toBe(1_200_000);

    // Single transient bad spike does NOT immediately degrade (hysteresis = 2 consecutive polls)
    const spike1 = controller.evaluate({ totalPeers: 2, maxPacketLossPct: 4.5, maxRttMs: 60 });
    expect(spike1.degradationLevel).toBe(0);
    expect(spike1.targetBitrateBps).toBe(1_200_000);

    // Fluctuating back to neutral 1.5% loss holds state without flapping
    const neutral = controller.evaluate({ totalPeers: 2, maxPacketLossPct: 1.5, maxRttMs: 180 });
    expect(neutral.degradationLevel).toBe(0);

    // Two consecutive bad polls degrade to level 1 (720 kbps)
    controller.evaluate({ totalPeers: 2, maxPacketLossPct: 3.1, maxRttMs: 90 });
    const level1 = controller.evaluate({ totalPeers: 2, maxPacketLossPct: 3.4, maxRttMs: 95 });
    expect(level1.degradationLevel).toBe(1);
    expect(level1.targetBitrateBps).toBe(720_000);

    // Two consecutive high-RTT polls degrade to level 2 (420 kbps)
    controller.evaluate({ totalPeers: 2, maxPacketLossPct: 0.2, maxRttMs: 310 });
    const level2 = controller.evaluate({ totalPeers: 2, maxPacketLossPct: 0.2, maxRttMs: 320 });
    expect(level2.degradationLevel).toBe(2);
    expect(level2.targetBitrateBps).toBe(420_000);

    // Peer count increases to 4 peers while degraded -> scales from 250 kbps floored at 120 kbps
    const fourPeersDegraded = controller.evaluate({
      totalPeers: 4,
      maxPacketLossPct: 1.4,
      maxRttMs: 190,
    });
    expect(fourPeersDegraded.targetBitrateBps).toBe(120_000);

    // Recovery requires 3 consecutive good polls (<=1% loss & <=160ms RTT) per step
    expect(
      controller.evaluate({ totalPeers: 3, maxPacketLossPct: 0.1, maxRttMs: 50 }).degradationLevel,
    ).toBe(2);
    expect(
      controller.evaluate({ totalPeers: 3, maxPacketLossPct: 0.1, maxRttMs: 50 }).degradationLevel,
    ).toBe(2);
    const recoveredTo1 = controller.evaluate({
      totalPeers: 3,
      maxPacketLossPct: 0.1,
      maxRttMs: 50,
    });
    expect(recoveredTo1.degradationLevel).toBe(1);
    expect(recoveredTo1.targetBitrateBps).toBe(300_000);

    // Apply parameters to mock RTCRtpSender and skip redundant setParameters calls
    const params: { encodings: Array<{ maxBitrate?: number }> } = { encodings: [{}] };
    const setParameters = vi.fn(() => Promise.resolve());
    const sender = {
      getParameters: vi.fn(() => params),
      setParameters,
    } as unknown as RTCRtpSender;

    const changedFirst = await controller.applyToSenders([sender], recoveredTo1.targetBitrateBps);
    expect(changedFirst).toBe(true);
    expect(setParameters).toHaveBeenCalledTimes(1);
    expect(params.encodings[0]?.maxBitrate).toBe(300_000);

    const changedSecond = await controller.applyToSenders([sender], recoveredTo1.targetBitrateBps);
    expect(changedSecond).toBe(false);
    expect(setParameters).toHaveBeenCalledTimes(1);
  });
});
