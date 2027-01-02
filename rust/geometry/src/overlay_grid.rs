// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one place where a float overlay gets its integer grid.
//!
//! Every float overlay of this crate starts here: one place builds the grid
//! and checks the coordinates it is built from. Each caller answers invalid
//! input in its own way. The fixed-grid composition is no float overlay; it
//! builds and checks its own grid.
//!
//! `clippy.toml` of this crate refuses the library's one-call float overlays
//! and its grid builders that read points. It does not catch other ways to
//! build a grid.

use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::integer::OverlayInt;
use i_overlay::core::overlay::ShapeType;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::overlay::FloatOverlay;
use i_overlay::i_float::adapter::FloatPointAdapter;
use i_overlay::i_float::float::rect::FloatRect;
use i_overlay::i_shape::base::data::Shapes;
use i_overlay::i_shape::source::float::resource::ShapeResource;

type Point = [f64; 2];

/// The integer grid of one overlay.
pub(crate) type Grid = FloatPointAdapter<Point, i32>;

/// The grid for these paths, chosen as the overlay itself chooses it. `None`
/// if a coordinate is invalid.
pub(crate) fn grid<S, C>(subject: &S, clip: &C) -> Option<Grid>
where
    S: ShapeResource<Point> + ?Sized,
    C: ShapeResource<Point> + ?Sized,
{
    grid_as(subject, clip)
}

/// The overlay of these paths on `grid`. Every point must lie within the paths
/// the grid was made for.
pub(crate) fn overlay_on<S, C>(
    grid: Grid,
    subject: &S,
    clip: &C,
    rule: OverlayRule,
    fill: FillRule,
) -> Shapes<Point>
where
    S: ShapeResource<Point> + ?Sized,
    C: ShapeResource<Point> + ?Sized,
{
    overlay_as(grid, subject, clip, rule, fill)
}

/// The overlay of these paths on their own grid. `None` if a coordinate is
/// invalid.
pub(crate) fn overlay<S, C>(
    subject: &S,
    clip: &C,
    rule: OverlayRule,
    fill: FillRule,
) -> Option<Shapes<Point>>
where
    S: ShapeResource<Point> + ?Sized,
    C: ShapeResource<Point> + ?Sized,
{
    Some(overlay_on(grid(subject, clip)?, subject, clip, rule, fill))
}

/// [`overlay`] on a grid of 64-bit integers.
#[cfg(feature = "csg_manifold_gate")]
pub(crate) fn overlay_wide<S, C>(
    subject: &S,
    clip: &C,
    rule: OverlayRule,
    fill: FillRule,
) -> Option<Shapes<Point>>
where
    S: ShapeResource<Point> + ?Sized,
    C: ShapeResource<Point> + ?Sized,
{
    let grid: FloatPointAdapter<Point, i64> = grid_as(subject, clip)?;
    Some(overlay_as(grid, subject, clip, rule, fill))
}

fn grid_as<I, S, C>(subject: &S, clip: &C) -> Option<FloatPointAdapter<Point, I>>
where
    I: OverlayInt,
    S: ShapeResource<Point> + ?Sized,
    C: ShapeResource<Point> + ?Sized,
{
    let points = subject.iter_paths().chain(clip.iter_paths()).flatten();
    let bounds = FloatRect::with_iter(points).ok()?.unwrap_or(FloatRect::zero());
    Some(FloatPointAdapter::new_conservative(bounds))
}

fn overlay_as<I, S, C>(
    grid: FloatPointAdapter<Point, I>,
    subject: &S,
    clip: &C,
    rule: OverlayRule,
    fill: FillRule,
) -> Shapes<Point>
where
    I: OverlayInt,
    S: ShapeResource<Point> + ?Sized,
    C: ShapeResource<Point> + ?Sized,
{
    let capacity = subject.iter_paths().chain(clip.iter_paths()).map(<[Point]>::len).sum();
    FloatOverlay::with_adapter(grid, capacity)
        .unsafe_add_source(subject, ShapeType::Subject)
        .unsafe_add_source(clip, ShapeType::Clip)
        .overlay(rule, fill)
}

#[cfg(test)]
#[path = "overlay_grid_tests.rs"]
mod tests;
