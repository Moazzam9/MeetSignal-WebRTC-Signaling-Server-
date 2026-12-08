import { SelfieSegmentation } from '@mediapipe/selfie_segmentation';

const MAX_DIMENSION = 640;
const TARGET_FPS = 30;
const BLUR_PX = 14;

function isCaptureStreamSupported(): boolean {
  return (
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    typeof HTMLVideoElement !== 'undefined'
  );
}

/**
 * Pipes a camera video track through MediaPipe Selfie Segmentation and returns a
 * canvas.captureStream() track with the background blurred. The source track is
 * left running — the caller owns its lifecycle.
 */
export class VirtualBackgroundProcessor {
  private segmentation: SelfieSegmentation | null = null;
  private video: HTMLVideoElement | null = null;
  private outputCanvas: HTMLCanvasElement | null = null;
  private personCanvas: HTMLCanvasElement | null = null;
  private outputCtx: CanvasRenderingContext2D | null = null;
  private personCtx: CanvasRenderingContext2D | null = null;
  private processedStream: MediaStream | null = null;
  private frameTimer: number | null = null;
  private rafId: number | null = null;
  private sending = false;
  private sourceTrack: MediaStreamTrack | null = null;
  private processedVideoTrack: MediaStreamTrack | null = null;

  static isSupported(): boolean {
    return isCaptureStreamSupported();
  }

  get rawTrack(): MediaStreamTrack | null {
    return this.sourceTrack;
  }

  get processedTrack(): MediaStreamTrack | null {
    return this.processedVideoTrack;
  }

  get isRunning(): boolean {
    return this.segmentation !== null;
  }

  async start(sourceTrack: MediaStreamTrack): Promise<MediaStreamTrack> {
    if (this.segmentation) {
      const existing = this.processedVideoTrack;
      if (existing) {
        return existing;
      }
    }
    if (!isCaptureStreamSupported()) {
      throw new Error('Virtual background is not supported in this browser');
    }
    if (sourceTrack.kind !== 'video') {
      throw new Error('Virtual background requires a video track');
    }

    this.sourceTrack = sourceTrack;

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.srcObject = new MediaStream([sourceTrack]);
    this.video = video;

    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        reject(new Error('Timed out waiting for camera preview'));
      }, 10000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        void video.play().then(resolve, reject);
      };
    });

    this.outputCanvas = document.createElement('canvas');
    this.personCanvas = document.createElement('canvas');
    this.outputCtx = this.outputCanvas.getContext('2d');
    this.personCtx = this.personCanvas.getContext('2d');
    if (!this.outputCtx || !this.personCtx) {
      throw new Error('Canvas 2D context unavailable');
    }
    this.resizeCanvases();

    const segmentation = new SelfieSegmentation({
      locateFile: (file: string) => `${window.location.origin}/mediapipe/${file}`,
    });
    segmentation.setOptions({ selfieMode: true, modelSelection: 1 });
    segmentation.onResults((results) => {
      this.composite(results.image, results.segmentationMask);
    });
    await segmentation.initialize();
    this.segmentation = segmentation;

    this.processedStream = this.outputCanvas.captureStream(TARGET_FPS);
    const [track] = this.processedStream.getVideoTracks();
    if (!track) {
      throw new Error('Failed to create processed video track');
    }
    this.processedVideoTrack = track;

    this.startFrameLoop();
    return track;
  }

  async stop(): Promise<void> {
    this.stopFrameLoop();

    const video = this.video;
    this.video = null;
    if (video) {
      video.onloadedmetadata = null;
      video.pause();
      video.srcObject = null;
    }

    const segmentation = this.segmentation;
    this.segmentation = null;
    if (segmentation) {
      try {
        await segmentation.close();
      } catch {
        // Ignore teardown errors
      }
    }

    this.outputCtx = null;
    this.personCtx = null;
    this.outputCanvas = null;
    this.personCanvas = null;
    this.processedStream = null;
    this.processedVideoTrack = null;
    this.sending = false;
  }

  private resizeCanvases(): void {
    const video = this.video;
    const out = this.outputCanvas;
    const person = this.personCanvas;
    if (!video || !out || !person) return;
    const srcW = video.videoWidth || 640;
    const srcH = video.videoHeight || 480;
    const scale = Math.min(1, MAX_DIMENSION / Math.max(srcW, srcH));
    const w = Math.max(2, Math.round(srcW * scale));
    const h = Math.max(2, Math.round(srcH * scale));
    if (out.width !== w || out.height !== h) {
      out.width = w;
      out.height = h;
      person.width = w;
      person.height = h;
    }
  }

  private startFrameLoop(): void {
    const video = this.video;
    if (!video) return;

    const tick = () => {
      this.resizeCanvases();
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !this.sending) {
        this.sending = true;
        void this.segmentation
          ?.send({ image: video })
          .catch(() => undefined)
          .finally(() => {
            this.sending = false;
          });
      }
    };

    const rafCapable = video as { requestVideoFrameCallback?: (cb: () => void) => number };
    const requestFrame = rafCapable.requestVideoFrameCallback?.bind(video);
    if (requestFrame) {
      const loop = () => {
        tick();
        this.rafId = requestFrame(loop);
      };
      this.rafId = requestFrame(loop);
    } else {
      this.frameTimer = window.setInterval(tick, 1000 / TARGET_FPS);
    }
  }

  private stopFrameLoop(): void {
    if (this.frameTimer !== null) {
      window.clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
    if (this.rafId !== null) {
      this.video?.cancelVideoFrameCallback(this.rafId);
    }
    this.rafId = null;
  }

  private composite(image: CanvasImageSource, mask: CanvasImageSource): void {
    const out = this.outputCanvas;
    const person = this.personCanvas;
    const outCtx = this.outputCtx;
    const personCtx = this.personCtx;
    if (!out || !person || !outCtx || !personCtx) return;

    const w = out.width;
    const h = out.height;

    try {
      outCtx.filter = `blur(${String(BLUR_PX)}px)`;
    } catch {
      // ctx.filter unsupported; fall back to unblurred background
    }
    outCtx.drawImage(image, 0, 0, w, h);
    outCtx.filter = 'none';

    personCtx.clearRect(0, 0, w, h);
    personCtx.drawImage(image, 0, 0, w, h);
    personCtx.globalCompositeOperation = 'destination-in';
    personCtx.drawImage(mask, 0, 0, w, h);
    personCtx.globalCompositeOperation = 'source-over';

    outCtx.drawImage(person, 0, 0, w, h);
  }
}
