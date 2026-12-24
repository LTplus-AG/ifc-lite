// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Small models, and what can be said about each by hand.

use crate::compare::{Products, COLOR};
use crate::scene::P3;
use ifc_lite_testkit::step_model::{real, refs, StepModel, P2};

pub const X: P3 = [1.0, 0.0, 0.0];
pub const Y: P3 = [0.0, 1.0, 0.0];
pub const Z: P3 = [0.0, 0.0, 1.0];

/// Red, green, blue and opacity, between 0 and 1.
pub type Rgba = [f64; 4];

pub struct Model {
    pub text: String,
    pub products: usize,
    /// The fewest triangles that can draw it.
    pub triangles: usize,
    /// Lowest and highest corner in metres, z up.
    pub bounds: (P3, P3),
    /// How far a color may be from the meshes', per channel.
    pub color: f64,
}

impl Model {
    /// Fails unless `products` are as many and as large as they were drawn.
    pub fn compare(&self, name: &str, products: &Products) {
        assert_eq!(products.len(), self.products, "{name}: products");
        let triangles: usize = products.values().map(|p| p.triangles.len()).sum();
        assert!(
            triangles >= self.triangles,
            "{name}: {triangles} triangles, at least {} are needed",
            self.triangles
        );
        // Back from y up to z up.
        let corners = products
            .values()
            .flat_map(|p| &p.triangles)
            .flat_map(|t| &t.corners)
            .map(|c| [c.at[0], -c.at[2], c.at[1]]);
        let (low, high) = bounds(corners);
        for k in 0..3 {
            let (wanted_low, wanted_high) = (self.bounds.0[k], self.bounds.1[k]);
            assert!(
                (low[k] - wanted_low).abs() < 1.0e-4 && (high[k] - wanted_high).abs() < 1.0e-4,
                "{name}: from {low:?} to {high:?}, not {:?}",
                self.bounds
            );
        }
    }
}

pub fn bounds(corners: impl IntoIterator<Item = P3>) -> (P3, P3) {
    corners.into_iter().fold(
        ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]),
        |(low, high), p| {
            (
                [0, 1, 2].map(|k| low[k].min(p[k])),
                [0, 1, 2].map(|k| high[k].max(p[k])),
            )
        },
    )
}

/// Writes a model and keeps count of what is in it.
pub struct Drawing {
    pub step: StepModel,
    /// The frame all products stand in, if it is not the world.
    site: Option<u32>,
    corners: Vec<P3>,
    products: usize,
    triangles: usize,
}

impl Drawing {
    pub fn new(step: StepModel) -> Self {
        Self {
            step,
            site: None,
            corners: Vec::new(),
            products: 0,
            triangles: 0,
        }
    }

    pub fn metres() -> Self {
        Self::new(StepModel::metres())
    }

    /// An `IfcSite` at `at`, its x axis along `x`, for all products to come.
    /// Their corners must then be given in the world.
    pub fn stand_on_site(&mut self, at: P3, x: P3) {
        let frame = self.step.axis(at, Z, x);
        let placement = self.step.placement(None, frame);
        self.step.add(&format!(
            "IFCSITE('{:0<22}',$,$,$,$,#{placement},$,$,.ELEMENT.,$,$,$,$,$)",
            "site"
        ));
        self.site = Some(placement);
    }

    /// `item` gets a surface color.
    pub fn paint(&mut self, item: u32, color: Rgba) {
        self.finish_with(item, color, "$,$,.FLAT.");
    }

    /// The same, `shine` being the last three values of the rendering:
    /// SpecularColour, SpecularHighlight and ReflectanceMethod.
    pub fn finish_with(&mut self, item: u32, [r, g, b, opacity]: Rgba, shine: &str) {
        let [r, g, b, clear] = [r, g, b, 1.0 - opacity].map(real);
        let color = self.step.add(&format!("IFCCOLOURRGB($,{r},{g},{b})"));
        let rendering = self.step.add(&format!(
            "IFCSURFACESTYLERENDERING(#{color},{clear},$,$,$,$,{shine})"
        ));
        let style = self
            .step
            .add(&format!("IFCSURFACESTYLE($,.BOTH.,(#{rendering}))"));
        self.step
            .add(&format!("IFCSTYLEDITEM(#{item},(#{style}),$)"));
    }

    /// A Body made of several solids.
    pub fn body(&mut self, solids: &[u32]) -> u32 {
        self.step.add(&format!(
            "IFCSHAPEREPRESENTATION($,'Body','SweptSolid',({}))",
            refs(solids)
        ))
    }

    fn placement(&mut self, at: P3) -> u32 {
        let frame = self.step.axis(at, Z, X);
        self.step.placement(self.site, frame)
    }

    /// A product that draws `shape` at `at`, and the `triangles` and `corners`
    /// it has in the world.
    pub fn product(
        &mut self,
        shape: u32,
        at: P3,
        triangles: usize,
        corners: impl IntoIterator<Item = P3>,
    ) -> u32 {
        let placement = self.placement(at);
        self.counted(triangles, corners);
        self.step.product_of("IFCMEMBER", placement, shape)
    }

    /// The same with a GlobalId, as it stands in the file.
    pub fn product_with_guid(&mut self, guid: &str, shape: u32, at: P3, size: P3) -> u32 {
        let placement = self.placement(at);
        self.counted(12, box_corners(at, size));
        let definition = self
            .step
            .add(&format!("IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}))"));
        self.step.add(&format!(
            "IFCMEMBER('{guid}',$,$,$,$,#{placement},#{definition},$,$)"
        ))
    }

    fn counted(&mut self, triangles: usize, corners: impl IntoIterator<Item = P3>) {
        self.products += 1;
        self.triangles += triangles;
        self.corners.extend(corners);
    }

