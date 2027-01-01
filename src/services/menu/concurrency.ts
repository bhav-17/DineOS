import { DomainError } from '@/lib/errors';

export const MENU_ITEM_CONFLICT_CODE = 'MENU_ITEM_CONFLICT';

export const MENU_ITEM_CONFLICT_MESSAGE =
  'This menu item was changed by another staff member since you loaded it. Refresh to review the latest values before saving.';

/**
 * Computes an ISO timestamp guaranteed to be strictly greater than `previousUpdatedAt`
 * (even when PostgreSQL `updated_at` has microsecond precision or two writes occur
 * within the same millisecond).
 */
export function computeNextUpdatedAt(previousUpdatedAt?: string | null, nowMs = Date.now()): string {
  const prevMs = previousUpdatedAt ? Date.parse(previousUpdatedAt) : NaN;
  const nextMs = Number.isFinite(prevMs) ? Math.max(nowMs, prevMs + 1) : nowMs;
  return new Date(nextMs).toISOString();
}

export function isTimestampStrictlyNewer(candidate: string, baseline: string): boolean {
  const candidateMs = Date.parse(candidate);
  const baselineMs = Date.parse(baseline);
  if (!Number.isFinite(candidateMs) || !Number.isFinite(baselineMs)) {
    return candidate !== baseline;
  }
  return candidateMs > baselineMs;
}

export function buildMenuItemConflictError(params: {
  expectedUpdatedAt: string;
  currentUpdatedAt: string;
  currentItem?: Record<string, unknown>;
  currentTranslations?: Record<string, unknown>;
  message?: string;
}): DomainError {
  return new DomainError(params.message ?? MENU_ITEM_CONFLICT_MESSAGE, 409, {
    code: MENU_ITEM_CONFLICT_CODE,
    expectedUpdatedAt: params.expectedUpdatedAt,
    currentUpdatedAt: params.currentUpdatedAt,
    ...(params.currentItem ? { currentItem: params.currentItem } : {}),
    ...(params.currentTranslations ? { currentTranslations: params.currentTranslations } : {}),
  });
}
