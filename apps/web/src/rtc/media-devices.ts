export interface MediaDeviceOption {
  deviceId: string;
  label: string;
  kind: 'audioinput' | 'videoinput' | 'audiooutput';
}

export interface MediaDeviceInventory {
  audioInputs: MediaDeviceOption[];
  videoInputs: MediaDeviceOption[];
  audioOutputs: MediaDeviceOption[];
}

export async function listInputDevices(): Promise<MediaDeviceInventory> {
  const mediaDevices =
    typeof navigator !== 'undefined'
      ? (navigator as { mediaDevices?: MediaDevices }).mediaDevices
      : undefined;
  if (!mediaDevices || typeof mediaDevices.enumerateDevices !== 'function') {
    return { audioInputs: [], videoInputs: [], audioOutputs: [] };
  }

  let devices: MediaDeviceInfo[];
  try {
    devices = await mediaDevices.enumerateDevices();
  } catch {
    return { audioInputs: [], videoInputs: [], audioOutputs: [] };
  }
  const audioInputs: MediaDeviceOption[] = [];
  const videoInputs: MediaDeviceOption[] = [];
  const audioOutputs: MediaDeviceOption[] = [];

  for (const d of devices) {
    switch (d.kind) {
      case 'audioinput':
        audioInputs.push({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${String(audioInputs.length + 1)}`,
          kind: 'audioinput',
        });
        break;
      case 'videoinput':
        videoInputs.push({
          deviceId: d.deviceId,
          label: d.label || `Camera ${String(videoInputs.length + 1)}`,
          kind: 'videoinput',
        });
        break;
      case 'audiooutput':
        audioOutputs.push({
          deviceId: d.deviceId,
          label: d.label || `Speaker ${String(audioOutputs.length + 1)}`,
          kind: 'audiooutput',
        });
        break;
    }
  }

  return { audioInputs, videoInputs, audioOutputs };
}

export function supportsAudioOutputSelection(): boolean {
  return (
    typeof HTMLMediaElement !== 'undefined' &&
    typeof (HTMLMediaElement.prototype as unknown as { setSinkId?: unknown }).setSinkId ===
      'function'
  );
}

export async function applyAudioSink(element: HTMLMediaElement, sinkId: string): Promise<boolean> {
  const sinkable = element as HTMLMediaElement & {
    setSinkId?: (id: string) => Promise<void>;
  };
  if (typeof sinkable.setSinkId !== 'function') {
    return false;
  }
  try {
    await sinkable.setSinkId(sinkId);
    return true;
  } catch {
    return false;
  }
}

export function subscribeDeviceChange(onChange: () => void): () => void {
  const mediaDevices =
    typeof navigator !== 'undefined'
      ? (navigator as { mediaDevices?: MediaDevices }).mediaDevices
      : undefined;
  if (!mediaDevices || typeof mediaDevices.addEventListener !== 'function') {
    return () => undefined;
  }
  const listener = () => {
    onChange();
  };
  mediaDevices.addEventListener('devicechange', listener);
  return () => {
    mediaDevices.removeEventListener('devicechange', listener);
  };
}

export async function captureSingleTrack(
  kind: 'audio' | 'video',
  deviceId: string,
  enabled: boolean,
): Promise<MediaStreamTrack | null> {
  const constraints: MediaStreamConstraints =
    kind === 'audio'
      ? { audio: deviceId ? { deviceId: { exact: deviceId } } : true, video: false }
      : {
          audio: false,
          video: deviceId
            ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { width: { ideal: 1280 }, height: { ideal: 720 } },
        };
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  const track =
    kind === 'audio' ? (stream.getAudioTracks()[0] ?? null) : (stream.getVideoTracks()[0] ?? null);
  if (track) {
    track.enabled = enabled;
  }
  return track;
}

export async function captureLocalMedia(options: {
  audioDeviceId?: string;
  videoDeviceId?: string;
  audioEnabled: boolean;
  videoEnabled: boolean;
}): Promise<MediaStream> {
  const audioConstraint: boolean | MediaTrackConstraints = options.audioDeviceId
    ? { deviceId: { exact: options.audioDeviceId } }
    : true;
  const videoConstraint: boolean | MediaTrackConstraints = options.videoDeviceId
    ? {
        deviceId: { exact: options.videoDeviceId },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      }
    : { width: { ideal: 1280 }, height: { ideal: 720 } };

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: audioConstraint,
    video: videoConstraint,
  });

  for (const track of stream.getAudioTracks()) {
    track.enabled = options.audioEnabled;
  }
  for (const track of stream.getVideoTracks()) {
    track.enabled = options.videoEnabled;
  }

  return stream;
}

export async function captureScreenStream(): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: false,
  });
}

export function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export function createAudioLevelMonitor(
  stream: MediaStream,
  onLevel: (level: number) => void,
): () => void {
  const audioTracks = stream.getAudioTracks();
  if (audioTracks.length === 0 || typeof AudioContext === 'undefined') {
    onLevel(0);
    return () => undefined;
  }

  const audioContext = new AudioContext();
  const source = audioContext.createMediaStreamSource(stream);
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 256;
  source.connect(analyser);

  const dataArray = new Uint8Array(analyser.frequencyBinCount);
  let rafId: number | null = null;
  let lastUpdate = 0;

  const tick = (timestamp: number) => {
    if (timestamp - lastUpdate >= 100) {
      lastUpdate = timestamp;
      analyser.getByteTimeDomainData(dataArray);
      let sumSquares = 0;
      for (const value of dataArray) {
        const normalized = (value - 128) / 128;
        sumSquares += normalized * normalized;
      }
      const rms = Math.sqrt(sumSquares / dataArray.length);
      const level = Math.min(100, Math.round(rms * 260));
      onLevel(level);
    }
    rafId = window.requestAnimationFrame(tick);
  };

  rafId = window.requestAnimationFrame(tick);

  return () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
    }
    source.disconnect();
    analyser.disconnect();
    void audioContext.close().catch(() => undefined);
  };
}
