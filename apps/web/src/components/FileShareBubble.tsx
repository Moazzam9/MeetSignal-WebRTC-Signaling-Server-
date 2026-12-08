import { useEffect, useMemo } from 'react';
import { DownloadSimpleIcon, FileIcon } from '@phosphor-icons/react';
import type { SharedFileMessage } from '../rtc/webrtc-mesh';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface FileShareBubbleProps {
  file: SharedFileMessage;
  isSelf: boolean;
  senderName: string;
  sentAt: string;
}

export function FileShareBubble({ file, isSelf, senderName, sentAt }: FileShareBubbleProps) {
  const objectUrl = useMemo(() => URL.createObjectURL(file.blob), [file.blob]);

  useEffect(() => {
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [objectUrl]);

  return (
    <div
      className={`rounded-lg border px-3 py-2 text-sm ${
        isSelf ? 'ml-6 border-primary/40 bg-primary/10' : 'mr-6 border-border bg-muted'
      }`}
    >
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-semibold text-foreground">{senderName}</span>
        <span className="font-mono">
          {new Date(sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </span>
      </div>
      <div className="mt-1.5 flex items-center gap-2.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-card text-secondary">
          <FileIcon size={18} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground" title={file.fileName}>
            {file.fileName}
          </p>
          <p className="font-mono text-xs text-muted-foreground">
            {formatBytes(file.fileSize)}
            {file.fileType ? ` · ${file.fileType}` : ''}
          </p>
        </div>
        <a
          href={objectUrl}
          download={file.fileName}
          aria-label={`Download ${file.fileName}`}
          className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent transition-opacity duration-200 hover:opacity-90"
        >
          <DownloadSimpleIcon size={14} weight="bold" aria-hidden="true" />
          <span>Download</span>
        </a>
      </div>
    </div>
  );
}
