// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! How far written coordinates may bend a flat surface. A source that writes
//! three decimals moved every vertex by up to half a millimetre along each axis.
//! CityGML declares no grid, so the decimals themselves are the evidence.

use crate::bag::PlaneBand;
use crate::tessellate::Rounding;
use crate::CityError;
use ifc_lite_geometry::cmp_f64_nan_last;
use ifc_lite_geometry::math::v3::{dot, normalize, sub, V3};

/// Coarser steps than a millimetre (for metres) could hide a real bend.
const FEWEST_DECIMALS: usize = 3;

/// How often the plane is fitted again. Real roofs hold after five at most.
const MAX_FITS: usize = 8;

/// The most decimals written in the coordinates of one polygon.
#[derive(Clone, Copy, Default)]
pub(crate) struct Decimals {
    most: usize,
    /// An exponent hides how many decimals the value has.
    exponent: bool,
}

impl Decimals {
    pub(crate) fn read(&mut self, coordinates: &str) {
        for token in coordinates.split_whitespace() {
            self.exponent |= token.contains(['e', 'E']);
            let decimals = token.split_once('.').map_or(0, |(_, decimals)| decimals.len());
            self.most = self.most.max(decimals);
        }
    }

    pub(crate) fn rounding(self) -> Rounding {
        match i32::try_from(self.most) {
            Ok(most) if !self.exponent && self.most >= FEWEST_DECIMALS => Rounding::Step(10f64.powi(-most)),
            _ => Rounding::Unknown,
        }
    }
}

/// The band around some plane that holds every point, if rounding to multiples
/// of `step` explains its width. Any such plane will do. `normal` is tried first,
/// and then planes fitted with more weight on the points that lie farthest off.
pub(crate) fn plane_band(points: &[V3], normal: V3, step: f64) -> Result<PlaneBand, CityError> {
    let anchor = points[0];
    let points_at: Vec<V3> = points.iter().map(|&p| sub(p, anchor)).collect();
    // f64 noise of reading and subtracting coordinates of this size.
    let noise = 4.0 * f64::EPSILON * points.iter().flatten().fold(0.0, |most: f64, v| most.max(v.abs()));
    let up = (0..3).max_by(|&a, &b| cmp_f64_nan_last(normal[a].abs(), normal[b].abs())).unwrap_or(2);
    let mut weights = vec![1.0; points.len()];
    let mut plane = normal;
    let mut first = None;
    for fits in 0..=MAX_FITS {
        let (low, high) = points_at
            .iter()
            .map(|&p| dot(p, plane))
            .fold((0.0f64, 0.0f64), |(low, high), d| (low.min(d), high.max(d)));
        // Rounding by at most half a step on every axis puts a point within half
        // of this of its plane, so all of them lie in a band that is this wide.
        let limit = step * plane.iter().map(|n| n.abs()).sum::<f64>();
        let band = PlaneBand { width: high - low, limit };
        if band.width <= limit + noise {
            return Ok(band);
        }
        if fits > 0 {
            let middle = (low + high) / 2.0;
            for (weight, &p) in weights.iter_mut().zip(&points_at) {
                *weight *= (dot(p, plane) - middle).abs() / band.width;
            }
        }
        first.get_or_insert(band);
        match fit(&points_at, &weights, up) {
            Some(next) => plane = next,
            None => break,
        }
    }
    let band = first.map(|band| format!(": {band}")).unwrap_or_default();
    Err(CityError::Invalid(format!("non-planar surface exceeds the rounding of its coordinates{band}")))
}

/// The unit normal of the weighted least-squares plane, seen along the axis `up`.
fn fit(points: &[V3], weights: &[f64], up: usize) -> Option<V3> {
    let (a, b) = ((up + 1) % 3, (up + 2) % 3);
    let total = weights.iter().sum::<f64>();
    let mean: V3 = std::array::from_fn(|k| points.iter().zip(weights).map(|(p, w)| p[k] * w).sum::<f64>() / total);
    let moment = |i: usize, j: usize| {
        points.iter().zip(weights).map(|(p, w)| w * (p[i] - mean[i]) * (p[j] - mean[j])).sum::<f64>()
    };
    let (aa, bb, ab, au, bu) = (moment(a, a), moment(b, b), moment(a, b), moment(a, up), moment(b, up));
    // Not positive (or NaN) if the weight rests on a line.
    let determinant = Some(aa * bb - ab * ab).filter(|&d| d > 0.0)?;
    let mut normal = [1.0; 3];
    normal[a] = (bu * ab - au * bb) / determinant;
    normal[b] = (au * ab - bu * aa) / determinant;
    normalize(normal, f64::MIN_POSITIVE)
}
