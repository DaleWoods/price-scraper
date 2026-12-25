import { useEffect, useState } from 'react';
import { api, formatDateTime, type EvidenceBasis } from '../api';

/**
 * What the figures on this page are drawn from: how much of our range has a
 * competitor price, how old those prices are, and when they were last read.
 *
 * On every page of added-up figures, so that the answer is the same wherever it
 * is read.
 */
export function EvidenceStrip({ fascia }: { fascia: string }) {
  const [basis, setBasis] = useState<EvidenceBasis | null>(null);

  useEffect(() => {
    if (!fascia) return;
    let cancelled = false;
    void (async () => {
      try {
        const next = await api.evidence(fascia);
        if (!cancelled) setBasis(next);
      } catch {
        // The strip is context, not content. If it cannot load, the page is
        // still perfectly usable without it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fascia]);

  if (!basis) return null;

  const days = (count: number) => (count < 1 ? 'today' : `${Math.round(count)} day${Math.round(count) === 1 ? '' : 's'} ago`);
  const thin = basis.coveragePct < 25;
  const old = basis.medianPriceAgeDays != null && basis.medianPriceAgeDays >= 7;

  return (
    <div className={`evidence${thin || old ? ' evidence--thin' : ''}`}>
      <span className="evidence__label">Based on</span>
      <span>
        <strong>{basis.productsCompared.toLocaleString('en-GB')}</strong> of the{' '}
        {basis.productsPriced.toLocaleString('en-GB')} products we price have a competitor price
        {basis.productsPriced > 0 && basis.productsCompared > 0 && (
          <> ({basis.coveragePct < 1 ? 'under 1' : basis.coveragePct.toFixed(0)}%)</>
        )}
      </span>
      {basis.medianPriceAgeDays != null && (
        <span>
          typically read <strong>{days(basis.medianPriceAgeDays)}</strong>
          {basis.oldestPriceAgeDays != null && basis.oldestPriceAgeDays >= 14 && (
            <>, the oldest {days(basis.oldestPriceAgeDays)}</>
          )}
        </span>
      )}
      <span>
        prices from <strong>{basis.competitorsContributing}</strong> of {basis.competitorsEnabled} competitors in the last{' '}
        {basis.windowDays} days
      </span>
      {basis.lastRunFinishedAt && (
        <span>last check ended {formatDateTime(basis.lastRunFinishedAt)}</span>
      )}
    </div>
  );
}
