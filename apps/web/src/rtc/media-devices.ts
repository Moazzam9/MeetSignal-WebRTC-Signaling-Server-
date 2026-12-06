export interface MediaDeviceOption {
  deviceId: string;
  label: string;
  kind: 'audioinput' | 'videoinput';
}

export async function listInputDevices(): Promise<{
  audioInputs: MediaDeviceOption[];
  videoInputs: MediaDeviceOption[];
}> {
  let devices: MediaDeviceInfo[];
  try {
    devices = await navigator.mediaDevices.enumerateDevices();
  } catch {
    return { audioInputs: [], videoInputs: [] };
  }
  const audioInputs: MediaDeviceOption[] = [];
  const videoInputs: MediaDeviceOption[] = [];

  for (const d of devices) {
    if (d.kind === 'audioinput') {
      audioInputs.push({
        deviceId: d.deviceId,
        label: d.label || `Microphone ${String(audioInputs.length + 1)}`,
        kind: 'audioinput',
      });
    } else if (d.kind === 'videoinput') {
      videoInputs.push({
        deviceId: d.deviceId,
        label: d.label || `Camera ${String(videoInputs.length + 1)}`,
        kind: 'videoinput',
      });
    }
  }

  return { audioInputs, videoInputs };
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
