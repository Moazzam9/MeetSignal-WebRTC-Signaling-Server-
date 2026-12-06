import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyAudioSink,
  captureSingleTrack,
  listInputDevices,
  subscribeDeviceChange,
  supportsAudioOutputSelection,
} from './media-devices';

describe('media-devices helpers (Stage 5D-6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('enumerates audioinput, videoinput, and audiooutput devices and refreshes on devicechange', async () => {
    let changeHandler: (() => void) | undefined;
    const enumerateDevices = vi.fn().mockResolvedValue([
      { deviceId: 'mic-1', kind: 'audioinput', label: 'Studio Mic' },
      { deviceId: 'cam-1', kind: 'videoinput', label: 'HD Webcam' },
      { deviceId: 'spk-1', kind: 'audiooutput', label: 'Desk Speakers' },
    ]);
    const addEventListener = vi.fn((ev: string, cb: () => void) => {
      if (ev === 'devicechange') changeHandler = cb;
    });
    const removeEventListener = vi.fn();

    vi.stubGlobal('navigator', {
      mediaDevices: { enumerateDevices, addEventListener, removeEventListener },
    });

    const inventory = await listInputDevices();
    expect(inventory.audioInputs).toHaveLength(1);
    expect(inventory.videoInputs).toHaveLength(1);
    expect(inventory.audioOutputs[0]?.label).toBe('Desk Speakers');

    const onChange = vi.fn();
    const unsub = subscribeDeviceChange(onChange);
    changeHandler?.();
    expect(onChange).toHaveBeenCalledTimes(1);
    unsub();
    expect(removeEventListener).toHaveBeenCalledWith('devicechange', expect.any(Function));
  });

  it('applies setSinkId when supported and returns false gracefully when unsupported', async () => {
    const unsupportedEl = document.createElement('video');
    expect(supportsAudioOutputSelection()).toBe(false);
    expect(await applyAudioSink(unsupportedEl, 'spk-1')).toBe(false);

    const setSinkId = vi.fn(() => Promise.resolve());
    const supportedEl = Object.assign(document.createElement('video'), { setSinkId });
    expect(await applyAudioSink(supportedEl, 'spk-2')).toBe(true);
    expect(setSinkId).toHaveBeenCalledWith('spk-2');
  });

  it('captures a single track for live replaceTrack switching', async () => {
    const fakeTrack = { kind: 'video', enabled: true };
    const getUserMedia = vi.fn().mockResolvedValue({
      getAudioTracks: () => [],
      getVideoTracks: () => [fakeTrack],
    });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    const track = await captureSingleTrack('video', 'cam-2', false);
    expect(track).toBe(fakeTrack);
    expect(fakeTrack.enabled).toBe(false);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: false,
      video: { deviceId: { exact: 'cam-2' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  });
});
