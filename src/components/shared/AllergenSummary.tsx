import React from 'react';
import { AlertTriangle, CheckCircle2, HelpCircle, Info } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  ALLERGEN_SAFETY_DISCLAIMER,
  getAllergenDeclarationStatus,
  getAllergenLabel,
  getDietaryTagLabel,
  type AllergenDeclaration,
  type DietaryTagCode,
} from '@/services/menu/allergens';

export function DietaryTagBadges({
  tags,
  className,
}: {
  tags?: readonly DietaryTagCode[] | null;
  className?: string;
}) {
  if (!tags || tags.length === 0) return null;
  return (
    <div className={cn('flex flex-wrap gap-1', className)}>
      {tags.map((tag) => (
        <span
          key={tag}
          className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800"
        >
          {getDietaryTagLabel(tag)}
        </span>
      ))}
    </div>
  );
}

export function AllergenDisclaimerBanner({ className }: { className?: string }) {
  return (
    <div
      role="note"
      aria-label="Allergen information disclaimer"
      className={cn(
        'flex items-start gap-2.5 rounded-xl border border-[#171717]/12 bg-[#fdfbf7] px-3.5 py-2.5 text-xs leading-relaxed text-[#525252]',
        className
      )}
    >
      <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#525252]" strokeWidth={1.75} />
      <p>{ALLERGEN_SAFETY_DISCLAIMER}</p>
    </div>
  );
}

export function AllergenSummary({
  declaration,
  variant = 'compact',
  className,
}: {
  declaration?: AllergenDeclaration | null;
  variant?: 'compact' | 'detailed';
  className?: string;
}) {
  const status = getAllergenDeclarationStatus(declaration);

  if (status === 'UNDECLARED') {
    return (
      <div
        className={cn(
          'flex items-start gap-2 rounded-lg border border-[#171717]/15 bg-[#f4f4f5] px-2.5 py-2 text-xs text-[#525252]',
          className
        )}
      >
        <HelpCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#525252]" strokeWidth={1.75} />
        <div className="min-w-0 space-y-0.5">
          <p className="font-medium text-[#171717]">Allergen info not provided</p>
          <p>
            {variant === 'detailed'
              ? 'The restaurant has not declared allergen details for this dish. Ask staff before ordering if you have an allergy.'
              : 'Ask staff before ordering.'}
          </p>
        </div>
      </div>
    );
  }

  if (status === 'NO_LISTED_ALLERGENS') {
    return (
      <div
        className={cn(
          'flex items-start gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-2 text-xs text-emerald-900',
          className
        )}
      >
        <CheckCircle2 aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-800" strokeWidth={1.75} />
        <div className="min-w-0 space-y-1">
          <p className="font-semibold">No listed major allergens declared</p>
          {variant === 'detailed' && declaration?.notes && (
            <p className="text-emerald-950">{declaration.notes}</p>
          )}
          {variant === 'detailed' && (
            <p className="text-[11px] text-emerald-900">
              Restaurant-provided declaration only — cross-contamination may still occur.
            </p>
          )}
        </div>
      </div>
    );
  }

  const contains = declaration?.contains ?? [];
  const mayContain = declaration?.mayContain ?? [];
  const isUnreviewed = status === 'DECLARED_UNREVIEWED';

  return (
    <div className={cn('space-y-1.5 text-xs', className)}>
      {isUnreviewed && (
        <div
          role="note"
          className="flex items-start gap-2 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-2 text-amber-950"
        >
          <HelpCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-800" strokeWidth={1.75} />
          <p className="min-w-0">
            <span className="font-semibold">Unreviewed declaration:</span>{' '}
            <span>
              {variant === 'detailed'
                ? 'These listed allergens have not been confirmed as reviewed by the restaurant. Please verify with staff before ordering.'
                : 'Not yet reviewed — confirm with staff.'}
            </span>
          </p>
        </div>
      )}

      {contains.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-2.5 py-2 text-red-900">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-800" strokeWidth={2} />
          <p className="min-w-0">
            <span className="font-semibold">Contains:</span>{' '}
            <span>{contains.map(getAllergenLabel).join(', ')}</span>
          </p>
        </div>
      )}

      {mayContain.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-amber-900">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-800" strokeWidth={1.75} />
          <p className="min-w-0">
            <span className="font-semibold">May contain:</span>{' '}
            <span>{mayContain.map(getAllergenLabel).join(', ')}</span>
          </p>
        </div>
      )}

      {variant === 'detailed' && declaration?.notes && (
        <p className="rounded-lg border border-[#171717]/10 bg-[#fafafa] px-2.5 py-2 text-[#525252]">
          <span className="font-medium text-[#171717]">Kitchen note:</span> {declaration.notes}
        </p>
      )}
    </div>
  );
}
