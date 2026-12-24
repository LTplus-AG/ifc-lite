// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One exact case: how to write its model, and what must come out of it.

use super::measure::{farthest_corner, measure, Measured};
use super::{StepModel, P3};
use ifc_lite_processing::{process, ProcessingRequest, ProcessingResult};

/// How far a face may lie from where the file puts it, on average over the
/// surface: half a step of the kernel's 1/65536 m grid (7.6 um) and half an
/// `f32` step at 64 m (1.9 um). Times the surface it is a volume.
const FACE_SHIFT_M: f64 = 1.0e-5;
/// The same for a single extreme vertex: a whole grid step and some `f32`.
const BOUNDS_TOLERANCE_M: f64 = 2.0e-5;
/// Half an `f32` step relative to the value, added to both for the size of the
/// shape: 0.4 um for a common wall, 30 um for one 500 m long.
const HALF_F32_STEP: f64 = 1.0 / (1u64 << 24) as f64;
/// For cases that no grid may change. The product stands up to 3 m from the
/// origin, where half an `f32` step is 0.12 um.
const ROUNDED_ONLY_M: f64 = 5.0e-7;
/// Relative. A fin or a doubled face adds more than this.
const AREA_TOLERANCE: f64 = 2.0e-4;
/// A cut may need more triangles than the least possible number, not many
/// more: extra ones cost every later stage and every frame.
const TRIANGLE_FACTOR: usize = 2;

/// Where a case is placed: its frame's origin, Z and X in the world.
#[derive(Clone, Copy, Debug)]
pub struct Site {
    pub name: &'static str,
    pub at: P3,
    pub z: P3,
    pub x: P3,
}

pub const NEAR: Site = Site {
    name: "near",
    at: [2.0, 3.0, 1.0],
    z: [0.0, 0.0, 1.0],
    x: [1.0, 0.0, 0.0],
};
/// Exactly 40 km out: 32, 24, 40 is a right triangle.
const FAR: Site = Site {
    name: "40 km away",
    at: [32_000.0, 24_000.0, 400.0],
    ..NEAR
};

impl Site {
    /// This place, tilted about X so that a slope of 3 in 4 results.
    pub fn tilted(self) -> Self {
        Self {
            z: [0.0, -0.6, 0.8],
            ..self
        }
    }

