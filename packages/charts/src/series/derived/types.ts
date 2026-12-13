import type { BarData } from '../../model/data';

/** A bar produced by a derived chart type (Renko, Line Break). Times are epoch ms. */
export type DerivedBar = BarData & {
    /** Index of the source bar that produced this bar. */
    srcIndex: number;
    /** Source bar time in epoch ms. */
    srcTime: number;
    /** True while the source bar is still forming (may change on the next tick). */
    provisional?: boolean;
    dir: 1 | -1;
    wickHigh?: number;
    wickLow?: number;
    /** Renko openMode 'real': the first source price of the brick (open/close stay the Renko body). */
    realOpen?: number;
};

export type DerivedError = 'invalid-box-size' | 'box-too-small' | 'invalid-settings';

export interface DerivedResult {
    bricks: DerivedBar[];
    /** For each source bar, index of its first derived bar, or -1 if it produced none. */
    firstBrickOfSrc: Int32Array;
    boxSize: number;
    /** True when derivation stopped at maxBricks. */
    truncated?: boolean;
    /** Set when nothing could be derived; bricks is empty then. */
    error?: DerivedError;
}

export interface DerivedOpts {
    /** Renko ATR / percentage box: ATR over bars[0..atrEndIdx], close of bars[atrEndIdx] (replay start). Default: last bar. */
    atrEndIdx?: number;
    /** The last source bar is still forming: its derived bars are provisional. */
    formingLast?: boolean;
    /** Price tick (smallest price step) of the symbol: box rounding and the UniRenko tick distances need it. */
    tick?: number;
    /** Cap on derived bars (default 50000). */
    maxBricks?: number;
}

export const DEFAULT_MAX_BRICKS = 50000;
/** A single source bar producing more derived bars than this means the box size is far too small. */
export const MAX_BRICKS_PER_SRC = 1000;

/**
 * Keep the NEWEST `max` bricks (the chart shows the latest history). `first[i]` is shifted to the new indices;
 * a source bar whose first brick was dropped gets -1. Returns true when bricks were dropped.
 */
export function capNewestBricks(bricks: DerivedBar[], first: Int32Array, max: number): boolean {
    const drop = bricks.length - max;
    if (!(drop > 0)) return false;
    bricks.splice(0, drop);
    for (let i = 0; i < first.length; i++) first[i] = first[i] >= drop ? first[i] - drop : -1;
    return true;
}
