import type { BarData } from '../../model/data';
import type { DerivedBar, DerivedOpts, DerivedResult } from './types';

export type DeriveFn = (bars: ReadonlyArray<BarData>, opts?: DerivedOpts) => DerivedResult;

function same(a: DerivedBar, b: DerivedBar): boolean {
    return a.time === b.time && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close
        && a.volume === b.volume && a.srcIndex === b.srcIndex && a.srcTime === b.srcTime && a.dir === b.dir
        && a.wickHigh === b.wickHigh && a.wickLow === b.wickLow && !!a.provisional === !!b.provisional;
}

/**
 * Prefix consistency: derive(bars.slice(0,k)) must equal the bricks of derive(bars) whose source bar
 * is < k. Only holds for a fixed box size (ATR/percentage boxes depend on the given data) and with
 * formingLast off. Returns null when consistent, otherwise a description of the first mismatch.
 */
export function checkPrefixConsistency(derive: DeriveFn, bars: ReadonlyArray<BarData>, k: number, opts: DerivedOpts = {}): string | null {
    const o = { ...opts, formingLast: false };
    const full = derive(bars, o).bricks;
    const pre = derive(bars.slice(0, k), o).bricks;
    let m = 0;
    while (m < full.length && full[m].srcIndex < k) m++;
    if (m !== pre.length) return `length mismatch: prefix ${pre.length} vs full ${m}`;
    for (let i = 0; i < m; i++) if (!same(pre[i], full[i])) return `brick ${i} differs`;
    return null;
}
