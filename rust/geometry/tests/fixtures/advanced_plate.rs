// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A plate and a drum as an `IfcAdvancedBrep`, and what to measure on them.

use super::solid::{reversed, Bound, Round, Solid};
use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{Mesh, TessellationQuality};

/// West, south, east and north side.
pub type Place = [f64; 4];
pub type Corners = Vec<[f64; 3]>;

pub fn rect([x0, y0, x1, y1]: Place, z: f64) -> Corners {
    vec![[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]]
}

pub fn back(mut corners: Corners) -> Corners {
    corners.reverse();
    corners
}

/// A plate 4 m by 3 m and 1 m thick, and beside it a drum, so that the shell has a
/// round face.
#[derive(Clone)]
pub struct Plate {
    pub solid: Solid,
    pub top: usize,
    /// How many of the faces belong to the drum. They come first.
    pub drum: usize,
}

pub const PLATE: Place = [0., 0., 4., 3.];
pub const DEEP: f64 = 0.5;

impl Plate {
    /// With `corners` on the rim of its top, and all its walls but those in `open`.
    pub fn new(corners: &Corners, open: &[usize]) -> Self {
        Self::at(0., corners, open)
    }

    /// The same, `far` from the origin.
    pub fn at(far: f64, corners: &Corners, open: &[usize]) -> Self {
        let mut solid = Solid::new();
        solid.far = far;
        let (low, high) = (solid.circle(0., 10., 0.5, 2), solid.circle(1., 10., 0.5, 2));
        solid.walls(&low, &high, false, Round::Cylinder);
        let (down, up) = (solid.level(0., false), solid.level(1., true));
        solid.filled(down, &reversed(&low.edges), true);
        solid.filled(up, &high.edges, true);
        let (down, top) = (solid.level(0., false), solid.level(1., true));
        let drum = solid.faces.len();
        let mut plate = Self { solid, top, drum };
        plate.face(down, &back(corners.iter().map(|&[x, y, _]| [x, y, 0.]).collect()));
        plate.walls(corners, 0., 1., open);
        plate
    }

    /// The plate alone: a shell of plane faces only (#16094).
    pub fn bare(mut self) -> Self {
        self.solid.faces.drain(..self.drum);
        self.drum = 0;
        self
    }

    /// The plate with its drum and without it, if it has one.
    pub fn both(self) -> Vec<(&'static str, Self)> {
        let bare = self.clone().bare();
        if self.drum == 0 { vec![("bare", bare)] } else { vec![("with a drum", self), ("bare", bare)] }
    }

    /// A filled face.
    pub fn face(&mut self, plane: usize, corners: &Corners) {
        let edges = self.solid.polygon(corners);
        self.solid.filled(plane, &edges, true);
    }

    pub fn holed(&mut self, plane: usize, corners: &Corners, hole: &Corners) {
        let (outer, inner) = (self.solid.polygon(corners), self.solid.polygon(hole));
        self.solid.holed(plane, &outer, &inner);
    }

    /// Walls under each side of `corners`, which run round what they enclose
    /// counter-clockwise, or clockwise round a recess.
    pub fn walls(&mut self, corners: &Corners, from: f64, to: f64, open: &[usize]) {
        for i in (0..corners.len()).filter(|i| !open.contains(i)) {
            let ([x0, y0, _], [x1, y1, _]) = (corners[i], corners[(i + 1) % corners.len()]);
            let plane = self.solid.plane([x0, y0, from], [y1 - y0, x0 - x1, 0.]);
            self.face(plane, &vec![[x0, y0, from], [x1, y1, from], [x1, y1, to], [x0, y0, to]]);
        }
    }

