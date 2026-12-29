import { AlertTriangle, RefreshCw, Wifi, WifiOff } from 'lucide-react';
import type { KdsConnectionStatus } from '@/components/kitchen/kds-connection';
import type { RealtimeConnectionMode } from '@/hooks/realtime-polling';
import { cn } from '@/lib/utils';

const LABELS: Record<KdsConnectionStatus, string> = {
  connecting: 'Connecting',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  degraded: 'Not updating',
  offline: 'Offline',
};

const ICONS = {
  connecting: RefreshCw,
  connected: Wifi,
  reconnecting: RefreshCw,
  degraded: AlertTriangle,
  offline: WifiOff,
};

/** Always on screen, so a dropped connection changes this bar instead of moving the tickets. */
export function KitchenConnectionBar({
  status,
  isCurrent,
  lastUpdatedAt,
  realtime,
  signInRequired,
  canChangeOrders,
}: {
  status: KdsConnectionStatus;
  isCurrent: boolean;
  lastUpdatedAt: number | null;
  realtime: RealtimeConnectionMode;
  signInRequired: boolean;
  canChangeOrders: boolean;
}) {
  const Icon = ICONS[status];
  const stale = !isCurrent && status !== 'connecting';
  const detail = signInRequired
    ? 'Your access could not be confirmed. Sign out and sign in again.'
    : stale
      ? `Tickets may be out of date.${canChangeOrders ? ' Status changes are paused and will not be saved.' : ''}`
      : isCurrent
        ? realtime === 'LIVE' ? 'Live updates' : 'Checking for updates every 5 seconds'
        : 'Loading the kitchen queue';

  return (
    <div
      role="region"
      aria-label="Connection status"
      className={cn(
        'flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-4 py-2 text-xs',
        stale
          ? status === 'reconnecting'
            ? 'border-amber-400 bg-amber-950 text-amber-100'
            : 'border-red-400 bg-red-950 text-red-100'
          : 'border-white/10 bg-[#19191b] text-[#d4d4d8]'
      )}
    >
      {/* Only this part is announced. The time changes on every refresh. */}
      <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-white">
          <Icon aria-hidden className={cn('h-4 w-4', status === 'connected' && 'text-emerald-400')} strokeWidth={2} />
          {LABELS[status]}
        </span>
        <span>{detail}</span>
      </p>
      <p className="font-mono tabular-nums sm:ml-auto">
        Last updated:{' '}
        {lastUpdatedAt === null
          ? 'not yet'
          : new Date(lastUpdatedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
      </p>
    </div>
  );
}
