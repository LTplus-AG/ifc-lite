// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Bounded opaque straight and qualified curved fills. Unsupported paint refuses the whole page.
use super::PreparedPdfVectorPage;
use super::fill_paths::{point, rings, qualify};
use ifc_lite_geometry::{BooleanOp2D, ContourFillRule, FixedGridComposition, Ring2D};

pub(crate) struct FillShape {
    pub ordinal: u32,
    pub rgb: [f64; 3],
    pub rings: Vec<Ring2D>,
}
pub(crate) struct FillGeometry {
    pub shapes: Vec<FillShape>,
    pub grid_metres: f64,
    pub work: u64,
}
struct Budget {
    remaining: u64,
}
impl Budget {
    fn charge(&mut self, count: u64) -> Result<(), String> {
        self.remaining = self
            .remaining
            .checked_sub(count)
            .ok_or("PDF fill composition exceeds shared work budget")?;
        Ok(())
    }
    fn overlay(
        &mut self, context: &mut FixedGridComposition, a: usize, b: usize,
        op: BooleanOp2D, rule: ContourFillRule,
    ) -> Result<usize, String> {
        let n = (context.vertex_count(a)? + context.vertex_count(b)?) as u64;
        self.charge(n.checked_mul(n).and_then(|n|n.checked_mul(16))
            .ok_or("PDF fill edge budget overflow")?.max(1))?;
        context.overlay(a,b,op,rule)
    }

}
/// The fixed-grid output is a declared approximation. Grid error accumulates
/// through classification, clipping and paint-order booleans; reserve a grid
/// substantially finer than the requested tolerance for every possible pass.
pub(crate) fn compose(
    prepared: &PreparedPdfVectorPage,
    model_metres_from_pdf: [f64; 6],
    accept_partial: bool,
) -> Result<FillGeometry, String> {
    let fidelity = &prepared.fidelity;
    if fidelity.raster_only {
        return Err("PDF page has no vector drawing content; keep it as a raster reference".into());
    }
    if !fidelity.exact && !accept_partial {
        let n = fidelity.visible_omissions();
        return Err(format!(
            "PDF page is not exactly convertible ({n} visible {}); partial conversion needs explicit acceptance of its fidelity report",
            if n == 1 { "omission" } else { "omissions" }
        ));
    }
    if prepared.paths.is_empty() {
        return Err("PDF page has no convertible vector paths".into());
    }
    if prepared.paths.len() > 128 {
        return Err("PDF fill-page creation requires 1..128 convertible painted paths".into());
    }
    let paint_count: usize = prepared.paths.iter().map(|p| usize::from(p.paint.fills()) + usize::from(p.paint.strokes())).sum();
    let grid = prepared.tolerance_metres / ((paint_count * 4 + 4) as f64 * 16.);
    let mut budget = Budget {
        remaining: super::limits::PAGE_WORK_BUDGET,
    };
    let [x0, y0, x1, y1] = prepared.page_clip_pdf;
    let clip = vec![vec![
        point(model_metres_from_pdf, [x0, y0])?,
        point(model_metres_from_pdf, [x1, y0])?,
        point(model_metres_from_pdf, [x1, y1])?,
        point(model_metres_from_pdf, [x0, y1])?,
    ]];
    let flatten_error = prepared.tolerance_metres / 8.;
    // A round stroke contour has one polygonal approximation pass followed by
    // the shared grid operations above. Reserve half the declared tolerance
    // for its arc chords; the grid's per-pass allowance is substantially less
    // than the other half even at the one-paint minimum.
    let stroke_arc_error = prepared.tolerance_metres / 2.;
    let mut paths = Vec::with_capacity(prepared.paths.len() * 2);
    let mut paints = Vec::with_capacity(prepared.paths.len() * 2);
    for path in &prepared.paths {
        budget.charge(path.commands.len() as u64)?;
        if path.commands.len() > 4096 { return Err("PDF fill path exceeds command budget".into()); }
        if path.paint.fills() {
            paths.push(rings(&path.commands, path.state.model_metres_from_path,
                flatten_error, &mut budget.remaining)?);
            paints.push((path.operator_ordinal, path.state.fill_rgb, path.paint.even_odd()));
        }
        if path.paint.strokes() {
            paths.push(super::strokes::rings(&path.commands, path.paint.closes(), path.dash_closure, &path.state,
                &mut budget.remaining, stroke_arc_error).map_err(|e| format!("PDF operator {}: {e}", path.operator_ordinal))?);
            // A combined operator fills first, then strokes. Expansion retains
            // its original operator identity and distinct fill/stroke colours.
            paints.push((path.operator_ordinal, path.state.stroke_rgb, false));
        }
    }
    qualify(&paths, &clip, flatten_error, &mut budget.remaining)?;
    let count=paths.iter().map(|p|p.rings.iter().map(Vec::len).sum::<usize>()).sum::<usize>()
        + clip.iter().map(Vec::len).sum::<usize>();
    budget.charge((count as u64).checked_mul(count as u64).and_then(|n|n.checked_mul(16))
        .ok_or("PDF page lattice work overflow")?)?;
    let mut groups:Vec<_>=paths.into_iter().map(|p|p.rings).collect();
    let clip_id = groups.len();
    groups.push(clip);
    let mut context = FixedGridComposition::new(&groups, grid)?;
    let shapes = visible_shapes(&mut context, &paints, clip_id, &mut budget)?;
    Ok(FillGeometry {
        shapes,
        grid_metres: grid,
        work: super::limits::PAGE_WORK_BUDGET - budget.remaining,
    })
}

