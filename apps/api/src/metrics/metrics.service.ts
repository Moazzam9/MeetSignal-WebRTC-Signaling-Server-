import { Injectable } from '@nestjs/common';
import type { ClientWebRtcErrorKind } from '@meetsignal/shared';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

export type SignalingOutcome = 'ok' | 'error' | 'rate_limited';

@Injectable()
export class MetricsService {
  private readonly registry = new Registry();

  private readonly activeRoomsGauge: Gauge;
  private readonly connectedSocketsGauge: Gauge;
  private readonly activePeersGauge: Gauge;
  private readonly signalingEventsCounter: Counter<'event' | 'outcome'>;
  private readonly signalingLatencyHistogram: Histogram<'event'>;
  private readonly httpRequestsCounter: Counter<'method' | 'route' | 'status'>;
  private readonly httpDurationHistogram: Histogram<'method' | 'route'>;
  private readonly clientWebRtcErrorsCounter: Counter<'kind'>;

  constructor() {
    collectDefaultMetrics({
      register: this.registry,
      prefix: 'meetsignal_process_',
    });

    this.activeRoomsGauge = new Gauge({
      name: 'meetsignal_active_rooms',
      help: 'Current number of active WebRTC signaling rooms',
      registers: [this.registry],
    });

    this.connectedSocketsGauge = new Gauge({
      name: 'meetsignal_connected_sockets',
      help: 'Current number of connected Socket.IO clients',
      registers: [this.registry],
    });

    this.activePeersGauge = new Gauge({
      name: 'meetsignal_active_peers',
      help: 'Current number of active peer sessions across all rooms',
      registers: [this.registry],
    });

    this.signalingEventsCounter = new Counter({
      name: 'meetsignal_signaling_events_total',
      help: 'Total WebSocket signaling events processed by event name and outcome',
      labelNames: ['event', 'outcome'],
      registers: [this.registry],
    });

    this.signalingLatencyHistogram = new Histogram({
      name: 'meetsignal_signaling_event_duration_seconds',
      help: 'Processing duration of WebSocket signaling events in seconds',
      labelNames: ['event'],
      buckets: [0.001, 0.005, 0.015, 0.05, 0.15, 0.5, 1.5],
      registers: [this.registry],
    });

    this.httpRequestsCounter = new Counter({
      name: 'meetsignal_http_requests_total',
      help: 'Total HTTP requests served',
      labelNames: ['method', 'route', 'status'],
      registers: [this.registry],
    });

    this.httpDurationHistogram = new Histogram({
      name: 'meetsignal_http_request_duration_seconds',
      help: 'HTTP request handling duration in seconds',
      labelNames: ['method', 'route'],
      buckets: [0.005, 0.02, 0.05, 0.15, 0.5, 1.5, 5],
      registers: [this.registry],
    });

    this.clientWebRtcErrorsCounter = new Counter({
      name: 'meetsignal_client_webrtc_errors_total',
      help: 'Total client-reported WebRTC negotiation and ICE failure diagnostics',
      labelNames: ['kind'],
      registers: [this.registry],
    });
  }

  setActiveRooms(count: number): void {
    this.activeRoomsGauge.set(Math.max(0, count));
  }

  setActivePeers(count: number): void {
    this.activePeersGauge.set(Math.max(0, count));
  }

  incConnectedSockets(): void {
    this.connectedSocketsGauge.inc(1);
  }

  decConnectedSockets(): void {
    this.connectedSocketsGauge.dec(1);
  }

  observeSignalingEvent(event: string, outcome: SignalingOutcome, durationSeconds: number): void {
    this.signalingEventsCounter.inc({ event, outcome });
    this.signalingLatencyHistogram.observe({ event }, Math.max(0, durationSeconds));
  }

  observeHttpRequest(
    method: string,
    route: string,
    statusCode: number,
    durationSeconds: number,
  ): void {
    this.httpRequestsCounter.inc({
      method,
      route,
      status: String(statusCode),
    });
    this.httpDurationHistogram.observe({ method, route }, Math.max(0, durationSeconds));
  }

  incClientWebRtcError(kind: ClientWebRtcErrorKind): void {
    this.clientWebRtcErrorsCounter.inc({ kind });
  }

  getContentType(): string {
    return this.registry.contentType;
  }

  async getMetricsText(): Promise<string> {
    return this.registry.metrics();
  }
}