    pub fn to_local(self, p: P3) -> P3 {
        let (z, x) = (self.z, self.x);
        let y = [
            z[1] * x[2] - z[2] * x[1],
            z[2] * x[0] - z[0] * x[2],
            z[0] * x[1] - z[1] * x[0],
        ];
        let d = [0, 1, 2].map(|k| p[k] - self.at[k]);
        [x, y, z].map(|axis| axis[0] * d[0] + axis[1] * d[1] + axis[2] * d[2])
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Closure {
    /// Every edge joins two triangles.
    Manifold,
    /// The exact shape has an edge where four faces meet, so only the balance
    /// of directions can be asked for, and no Euler number.
    PinchedEdge,
}

/// The hand-calculated result.
#[derive(Clone, Debug)]
pub struct Expected {
    pub volume: f64,
    pub area: f64,
    pub bounds: (P3, P3),
    /// The fewest triangles that can close this shape.
    pub min_triangles: usize,
    pub euler: i64,
    pub closure: Closure,
    pub detail: Detail,
}

/// What only some cases have.
#[derive(Clone, Debug, Default)]
pub struct Detail {
    /// Corners in the product's own frame that must be there: volume, surface
    /// and bounds alone can be right for a mirrored or a broken shape.
    pub corners: Vec<P3>,
    pub facets: Facets,
    /// Allows no grid, only the rounding of finished corners to `f32`.
    pub rounded_only: bool,
}

impl Expected {
    /// The same, and `corners` must be there.
    pub fn with_corners(mut self, corners: Vec<P3>) -> Self {
        self.detail.corners = corners;
        self
    }

    /// The same, but no face may be moved to a grid.
    pub fn rounded_only(mut self) -> Self {
        self.detail.rounded_only = true;
        self
    }

    /// How far a face may lie from its place, and a corner.
    pub fn tolerances(&self) -> (f64, f64) {
        let rounding = size(self) * HALF_F32_STEP;
        if self.detail.rounded_only {
            let limit = ROUNDED_ONLY_M + rounding;
            return (limit, limit);
        }
        (FACE_SHIFT_M + rounding, BOUNDS_TOLERANCE_M + rounding)
    }
}

/// How far straight steps may take a round shape from the exact one: this
/// much too little and this much too much.
#[derive(Clone, Copy, Debug, Default)]
pub struct Facets {
    pub volume: (f64, f64),
    pub area: (f64, f64),
    /// How far an extreme point may lie inside the exact bounds.
    pub bounds: f64,
}

/// The front face of a plate that is cut straight through its thickness.
/// Everything about the plate follows from it.
#[derive(Clone, Copy, Debug)]
pub struct Face {
    pub area: f64,
    /// Of all contours, those of holes included.
    pub perimeter: f64,
    /// Corners of all contours.
    pub vertices: usize,
    pub holes: usize,
    /// Separate parts the plate falls into.
    pub pieces: usize,
}

impl Face {
    /// The plate of this face, `thickness` thick.
    ///
    /// A face with `v` corners, `h` holes and `p` pieces takes `v + 2h - 2p`
    /// triangles. There are two of them, and one rectangle per side of a
    /// contour: `2 (v + 2h - 2p) + 2v = 4 (v + h - p)`.
    pub fn plate(self, thickness: f64, bounds: (P3, P3)) -> Expected {
        Expected {
            volume: self.area * thickness,
            area: 2.0 * self.area + self.perimeter * thickness,
            bounds,
            min_triangles: 4 * (self.vertices + self.holes - self.pieces),
            euler: 2 * self.pieces as i64 - 2 * self.holes as i64,
            closure: Closure::Manifold,
            detail: Detail::default(),
        }
    }
}

type Build = Box<dyn Fn(&mut StepModel, u32) -> u32>;

pub struct Case {
    pub name: String,
    /// Writes the product into the given placement and returns its id.
    build: Build,
    /// `None` when nothing is left to draw.
    expected: Option<Expected>,
    sites: [Site; 2],
    ifc2x3: bool,
}

impl Case {
    pub fn new(
        name: impl Into<String>,
        expected: Option<Expected>,
        build: impl Fn(&mut StepModel, u32) -> u32 + 'static,
    ) -> Self {
        Self {
            name: name.into(),
            build: Box::new(build),
            expected,
            sites: [NEAR, FAR],
            ifc2x3: false,
        }
    }

    /// The same case on a slope of 3 in 4.
    pub fn tilted(self) -> Self {
        Self {
            sites: self.sites.map(Site::tilted),
            ..self
        }
    }

    /// The same case in an IFC2X3 file. It can not share a file with others.
    pub fn as_ifc2x3(self) -> Self {
        Self {
            ifc2x3: true,
            ..self
        }
    }

    /// Writes the product at `placement` into `model`; returns its id.
    pub fn write(&self, model: &mut StepModel, placement: u32) -> u32 {
        (self.build)(model, placement)
    }

    /// The file with the product at `site`, and the product's id.
    pub fn model(&self, site: &Site) -> (StepModel, u32) {
        let mut model = StepModel::metres();
        if self.ifc2x3 {
            model = model.ifc2x3();
        }
        let frame = model.axis(site.at, site.z, site.x);
        let placement = model.placement(None, frame);
        let id = self.write(&mut model, placement);
        (model, id)
    }

    /// Near the origin and 40 km away. Runs both before failing, so one run
    /// shows all that is wrong.
    pub fn check(&self) {
        let mut wrong = Vec::new();
        for site in &self.sites {
            let (model, id) = self.model(site);
            let text = model.finish();
            let result = process(text.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
            wrong.extend(self.compare(site.name, &result, id, site));
        }
        assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
    }

    /// What differs between product `id` in `result` and this case.
    pub fn compare(
        &self,
        run: &str,
        result: &ProcessingResult,
        id: u32,
        site: &Site,
    ) -> Vec<String> {
        compare(
            &format!("{}, {run}", self.name),
            self.expected.as_ref(),
            result,
            id,
            site,
        )
    }
}

/// What differs between product `id` in `result` and `expected`, one line
/// each. `None` expects that nothing is drawn.
pub fn compare(
    run: &str,
    expected: Option<&Expected>,
    result: &ProcessingResult,
    id: u32,
    site: &Site,
) -> Vec<String> {
    let measured = measure(result, id, site);
    println!("{run}: {measured:?}");
    let found = match (expected, &measured) {
        (None, None) => Vec::new(),
        (None, Some(m)) => vec![format!("nothing should be left, got {m:?}")],
        (Some(_), None) => vec!["the product has no triangles".to_string()],
        (Some(e), Some(m)) => {
            let mut wrong = differences(e, m);
            if let Some((corner, off)) = farthest_corner(result, id, site, &e.detail.corners) {
                if off > e.tolerances().1 {
                    wrong.push(format!("no corner within {off:.1e} m of {corner:?}"));
                }
            }
            wrong
        }
    };
    let refused = result.stats.total_csg_failures;
    found
        .into_iter()
        .map(|d| format!("{run}: {d} (failed booleans: {refused})"))
        .collect()
}

/// The longest side of the bounds.
fn size(e: &Expected) -> f64 {
    (0..3).fold(0.0, |most: f64, k| most.max(e.bounds.1[k] - e.bounds.0[k]))
}

/// Whether `found` lies outside `exact`, less `slack.0` and more `slack.1`,
/// by more than `tolerance`.
fn outside(found: f64, exact: f64, slack: (f64, f64), tolerance: f64) -> bool {
    let allowed = exact - slack.0 - tolerance..=exact + slack.1 + tolerance;
    !allowed.contains(&found)
}

fn differences(e: &Expected, m: &Measured) -> Vec<String> {
    let mut wrong = Vec::new();
    let facets = e.detail.facets;
    let (shift, limit) = e.tolerances();
    let tolerance = e.area * shift;
    if outside(m.volume, e.volume, facets.volume, tolerance) {
        wrong.push(format!(
            "volume {} m3, calculated {} +- {tolerance:.1e}, facets {:?}",
            m.volume, e.volume, facets.volume
        ));
    }
    if outside(m.area, e.area, facets.area, e.area * AREA_TOLERANCE) {
        wrong.push(format!(
            "surface {} m2, calculated {}, facets {:?}",
            m.area, e.area, facets.area
        ));
    }
    let off = (0..3).any(|k| {
        let inwards = [m.bounds.0[k] - e.bounds.0[k], e.bounds.1[k] - m.bounds.1[k]];
        inwards
            .iter()
            .any(|&d| outside(d, 0.0, (0.0, facets.bounds), limit))
    });
    if off {
        wrong.push(format!("bounds {:?}, calculated {:?}", m.bounds, e.bounds));
    }
    if m.triangles > TRIANGLE_FACTOR * e.min_triangles {
        wrong.push(format!(
            "{} triangles, {} are enough",
            m.triangles, e.min_triangles
        ));
    }
    match e.closure {
        Closure::Manifold => {
            // Where less than 0.1 mm may be left, both sides of it would be
            // taken as one.
            let closed = if e.detail.rounded_only {
                m.balanced
            } else {
                m.watertight
            };
            if !closed {
                wrong.push("not watertight".to_string());
            }
            if m.open_edges != 0 {
                wrong.push(format!(
                    "{} edges without exactly two triangles",
                    m.open_edges
                ));
            }
            if m.euler != e.euler {
                wrong.push(format!("Euler number {}, calculated {}", m.euler, e.euler));
            }
        }
        Closure::PinchedEdge if !m.balanced => wrong.push("the surface is open".to_string()),
        Closure::PinchedEdge => {}
    }
    wrong
}