    /// A block of `size` from the origin on.
    pub fn block(&mut self, size: P3) -> u32 {
        self.step
            .prism(([0.0; 3], Z, X), &rectangle(size[0], size[1]), size[2])
    }

    /// A product that is one block at `at`.
    pub fn block_at(&mut self, at: P3, size: P3) -> u32 {
        let body = self.block(size);
        let shape = self.body(&[body]);
        self.product(shape, at, 12, box_corners(at, size));
        body
    }

    pub fn finish(self) -> Model {
        Model {
            text: self.step.finish(),
            products: self.products,
            triangles: self.triangles,
            bounds: bounds(self.corners),
            color: COLOR,
        }
    }
}

pub fn rectangle(a: f64, b: f64) -> [P2; 4] {
    [[0.0, 0.0], [a, 0.0], [a, b], [0.0, b]]
}

pub fn box_corners(at: P3, size: P3) -> [P3; 2] {
    [at, [0, 1, 2].map(|k| at[k] + size[k])]
}

/// How `IfcCartesianTransformationOperator3D` moves a copy: the point
/// `(a, b, c)` goes to `at + a scale.0 x + b scale.1 y + c scale.2 z`.
#[derive(Clone, Copy)]
pub struct Operator {
    pub axes: [P3; 3],
    pub at: P3,
    pub scale: P3,
}

pub const PLAIN: Operator = Operator {
    axes: [X, Y, Z],
    at: [0.0; 3],
    scale: [1.0; 3],
};

impl Operator {
    pub fn apply(&self, p: P3) -> P3 {
        let [x, y, z] = self.axes;
        let [a, b, c] = [0, 1, 2].map(|k| p[k] * self.scale[k]);
        [0, 1, 2].map(|k| self.at[k] + a * x[k] + b * y[k] + c * z[k])
    }

    pub fn write(&self, step: &mut StepModel) -> u32 {
        let [x, y, z] = self.axes.map(|axis| step.direction(axis));
        let at = step.point(self.at);
        let [a, b, c] = self.scale.map(real);
        step.add(&format!(
            "IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM(#{x},#{y},#{at},{a},#{z},{b},{c})"
        ))
    }
}

/// An L in plan, away from the origin and unlike itself in any mirror, from
/// z = 0.3 to 0.8: 20 triangles.
const L_SHAPE: [P2; 6] = [
    [0.2, 0.1],
    [1.4, 0.1],
    [1.4, 0.5],
    [0.6, 0.5],
    [0.6, 1.0],
    [0.2, 1.0],
];

pub fn l_corners() -> impl Iterator<Item = P3> {
    [0.3, 0.8]
        .into_iter()
        .flat_map(|z| L_SHAPE.map(|[x, y]| [x, y, z]))
}

/// The L as a shape to copy.
pub fn l_shape(step: &mut StepModel) -> u32 {
    let body = step.prism(([0.0, 0.0, 0.3], Z, X), &L_SHAPE, 0.5);
    let shape = step.shape("SweptSolid", body);
    step.map(shape)
}

/// `copies` of the L, each a product of its own, 5 m apart, and all of them
/// `times` over: a writer may share a shape only from some number on.
pub fn l_copies(copies: &[Operator], times: usize) -> Model {
    let mut drawing = Drawing::metres();
    let map = l_shape(&mut drawing.step);
    for i in 0..copies.len() * times {
        let copy = copies[i % copies.len()];
        let at = [5.0 * i as f64, 0.0, 0.0];
        let operator = copy.write(&mut drawing.step);
        let shape = drawing.step.mapped(map, operator);
        let corners = l_corners().map(|p| moved(copy.apply(p), at));
        drawing.product(shape, at, 20, corners.collect::<Vec<_>>());
    }
    drawing.finish()
}

pub fn moved(p: P3, by: P3) -> P3 {
    [0, 1, 2].map(|k| p[k] + by[k])
}

/// An open surface over a grid of `cells` x `cells` squares of 0.1 m, each two
/// triangles, with a height that differs from corner to corner.
pub fn bumpy_grid(cells: usize) -> Model {
    let mut drawing = Drawing::metres();
    let side = cells + 1;
    let corners: Vec<P3> = (0..side * side)
        .map(|i| {
            let height = 0.01 * ((7 * i) % 5) as f64;
            [0.1 * (i % side) as f64, 0.1 * (i / side) as f64, height]
        })
        .collect();
    let triangles: Vec<[usize; 3]> = (0..cells * cells)
        .flat_map(|i| {
            // STEP counts from 1.
            let a = i / cells * side + i % cells + 1;
            [[a, a + 1, a + side + 1], [a, a + side + 1, a + side]]
        })
        .collect();
    face_set(&mut drawing, &corners, &triangles);
    drawing.finish()
}

/// A product that is an open `IfcTriangulatedFaceSet`. Indices begin at 1.
pub fn face_set(drawing: &mut Drawing, corners: &[P3], triangles: &[[usize; 3]]) {
    let points: Vec<String> = corners
        .iter()
        .map(|p| format!("({})", p.map(real).join(",")))
        .collect();
    let points = drawing
        .step
        .add(&format!("IFCCARTESIANPOINTLIST3D(({}))", points.join(",")));
    let faces: Vec<String> = triangles
        .iter()
        .map(|[a, b, c]| format!("({a},{b},{c})"))
        .collect();
    let item = drawing.step.add(&format!(
        "IFCTRIANGULATEDFACESET(#{points},$,.F.,({}),$)",
        faces.join(",")
    ));
    let shape = drawing.step.shape("Tessellation", item);
    drawing.product(shape, [0.0; 3], triangles.len(), corners.iter().copied());
}
