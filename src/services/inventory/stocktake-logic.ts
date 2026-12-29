export type StocktakeStatus = 'DRAFT' | 'SUBMITTED' | 'POSTED' | 'CANCELLED';

export const STOCKTAKE_STATUS_LABELS: Record<StocktakeStatus, string> = {
  DRAFT: 'Counting',
  SUBMITTED: 'Ready to post',
  POSTED: 'Posted',
  CANCELLED: 'Cancelled',
};

export interface StocktakeSummary {
  id: string;
  status: StocktakeStatus;
  notes: string | null;
  createdAt: string;
  startedByName: string | null;
}

export interface StocktakeLine {
  id: string;
  ingredientId: string;
  ingredientName: string;
  unit: string;
  /** On hand when the stocktake started. */
  snapshotQuantity: number;
  /** On hand when the line was last counted. */
  expectedQuantity: number;
  countedQuantity: number | null;
  varianceQuantity: number | null;
  varianceCostPaise: number | null;
  isMaterial: boolean;
  /** Net stock movement since the count, kept when the stocktake is posted. Null once closed. */
  movedSinceCount: number | null;
  note: string | null;
  countedByName: string | null;
  countedAt: string | null;
  version: number;
}

export interface StocktakeDetail extends StocktakeSummary {
  version: number;
  submittedAt: string | null;
  submittedByName: string | null;
  postedAt: string | null;
  postedByName: string | null;
  cancelledAt: string | null;
  cancelledByName: string | null;
  lines: StocktakeLine[];
}

export function summariseStocktake(lines: StocktakeLine[]) {
  const counted = lines.filter((line) => line.countedQuantity !== null);
  const costs = counted.map((line) => line.varianceCostPaise ?? 0);
  return {
    counted: counted.length,
    uncounted: lines.length - counted.length,
    different: counted.filter((line) => line.varianceQuantity !== 0).length,
    material: counted.filter((line) => line.isMaterial).length,
    shortagePaise: costs.reduce((sum, cost) => sum + Math.min(cost, 0), 0),
    surplusPaise: costs.reduce((sum, cost) => sum + Math.max(cost, 0), 0),
  };
}
