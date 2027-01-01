// SPDX-License-Identifier: MPL-2.0
//! Interior refinement for tall cylindrical strips with two synthetic rims.
//! Keep every boundary edge. The inner columns are staggered between rim
//! samples so even a diagonal crosses at most one rim interval (#14983).
use super::super::angular::wrap;
use super::strip::{join, push_tri};
use super::CylinderPlan;

/// `(height, vertex)` along one vertical boundary or interior column.
type Column = Vec<(f64, u32)>;

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn stitch(plan: &CylinderPlan, positions: &mut Vec<f32>, indices: &mut Vec<u32>) {
    let rim = &plan.bottom_rim;
    // Interior heights exist only once refine_point_rims has copied one rim
    // to the other, so a single station list places both.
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
            plan.push(positions, wrap(start + offset), z);
            if row > 0 && col > 0 {
                let i = first + (row as u32 - 1) * n + (col - 1);
                push_tri(indices, i, i + 1, i + n + 1);
                push_tri(indices, i, i + n + 1, i + n);
            }
        }
    }

    // Each rim has n+1 vertices facing n interior columns.
    for i in 0..n {
        let top = n + 1 + i;
        push_tri(indices, i, i + 1, first + i);
        push_tri(indices, last + i, top + 1, top);
        if i + 1 < n {
            push_tri(indices, i + 1, first + i + 1, first + i);
            push_tri(indices, last + i, last + i + 1, top + 1);
        }
    }

    let start_side = generator(plan, 0, left, &plan.start_mid_heights);
    let end_side = generator(plan, n, right, &plan.end_mid_heights);
    join(&start_side, &column(heights, first, n), indices);
    join(&column(heights, first + n - 1, n), &end_side, indices);
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn column(heights: &[f64], base: u32, step: u32) -> Column {
    let mut line = Vec::with_capacity(heights.len());
    let mut vertex = base;
    for &z in heights {
        line.push((z, vertex));
        vertex += step;
    }
    line
}

fn generator(plan: &CylinderPlan, bottom: u32, base: u32, middle: &[f64]) -> Column {
    let mut line = vec![(plan.min_z, bottom)];
    line.extend_from_slice(&column(middle, base, 1));
    line.push((plan.max_z, bottom + plan.bottom_rim.len() as u32));
    line
}
