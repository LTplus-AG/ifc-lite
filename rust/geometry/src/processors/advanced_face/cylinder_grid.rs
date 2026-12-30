// SPDX-License-Identifier: MPL-2.0
//! Interior refinement for tall cylindrical strips with two synthetic rims.
//! Keep every boundary edge. The inner columns are staggered between rim
//! samples so even a diagonal crosses at most one rim interval (#14983).
use super::CylinderPlan;
use std::iter::once;

pub(super) fn stitch(plan: &CylinderPlan, indices: &mut Vec<u32>, mut emit: impl FnMut(f64, f64)) {
    let rim = &plan.bottom_rim;
    debug_assert_eq!(rim, &plan.top_rim);
    let n = (rim.len() - 1) as u32;
    let start = rim[0].1;
    let span = rim[n as usize].0;
    let heights = &plan.interior_heights;
    let left = 2 * (n + 1);
    let right = left + plan.start_mid_heights.len() as u32;
    let first = right + plan.end_mid_heights.len() as u32;
    let last = first + n * (heights.len() as u32 - 1);

    for (row, &z) in heights.iter().enumerate() {
        for col in 0..n {
            let offset = span * f64::from(col + 1) / f64::from(n + 1);
            emit((start + offset).rem_euclid(std::f64::consts::TAU), z);
            if row > 0 && col > 0 {
                let i = first + (row as u32 - 1) * n + (col - 1);
                indices.extend_from_slice(&[i, i + 1, i + n + 1, i, i + n + 1, i + n]);
            }
        }
    }

    // Each rim has n+1 vertices facing n interior columns.
    for i in 0..n {
        let top = n + 1 + i;
        indices.extend_from_slice(&[i, i + 1, first + i, last + i, top + 1, top]);
        if i + 1 < n {
            indices.extend_from_slice(&[
                i + 1,
                first + i + 1,
                first + i,
                last + i,
                last + i + 1,
                top + 1,
            ]);
        }
    }

    let column = |col: u32| {
        heights
            .iter()
            .enumerate()
            .map(move |(i, &z)| (z, first + i as u32 * n + col))
    };
    join(
        generator(plan, 0, left, &plan.start_mid_heights),
        column(0),
        indices,
    );
    join(
        column(n - 1),
        generator(plan, n, right, &plan.end_mid_heights),
        indices,
    );
}

fn generator<'a>(
    plan: &CylinderPlan,
    bottom: u32,
    base: u32,
    middle: &'a [f64],
) -> impl Iterator<Item = (f64, u32)> + 'a {
    once((plan.min_z, bottom))
        .chain(
            middle
                .iter()
                .enumerate()
                .map(move |(i, &z)| (z, base + i as u32)),
        )
        .chain(once((plan.max_z, bottom + plan.bottom_rim.len() as u32)))
}

// Between parallel columns, the shorter new diagonal has the smaller
// height difference. Advance exactly one side per triangle.
fn join(
    left: impl Iterator<Item = (f64, u32)>,
    right: impl Iterator<Item = (f64, u32)>,
    out: &mut Vec<u32>,
) {
    let mut l = left.peekable();
    let mut r = right.peekable();
    let mut a = l.next().unwrap();
    let mut b = r.next().unwrap();
    loop {
        let advance_left = match (l.peek(), r.peek()) {
            (Some(x), Some(y)) => (x.0 - b.0).abs() <= (a.0 - y.0).abs(),
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (None, None) => break,
        };
        let edge = [a.1, b.1];
        let next = if advance_left {
            a = l.next().unwrap();
            a.1
        } else {
            b = r.next().unwrap();
            b.1
        };
        out.extend_from_slice(&[edge[0], edge[1], next]);
    }
}
