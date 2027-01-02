export const RECOVERY_CATEGORIES = ['COMPLIMENTARY_ITEM', 'GOODWILL_CREDIT'] as const;
export type RecoveryCategory = (typeof RECOVERY_CATEGORIES)[number];

export const RECOVERY_CATEGORY_LABELS: Record<RecoveryCategory, string> = {
  COMPLIMENTARY_ITEM: 'Complimentary item',
  GOODWILL_CREDIT: 'Goodwill credit',
};

export interface RecoveryRecord {
  id: string;
  orderNumber: number;
  category: RecoveryCategory;
  reason: string;
  details: string;
  valuePaise: number | null;
  status: 'ACTIVE' | 'CANCELLED';
  /** Overall rating of the linked feedback, or null when none is linked. */
  feedbackRating: number | null;
  createdAt: string;
  createdBy: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
}

export interface RecoveryHistory {
  records: RecoveryRecord[];
  hasMore: boolean;
}
