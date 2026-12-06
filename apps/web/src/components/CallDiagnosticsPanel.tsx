import { DownloadSimpleIcon } from '@phosphor-icons/react';
import type { PeerInfo } from '@meetsignal/shared';
import type { IceTransportMode, PeerQualitySnapshot } from '../rtc/webrtc-mesh';

interface CallDiagnosticsPanelProps {
  roomSlug: string;
  peers: PeerInfo[];
  qualities: Record<string, PeerQualitySnapshot>;
  iceTransportPolicy: IceTransportMode;
  turnConfigured: boolean;
}

function formatMetric(value: number | null | undefined, suffix: string): string {
  if (value === null || value === undefined) return '—';
  return `${String(value)} ${suffix}`;
}

function buildDiagnosticsSnapshot(params: CallDiagnosticsPanelProps) {
  return {
    capturedAt: new Date().toISOString(),
    roomSlug: params.roomSlug,
    iceTransportPolicy: params.iceTransportPolicy,
    turnConfigured: params.turnConfigured,
    peers: params.peers.map((peer) => {
      const stats = params.qualities[peer.peerId];
      return {
        peerId: peer.peerId,
        displayName: peer.displayName,
        role: peer.role,
        connectionState: stats?.connectionState ?? peer.state,
        iceConnectionState: stats?.iceConnectionState ?? 'new',
        candidateType: stats?.candidateType ?? null,
        tier: stats?.tier ?? 'connecting',
        rttMs: stats?.rttMs ?? null,
        packetLossPct: stats?.packetLossPct ?? null,
        jitterMs: stats?.jitterMs ?? null,
        bitrateKbps: stats?.bitrateKbps ?? null,
        targetBitrateKbps: stats?.targetBitrateKbps ?? null,
        resolution: stats?.resolution ?? null,
      };
    }),
  };
}

export function CallDiagnosticsPanel(props: CallDiagnosticsPanelProps) {
  const { peers, qualities, roomSlug, iceTransportPolicy, turnConfigured } = props;

  const handleDownloadJson = () => {
    const payload = buildDiagnosticsSnapshot(props);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `meetsignal-diagnostics-${roomSlug}-${String(Date.now())}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-1 flex-col justify-between overflow-y-auto p-4">
      <div className="space-y-3">
        <div className="rounded-lg border border-border bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
          <div className="flex items-center justify-between">
            <span>ICE Policy</span>
            <span className="font-mono font-semibold text-foreground">{iceTransportPolicy}</span>
          </div>
          <div className="mt-1 flex items-center justify-between">
            <span>TURN Available</span>
            <span className="font-mono font-semibold text-foreground">
              {turnConfigured ? 'yes' : 'no'}
            </span>
          </div>
        </div>

        {peers.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            Waiting for remote peers to join before WebRTC stats accumulate.
          </p>
        ) : (
          peers.map((peer) => {
            const q = qualities[peer.peerId];
            return (
              <div
                key={peer.peerId}
                data-testid={`diagnostics-peer-${peer.peerId}`}
                className="space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold text-foreground">{peer.displayName}</span>
                  <span className="rounded bg-card px-1.5 py-0.5 font-mono text-[11px] uppercase text-secondary">
                    {q?.candidateType ?? 'pending'}
                  </span>
                </div>

                <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 font-mono text-[11px]">
                  <div>
                    <dt className="text-muted-foreground">Conn / ICE</dt>
                    <dd className="text-foreground">
                      {q?.connectionState ?? 'new'} / {q?.iceConnectionState ?? 'new'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">RTT</dt>
                    <dd className="text-foreground">{formatMetric(q?.rttMs, 'ms')}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Packet Loss</dt>
                    <dd className="text-foreground">{formatMetric(q?.packetLossPct, '%')}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Jitter</dt>
                    <dd className="text-foreground">{formatMetric(q?.jitterMs, 'ms')}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Bitrate / Cap</dt>
                    <dd className="text-foreground">
                      {q?.bitrateKbps !== null && q?.bitrateKbps !== undefined
                        ? `${String(q.bitrateKbps)} kbps`
                        : '—'}{' '}
                      /{' '}
                      {q?.targetBitrateKbps !== null && q?.targetBitrateKbps !== undefined
                        ? String(q.targetBitrateKbps)
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Resolution</dt>
                    <dd className="text-foreground">{q?.resolution ?? '—'}</dd>
                  </div>
                </dl>
              </div>
            );
          })
        )}
      </div>

      <div className="mt-4 border-t border-border pt-3">
        <button
          type="button"
          onClick={handleDownloadJson}
          className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-xs font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
        >
          <DownloadSimpleIcon size={16} aria-hidden="true" />
          <span>Download JSON Snapshot</span>
        </button>
      </div>
    </div>
  );
}
