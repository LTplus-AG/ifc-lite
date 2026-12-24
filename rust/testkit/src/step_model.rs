// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A small STEP writer. It hands out the express ids, so a case reads as the
//! shapes it is made of. Lengths are in the file's unit, metres by default.

use crate::step_file;

pub type P2 = [f64; 2];
pub type P3 = [f64; 3];

pub struct StepModel {
    schema: &'static str,
    lines: Vec<String>,
}

/// `v` as a STEP REAL: always a decimal point, and `E` for an exponent.
pub fn real(v: f64) -> String {
    let text = format!("{v:?}");
    match text.split_once('e') {
        None => text,
        Some((mantissa, exponent)) if mantissa.contains('.') => format!("{mantissa}E{exponent}"),
        Some((mantissa, exponent)) => format!("{mantissa}.E{exponent}"),
    }
}

fn reals(values: &[f64]) -> String {
    values
        .iter()
        .map(|&v| real(v))
        .collect::<Vec<_>>()
        .join(",")
}

/// `ids` as a list of references.
pub fn refs(ids: &[u32]) -> String {
    ids.iter()
        .map(|id| format!("#{id}"))
        .collect::<Vec<_>>()
        .join(",")
}

impl StepModel {
    /// The same file as IFC2X3, whose products have no PredefinedType.
    pub fn ifc2x3(mut self) -> Self {
        self.schema = "IFC2X3";
        self
    }

    /// A file whose length unit is the metre.
    pub fn metres() -> Self {
        Self::with_units(|model| vec![model.add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)")])
    }

    /// A file whose project assigns the units that `write` writes.
    pub fn with_units(write: impl FnOnce(&mut Self) -> Vec<u32>) -> Self {
        let mut model = Self {
            schema: "IFC4",
            lines: Vec::new(),
        };
        let units = write(&mut model);
        let assignment = model.add(&format!("IFCUNITASSIGNMENT(({}))", refs(&units)));
        let guid = model.guid();
        model.add(&format!("IFCPROJECT('{guid}',$,$,$,$,$,$,$,#{assignment})"));
        model
    }

    /// Write one record and return its express id.
    pub fn add(&mut self, record: &str) -> u32 {
        let id = self.next_id();
        self.lines.push(format!("#{id}={record};"));
        id
    }

    fn next_id(&self) -> u32 {
        self.lines.len() as u32 + 1
    }

    /// A GlobalId no other record of this file has.
    fn guid(&self) -> String {
        format!("{:0>22}", self.next_id())
    }

    pub fn point(&mut self, p: P3) -> u32 {
        self.add(&format!("IFCCARTESIANPOINT(({}))", reals(&p)))
    }

    pub fn direction(&mut self, d: P3) -> u32 {
        self.add(&format!("IFCDIRECTION(({}))", reals(&d)))
    }

    /// An `IfcAxis2Placement3D`: its origin, local Z and local X.
    pub fn axis(&mut self, at: P3, z: P3, x: P3) -> u32 {
        let (at, z, x) = (self.point(at), self.direction(z), self.direction(x));
        self.add(&format!("IFCAXIS2PLACEMENT3D(#{at},#{z},#{x})"))
    }

    /// An `IfcLocalPlacement`, relative to `parent` if there is one.
    pub fn placement(&mut self, parent: Option<u32>, axis: u32) -> u32 {
        let parent = parent.map_or("$".to_string(), |id| format!("#{id}"));
        self.add(&format!("IFCLOCALPLACEMENT({parent},#{axis})"))
    }

    /// A closed line along `outline`, whose first point is not repeated.
    pub fn closed_line(&mut self, outline: &[P2]) -> u32 {
        let mut points: Vec<u32> = outline
            .iter()
            .map(|p| self.add(&format!("IFCCARTESIANPOINT(({}))", reals(p))))
            .collect();
        points.push(points[0]);
        self.add(&format!("IFCPOLYLINE(({}))", refs(&points)))
    }

    /// The profile inside `outline`.
    pub fn polygon(&mut self, outline: &[P2]) -> u32 {
        let line = self.closed_line(outline);
        self.add(&format!("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{line})"))
    }

    /// `outline`, drawn in the X/Y plane of the frame `(at, z, x)`, swept
    /// along that frame's Z by `depth`.
    pub fn prism(&mut self, (at, z, x): (P3, P3, P3), outline: &[P2], depth: f64) -> u32 {
        let profile = self.polygon(outline);
        let frame = self.axis(at, z, x);
        let up = self.direction([0.0, 0.0, 1.0]);
        self.add(&format!(
            "IFCEXTRUDEDAREASOLID(#{profile},#{frame},#{up},{})",
            real(depth)
        ))
    }

    /// `profile`, swept from the origin along `direction` by `depth`.
    pub fn extruded(&mut self, profile: u32, direction: P3, depth: f64) -> u32 {
        let frame = self.axis([0.0; 3], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]);
        let direction = self.direction(direction);
        self.add(&format!(
            "IFCEXTRUDEDAREASOLID(#{profile},#{frame},#{direction},{})",
            real(depth)
        ))
    }

    /// A product of class `class` whose Body is `item`.
    pub fn product(&mut self, class: &str, placement: u32, item: u32) -> u32 {
        let shape = self.shape("SolidModel", item);
        self.product_of(class, placement, shape)
    }

    /// A Body of the given representation type, made of `item`.
    pub fn shape(&mut self, kind: &str, item: u32) -> u32 {
        self.add(&format!(
            "IFCSHAPEREPRESENTATION($,'Body','{kind}',(#{item}))"
        ))
    }

    /// A shape to be used many times, its origin that of `shape`.
    pub fn map(&mut self, shape: u32) -> u32 {
        let origin = self.axis([0.0; 3], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]);
        self.add(&format!("IFCREPRESENTATIONMAP(#{origin},#{shape})"))
    }

    /// A Body that is `map`, moved by the transformation `operator`.
    pub fn mapped(&mut self, map: u32, operator: u32) -> u32 {
        let item = self.add(&format!("IFCMAPPEDITEM(#{map},#{operator})"));
        self.shape("MappedRepresentation", item)
    }

    /// A product of class `class` with the representation `shape`.
    pub fn product_of(&mut self, class: &str, placement: u32, shape: u32) -> u32 {
        let definition = self.add(&format!("IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}))"));
        let guid = self.guid();
        let last = if self.schema == "IFC2X3" { "" } else { ",$" };
        self.add(&format!(
            "{class}('{guid}',$,$,$,$,#{placement},#{definition},${last})"
        ))
    }

    /// Cut `body`, given in the frame of `placement`, out of `host`.
    pub fn opening(&mut self, host: u32, placement: u32, body: u32) {
        let frame = self.axis([0.0; 3], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]);
        let own = self.placement(Some(placement), frame);
        let opening = self.product("IFCOPENINGELEMENT", own, body);
        let guid = self.guid();
        self.add(&format!(
            "IFCRELVOIDSELEMENT('{guid}',$,$,$,#{host},#{opening})"
        ));
    }

    /// The records written so far, in order, each `#id=...;`.
    pub fn records(self) -> Vec<String> {
        self.lines
    }

    pub fn finish(self) -> String {
        step_file(self.schema, &self.lines)
    }
}