    /// Flat walls between two outlines with as many corners each, as `walls` has them.
    pub fn between(&mut self, low: &Corners, high: &Corners) {
        for i in 0..low.len() {
            let next = (i + 1) % low.len();
            let [u, v] = [low[next], high[i]].map(|p| [0, 1, 2].map(|axis| p[axis] - low[i][axis]));
            let plane = self.solid.plane(low[i], [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
            self.face(plane, &vec![low[i], low[next], high[next], high[i]]);
        }
    }

    /// The outer walls of a block from the ground to the top, each with a wrong sense and so
    /// drawn from behind. `outward` says where the axes of their planes point, and `trimmed`
    /// whether each wall lies on a rectangle of its plane instead.
    pub fn reversed_walls(&mut self, corners: &Corners, outward: bool, trimmed: bool) {
        let out = if outward { 1. } else { -1. };
        for i in 0..corners.len() {
            let ([x0, y0, _], [x1, y1, _]) = (corners[i], corners[(i + 1) % corners.len()]);
            let mut plane = self.solid.plane([x0, y0, 0.], [out * (y1 - y0), out * (x0 - x1), 0.]);
            if trimmed {
                plane = self.solid.add(&format!("IFCRECTANGULARTRIMMEDSURFACE(#{plane},-9.,-9.,9.,9.,.T.,.T.)"));
            }
            let edges = self.solid.polygon(&[[x0, y0, 0.], [x1, y1, 0.], [x1, y1, 1.], [x0, y0, 1.]]);
            self.solid.marked(plane, &[(edges, Bound::Outline, false)]);
        }
    }

    /// The walls and the floor of a recess, and a filled face over it.
    pub fn recess(&mut self, place: Place, open: &[usize]) {
        self.walls(&back(rect(place, 1.)), DEEP, 1., open);
        let floor = self.solid.level(DEEP, true);
        self.face(floor, &rect(place, DEEP));
        self.face(self.top, &back(rect(place, 1.)));
    }

    /// The walls and the underside of a block as high as the plate.
    pub fn block_under(&mut self, place: Place) {
        self.walls(&rect(place, 1.), 0., 1., &[]);
        let under = self.solid.level(0., false);
        self.face(under, &back(rect(place, 0.)));
    }
}

pub fn parts(mesh: &Mesh) -> impl Iterator<Item = [[f64; 3]; 3]> + '_ {
    let at = |i: &u32| [0, 1, 2].map(|axis| f64::from(mesh.positions[3 * *i as usize + axis]) + mesh.origin[axis]);
    mesh.indices.chunks_exact(3).map(move |t| [at(&t[0]), at(&t[1]), at(&t[2])])
}

/// Upward and downward area in the top of the plate.
pub fn top(mesh: &Mesh) -> (f64, f64) {
    let (mut up, mut down) = (0., 0.);
    for [a, b, c] in parts(mesh).filter(|t| t.iter().all(|p| p[0] < 5. && (p[2] - 1.).abs() < 1e-6)) {
        let area = 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
        if area > 0. {
            up += area;
        } else {
            down -= area;
        }
    }
    (up, down)
}

/// Upward less downward area at one height within a place.
pub fn up_in(mesh: &Mesh, [x0, y0, x1, y1]: Place, z: f64) -> f64 {
    let inside = |p: &[f64; 3]| p[0] >= x0 && p[1] >= y0 && p[0] <= x1 && p[1] <= y1 && p[2] == z;
    let area = |[a, b, c]: [[f64; 3]; 3]| 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    parts(mesh).filter(|t| t.iter().all(inside)).map(area).sum()
}

/// The edges without a partner and the volume without the drum.
pub fn open_and_volume(mesh: &Mesh, drum: bool) -> (usize, f64) {
    let edges = EdgeLedger::build(mesh, VertexKey::GridMul(1e6), Degenerate::Reject);
    assert!(!edges.rejected() && !edges.is_empty());
    let step = std::f64::consts::TAU / 37.;
    let drum = if drum { 0.25 * 18.5 * step.sin() } else { 0. };
    (edges.unbalanced().count(), signed_volume(mesh) - drum)
}

pub const LEVELS: [TessellationQuality; 5] = [
    TessellationQuality::Lowest,
    TessellationQuality::Low,
    TessellationQuality::Medium,
    TessellationQuality::High,
    TessellationQuality::Highest,
];

/// The levels to look at: plane faces alone do not change with them, so their proof
/// must not either.
fn levels(plate: &Plate) -> Vec<TessellationQuality> {
    if plate.drum == 0 { LEVELS.to_vec() } else { vec![plate.solid.quality] }
}

pub fn assert_cut(what: &str, plate: Plate, area: f64, volume: f64) {
    for (kind, mut plate) in plate.both() {
        for quality in levels(&plate) {
            plate.solid.quality = quality;
            let (what, mesh) = (format!("{what}, {kind}, {quality:?}"), plate.solid.clone().mesh());
            let ((open, got), (up, down)) = (open_and_volume(&mesh, plate.drum > 0), top(&mesh));
            assert_eq!(open, 0, "{what}: edges without a partner");
            assert!((got - volume).abs() < 1e-3, "{what}: {got} m3, not {volume}");
            assert!((up - area).abs() < 1e-5 && down < 1e-9, "{what}: {up} m2 up and {down} m2 down, not {area}");
        }
    }
}

/// Nothing is cut: the top and the lid lie on each other as the file gives them.
pub fn assert_uncut(what: &str, plate: Plate, area: f64) {
    for (kind, mut plate) in plate.both() {
        for quality in levels(&plate) {
            plate.solid.quality = quality;
            let (up, down) = top(&plate.solid.clone().mesh());
            assert!((up + down - area).abs() < 1e-5, "{what}, {kind}, {quality:?}: {up} m2 up and {down} m2 down, not {area} together");
        }
    }
}

/// Upward less downward area at the height of the top, and at that of the underside.
pub fn looks(mesh: &Mesh) -> [f64; 2] {
    [1., 0.].map(|z| {
        let level = |t: &[[f64; 3]; 3]| t.iter().all(|p| p[0] < 5. && (p[2] - z).abs() < 1e-6);
        let area = |[a, b, c]: [[f64; 3]; 3]| 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
        parts(mesh).filter(level).map(area).sum()
    })
}

/// How the faces of `plate` look as they are drawn, with its drum and without it.
pub fn assert_drawn(what: &str, plate: Plate, expected: [f64; 2]) {
    for (kind, mut plate) in plate.both() {
        for quality in LEVELS {
            plate.solid.quality = quality;
            let got = looks(&plate.solid.clone().drawn());
            assert!((0..2).all(|k| (got[k] - expected[k]).abs() < 1e-5), "{what}, {kind}, {quality:?}: {got:?} m2 up, not {expected:?}");
        }
    }
}

pub const LID: Place = [1., 1., 3., 2.];
pub const BESIDE: Place = [0., 4., 3., 6.];

/// A recess under a lid that proves itself an opening.
pub fn one_recess() -> Plate {
    let whole = rect(PLATE, 1.);
    let mut plate = Plate::new(&whole, &[]);
    plate.face(plate.top, &whole);
    plate.recess(LID, &[]);
    plate
}
