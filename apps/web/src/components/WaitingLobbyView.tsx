import { HourglassIcon } from '@phosphor-icons/react';
import { Link } from 'react-router-dom';

interface WaitingLobbyViewProps {
  roomTitle: string;
  onLeave: () => Promise<void>;
}

export function WaitingLobbyView({ roomTitle, onLeave }: WaitingLobbyViewProps) {
  return (
    <main className="mx-auto max-w-lg px-4 py-12">
      <div className="rounded-xl border border-border bg-card p-6 text-center shadow-md sm:p-8">
        <HourglassIcon
          size={36}
          weight="duotone"
          className="mx-auto text-primary"
          aria-hidden="true"
        />
        <h1 className="mt-3 text-xl font-bold text-foreground">Waiting to join {roomTitle}</h1>
        <p role="status" aria-atomic="true" className="mt-2 text-sm text-muted-foreground">
          Waiting for the host to admit you. You cannot see other participants or send signaling
          until you are admitted.
        </p>
        <button
          type="button"
          onClick={() => {
            void onLeave();
          }}
          className="mt-6 inline-flex min-h-[44px] items-center rounded-lg border border-border bg-muted px-5 py-2.5 text-sm font-semibold text-foreground transition-colors duration-200 hover:border-primary/60"
        >
          Leave waiting room
        </button>
        <div className="mt-3">
          <Link
            to="/"
            className="inline-flex min-h-[44px] items-center text-sm font-semibold text-secondary underline-offset-4 hover:underline"
          >
            Return to lobby
          </Link>
        </div>
      </div>
    </main>
  );
}