/// Composite topmost paint first so each lower layer loses exactly the ink
/// already covered above it. The clip is the final input group.
fn visible_shapes(
    context: &mut FixedGridComposition,
    paints: &[(u32, [f64; 3], bool)],
    clip_id: usize,
    budget: &mut Budget,
) -> Result<Vec<FillShape>, String> {
    let empty_id = clip_id + 1;
    let mut occluded = empty_id;
    let mut shapes = vec![];
    for (input, (ordinal, rgb, even_odd)) in paints.iter().enumerate().rev() {
        let rule = if *even_odd {
            ContourFillRule::EvenOdd
        } else {
            ContourFillRule::NonZero
        };
        let classified = budget.overlay(context, input, empty_id, BooleanOp2D::Union, rule)?;
        let clipped = budget.overlay(
            context, classified, clip_id,
            BooleanOp2D::Intersection,
            ContourFillRule::NonZero,
        )?;
        let visible = budget.overlay(
            context, clipped, occluded,
            BooleanOp2D::Difference,
            ContourFillRule::NonZero,
        )?;
        let visible=context.contours(visible)?;
        for i in 0..visible.shape_count() {
            let rings = visible.shape(i).ok_or("Missing PDF fill shape")?;
            if rings.len() > 64 || rings.iter().map(|r| r.len() + 1).sum::<usize>() > 2048 {
                return Err("PDF fill shape exceeds canonical annotation boundary budget".into());
            }
            shapes.push(FillShape {
                ordinal: *ordinal,
                rgb: *rgb,
                rings: rings.to_vec(),
            });
            if shapes.len() > 256 {
                return Err("PDF page exceeds 256 visible fill regions".into());
            }
        }
        // The bottom paint (input 0) is the last one composed: nothing below
        // it reads the occlusion, so its union would be charged for nothing.
        if input > 0 {
            occluded = budget.overlay(
                context, occluded, clipped,
                BooleanOp2D::Union,
                ContourFillRule::NonZero,
            )?;
        }
    }
    if shapes.is_empty() {
        return Err(
            "PDF page has no visible fill area after clipping and paint composition".into(),
        );
    }
    Ok(shapes)
}
