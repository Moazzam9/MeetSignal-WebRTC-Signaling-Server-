let sharedContext: AudioContext | null = null;

function getContext(): AudioContext | null {
  if (typeof AudioContext === 'undefined') {
    return null;
  }
  if (!sharedContext || sharedContext.state === 'closed') {
    sharedContext = new AudioContext();
  }
  if (sharedContext.state === 'suspended') {
    void sharedContext.resume().catch(() => undefined);
  }
  return sharedContext;
}

function playTone(
  frequency: number,
  startOffsetSec: number,
  durationSec: number,
  type: OscillatorType,
  peakGain: number,
): void {
  const ctx = getContext();
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const start = ctx.currentTime + startOffsetSec;
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peakGain, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + durationSec + 0.05);
  } catch {
    // Audio playback is best-effort; ignore failures (e.g. autoplay restrictions).
  }
}

/** Soft two-note chime used for waiting-room arrivals and raised hands. */
export function playNotificationChime(): void {
  playTone(880, 0, 0.18, 'sine', 0.08);
  playTone(1174.66, 0.12, 0.22, 'sine', 0.08);
}

/** Short higher blip played when a remote participant raises their hand. */
export function playRaiseHandSound(): void {
  playTone(659.25, 0, 0.12, 'triangle', 0.1);
  playTone(987.77, 0.09, 0.16, 'triangle', 0.08);
}
