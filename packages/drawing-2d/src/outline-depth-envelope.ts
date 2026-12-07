/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure 1D piecewise-linear lower-envelope math over `[0, 1]` backing
 * `OutlineDepthIndex` (#12702). Internal module: not exported from index.
 */

export interface DepthSpan {
  t0: number;
  t1: number;
  d0: number;
  d1: number;
}

const EPS_T = 1e-9;
const EPS_D = 1e-7;
const DEPTH_MERGE_EPS = 2e-4;

function evalSpan(s: DepthSpan, t: number): number {
  const dt = s.t1 - s.t0;
  return dt <= EPS_T ? Math.min(s.d0, s.d1) : s.d0 + ((s.d1 - s.d0) * (t - s.t0)) / dt;
}

function subSpan(s: DepthSpan, a: number, b: number): DepthSpan {
  return { t0: a, t1: b, d0: evalSpan(s, a), d1: evalSpan(s, b) };
}

function coalesceEnvelope(spans: DepthSpan[], eps: number): DepthSpan[] {
  if (spans.length <= 1) return spans;
  const out: DepthSpan[] = [spans[0]];
  for (let i = 1; i < spans.length; i++) {
    const prev = out[out.length - 1];
    const cur = spans[i];
    if (Math.abs(cur.t0 - prev.t1) <= 1e-7 && Math.abs(cur.d0 - prev.d1) <= eps) {
      const totalDt = cur.t1 - prev.t0;
      if (totalDt > EPS_T) {
        const interpJoin = prev.d0 + ((cur.d1 - prev.d0) * (prev.t1 - prev.t0)) / totalDt;
        const slopePrev = (prev.d1 - prev.d0) / Math.max(prev.t1 - prev.t0, EPS_T);
        const slopeCur = (cur.d1 - cur.d0) / Math.max(cur.t1 - cur.t0, EPS_T);
        if (Math.abs(interpJoin - prev.d1) <= eps && Math.abs(slopeCur - slopePrev) * totalDt <= eps * 2) {
          prev.t1 = cur.t1;
          prev.d1 = cur.d1;
          continue;
        }
      }
    }
    out.push(cur);
  }
  return out;
}

export function insertIntoEnvelope(env: DepthSpan[], seg: DepthSpan): DepthSpan[] {
  if (seg.t1 - seg.t0 <= EPS_T) return env;
  const out: DepthSpan[] = [];
  let cursor = seg.t0;

  for (let i = 0; i < env.length; i++) {
    const e = env[i];
    if (e.t1 <= cursor + EPS_T) { out.push(e); continue; }
    if (e.t0 >= seg.t1 - EPS_T) {
      if (seg.t1 > cursor + EPS_T) { out.push(subSpan(seg, cursor, seg.t1)); cursor = seg.t1; }
      out.push(e);
      continue;
    }
    if (cursor < e.t0 - EPS_T) { out.push(subSpan(seg, cursor, e.t0)); cursor = e.t0; }
    if (e.t0 < cursor - EPS_T) out.push(subSpan(e, e.t0, cursor));

    const a = Math.max(cursor, e.t0);
    const b = Math.min(seg.t1, e.t1);
    if (b > a + EPS_T) {
      const ea = evalSpan(e, a), eb = evalSpan(e, b);
      const sa = evalSpan(seg, a), sb = evalSpan(seg, b);
      const diffA = sa - ea, diffB = sb - eb;
      if (diffA >= -EPS_D && diffB >= -EPS_D) {
        out.push({ t0: a, t1: b, d0: ea, d1: eb });
      } else if (diffA <= EPS_D && diffB <= EPS_D) {
        out.push({ t0: a, t1: b, d0: sa, d1: sb });
      } else {
        const tCross = a + ((b - a) * diffA) / (diffA - diffB);
        const dCross = evalSpan(e, tCross);
        if (tCross > a + EPS_T) {
          out.push(diffA < 0 ? { t0: a, t1: tCross, d0: sa, d1: dCross } : { t0: a, t1: tCross, d0: ea, d1: dCross });
        }
        if (b > tCross + EPS_T) {
          out.push(diffB < 0 ? { t0: tCross, t1: b, d0: dCross, d1: sb } : { t0: tCross, t1: b, d0: dCross, d1: eb });
        }
      }
    }
    if (e.t1 > b + EPS_T) out.push(subSpan(e, b, e.t1));
    cursor = Math.max(cursor, b);
  }

  if (seg.t1 > cursor + EPS_T) out.push(subSpan(seg, cursor, seg.t1));
  return coalesceEnvelope(out, DEPTH_MERGE_EPS);
}

export function findUncoveredIntervals(
  env: DepthSpan[],
  gapTol: number,
  endGapTol = gapTol,
): Array<[number, number]> {
  if (env.length === 0) return [[0, 1]];
  const gaps: Array<[number, number]> = [];
  if (env[0].t0 > endGapTol) gaps.push([0, env[0].t0]);
  for (let i = 1; i < env.length; i++) {
    const prevEnd = env[i - 1].t1;
    const curStart = env[i].t0;
    if (curStart - prevEnd > gapTol) gaps.push([prevEnd, curStart]);
  }
  const lastEnd = env[env.length - 1].t1;
  if (1 - lastEnd > endGapTol) gaps.push([lastEnd, 1]);
  return gaps;
}

export function mergeFallbackEnvelope(
  primary: DepthSpan[],
  fallback: DepthSpan[],
  gaps: ReadonlyArray<[number, number]>,
): DepthSpan[] {
  let merged = primary;
  for (let g = 0; g < gaps.length; g++) {
    const [g0, g1] = gaps[g];
    for (let i = 0; i < fallback.length; i++) {
      const s = fallback[i];
      const a = Math.max(g0, s.t0);
      const b = Math.min(g1, s.t1);
      if (b > a + EPS_T) merged = insertIntoEnvelope(merged, subSpan(s, a, b));
    }
  }
  return merged;
}

function extendDepth(s: DepthSpan, t: number, fallback: number): number {
  return s.t1 - s.t0 >= 1e-4 ? Math.max(0, evalSpan(s, t)) : fallback;
}

export function fillEnvelopeGaps(
  env: DepthSpan[],
  gapTol: number,
  fallbackDepth: number,
  endGapTol = gapTol,
): DepthSpan[] {
  const filled: DepthSpan[] = [];
  if (env[0].t0 > endGapTol) {
    filled.push({ t0: 0, t1: env[0].t0, d0: fallbackDepth, d1: fallbackDepth });
  } else if (env[0].t0 > 0) {
    env[0].d0 = extendDepth(env[0], 0, env[0].d0);
    env[0].t0 = 0;
  }
  for (let i = 0; i < env.length; i++) {
    const cur = env[i];
    if (i > 0) {
      const prev = filled[filled.length - 1];
      const gap = cur.t0 - prev.t1;
      if (gap > gapTol) {
        filled.push({ t0: prev.t1, t1: cur.t0, d0: fallbackDepth, d1: fallbackDepth });
      } else if (gap > 0) {
        const mid = (prev.t1 + cur.t0) * 0.5;
        prev.d1 = extendDepth(prev, mid, prev.d1);
        prev.t1 = mid;
        cur.d0 = extendDepth(cur, mid, cur.d0);
        cur.t0 = mid;
      }
    }
    filled.push(cur);
  }
  const last = filled[filled.length - 1];
  if (1 - last.t1 > endGapTol) {
    filled.push({ t0: last.t1, t1: 1, d0: fallbackDepth, d1: fallbackDepth });
  } else if (last.t1 < 1) {
    last.d1 = extendDepth(last, 1, last.d1);
    last.t1 = 1;
  }
  return coalesceEnvelope(filled, DEPTH_MERGE_EPS);
}
