// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A slab with holes in its own outline and openings of any depth, as IFC text,
//! and what comes out of it (#14980). Lengths in millimetres, as in the file of
//! the issue.

use super::host_volume::volume;
use ifc_lite_processing::{process, MeshData, ProcessingRequest, ProcessingResult};
use ifc_lite_testkit::mesh::{open_edges, Key};

pub const HOST: u32 = 27;
/// The slab lies between -400 and 0, or lower where [`Slab::step`] is set.
pub const THICKNESS: f64 = 400.0;

/// `[from, to]` along the slab's two sides.
pub type Rect = [[f64; 2]; 2];

/// A square of side `side` about `[x, y]`.
pub fn square([x, y]: [f64; 2], side: f64) -> Rect {
    [x, y].map(|c| [c - side / 2.0, c + side / 2.0])
}

/// An opening over `plan` from the height `floor` to `top`. A floor on the slab's
/// underside or below it makes a hole.
#[derive(Clone, Copy, Debug)]
pub struct Opening {
    pub plan: Rect,
    pub floor: f64,
    pub top: f64,
}

#[derive(Clone)]
pub struct Slab {
    pub plan: Rect,
    /// Holes in the slab's own profile.
    pub holes: Vec<Rect>,
    pub openings: Vec<Opening>,
    /// How much thicker the slab is where x > 0. Such a slab takes no `holes`.
    pub step: f64,
    /// Slope of the slab, up along its second side, and then its turn about the
    /// vertical, both in degrees.
    pub pitch: f64,
    pub turn: f64,
}

fn within(r: &Rect, [x, y]: [f64; 2]) -> bool {
    r[0][0] < x && x < r[0][1] && r[1][0] < y && y < r[1][1]
}

impl Slab {
    /// The authored height of the highest face at a point of the slab, minus
    /// infinity where the slab is open all the way.
    fn floor_at(&self, at: [f64; 2]) -> f64 {
        let floors = self.openings.iter().filter(|o| within(&o.plan, at)).map(|o| o.floor);
        let floor = floors.fold(0.0, f64::min);
        let gone = self.holes.iter().any(|h| within(h, at)) || floor <= self.bottom_at(at);
        if gone { f64::NEG_INFINITY } else { floor }
    }

    /// The slab's own axes in the world.
    fn axes(&self) -> [[f64; 3]; 3] {
        let (sin, cos) = self.turn.to_radians().sin_cos();
        let (rise, run) = self.pitch.to_radians().sin_cos();
        [[cos, sin, 0.0], [-sin * run, cos * run, rise], [sin * rise, -cos * rise, run]]
    }

    fn bottom_at(&self, [x, _]: [f64; 2]) -> f64 {
        if x > 0.0 { -THICKNESS - self.step } else { -THICKNESS }
    }

    /// Where the edges of all rectangles and the step lie, along each side.
    fn cuts(&self) -> [Vec<f64>; 2] {
        [0, 1].map(|k| {
            let rects = self.holes.iter().chain(self.openings.iter().map(|o| &o.plan)).chain([&self.plan]);
            let mut cuts: Vec<f64> = rects.flat_map(|r| r[k]).chain([0.0]).collect();
            cuts.sort_by(f64::total_cmp);
            cuts.dedup();
            cuts
        })
    }

    /// What is left of the slab, in cubic metres, counted on the authored
    /// coordinates: the cells of the grid all sides span.
    pub fn expected(&self) -> f64 {
        let cuts = self.cuts();
        let mut left = 0.0;
        for x in cuts[0].windows(2) {
            for y in cuts[1].windows(2) {
                let mid = [(x[0] + x[1]) / 2.0, (y[0] + y[1]) / 2.0];
                if within(&self.plan, mid) {
                    let height = self.floor_at(mid) - self.bottom_at(mid);
                    left += (x[1] - x[0]) * (y[1] - y[0]) * height.max(0.0);
                }
            }
        }
        left * 1.0e-9
    }

    pub fn ifc(&self) -> String {
        let [[x, y, _], _, [nx, ny, nz]] = self.axes();
        let mut text = format!(
            "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION(({x:?},{y:?},0.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.01,#4,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#7=IFCUNITASSIGNMENT((#6));
#8=IFCPROJECT('0000000000000000000001',$,'Synthetic slab',$,$,$,$,(#5),#7);
#30=IFCDIRECTION(({nx:?},{ny:?},{nz:?}));
#9=IFCAXIS2PLACEMENT3D(#1,#30,#3);
#10=IFCLOCALPLACEMENT($,#9);
"
        );
        text += &outline(100, self.plan);
        let mut holes = Vec::new();
        for (k, hole) in self.holes.iter().enumerate() {
            text += &outline(110 + 10 * k, *hole);
            holes.push(format!("#{}", 114 + 10 * k));
        }
        let profile = if holes.is_empty() {
            "IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#104)".into()
        } else {
            format!("IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#104,({}))", holes.join(","))
        };
        let body = if self.step == 0.0 {
            format!(
                "#21={profile};
#22=IFCCARTESIANPOINT((0.,0.,{:?}));
#23=IFCAXIS2PLACEMENT3D(#22,$,$);
#24=IFCEXTRUDEDAREASOLID(#21,#23,#2,{THICKNESS:?});
",
                -THICKNESS,
            )
        } else {
            self.stepped_body()
        };
        text += &format!(
            "{body}#25=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#24));
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));
#{HOST}=IFCSLAB('0000000000000000000002',$,'Slab',$,$,#10,#26,$,.FLOOR.);
"
        );
        for (k, opening) in self.openings.iter().enumerate() {
            let id = 10_000 + 20 * k;
            text += &outline(id, opening.plan);
            text += &format!(
                "#{}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});
#{}=IFCCARTESIANPOINT((0.,0.,{:?}));
#{}=IFCAXIS2PLACEMENT3D(#{},$,$);
#{}=IFCEXTRUDEDAREASOLID(#{},#{},#2,{:?});
#{}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#{}));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));
#{}=IFCOPENINGELEMENT('{:022}',$,'Opening',$,$,#10,#{},$,$);
#{}=IFCRELVOIDSELEMENT('{:022}',$,$,$,#{HOST},#{});
",
                id + 5, id + 4, id + 6, opening.floor, id + 7, id + 6, id + 8, id + 5, id + 7, opening.top - opening.floor,
                id + 9, id + 8, id + 10, id + 9, id + 11, 100 + 2 * k, id + 10, id + 12, 101 + 2 * k, id + 11,
            );
        }
        text + "ENDSEC;\nEND-ISO-10303-21;\n"
    }

    /// The section of the stepped slab, extruded from its far side to its near one.
    fn stepped_body(&self) -> String {
        assert!(self.holes.is_empty(), "a stepped slab has no holes in its profile");
        let [[x0, x1], [y0, y1]] = self.plan;
        let (thin, thick) = (-THICKNESS, -THICKNESS - self.step);
        let mut lines = String::new();
        for (k, [x, z]) in [[x0, 0.], [x0, thin], [0., thin], [0., thick], [x1, thick], [x1, 0.]].into_iter().enumerate() {
            lines += &format!("#{}=IFCCARTESIANPOINT(({x:?},{z:?}));\n", 90 + k);
        }
        lines + &format!(
            "#96=IFCPOLYLINE((#90,#91,#92,#93,#94,#95,#90));
#21=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#96);
#22=IFCCARTESIANPOINT((0.,{y1:?},0.));
#97=IFCDIRECTION((0.,-1.,0.));
#98=IFCDIRECTION((1.,0.,0.));
#23=IFCAXIS2PLACEMENT3D(#22,#97,#98);
#24=IFCEXTRUDEDAREASOLID(#21,#23,#2,{:?});
",
            y1 - y0,
        )
    }

    /// The openings whose floor is not where it was authored, over a grid of
    /// points in each and 1 mm to both sides of every authored edge that
    /// crosses it: `(opening, point, authored, found)`, heights in millimetres.
    pub fn wrong_floors(&self, result: &ProcessingResult) -> Vec<(usize, [f64; 2], f64, f64)> {
        let (faces, cuts) = (self.faces(result), self.cuts());
        let mut wrong = Vec::new();
        for (k, opening) in self.openings.iter().enumerate() {
            let along = [0, 1].map(|side| {
                let [from, to] = opening.plan[side];
                let grid = [0.021, 0.253, 0.517, 0.739, 0.977].map(|share| from + (to - from) * share);
                let edges = cuts[side].iter().flat_map(|c| [c - 1.0, c + 1.0]).filter(|c| from < *c && *c < to);
                grid.into_iter().chain(edges).collect::<Vec<f64>>()
            });
            let points = along[0].iter().flat_map(|x| along[1].iter().map(|y| [*x, *y])).filter(|p| within(&self.plan, *p));
            let worst = points
                .map(|p| (p, self.floor_at(p), height(&faces, p)))
                // Two infinities are equal, one alone is not within 0.05 mm.
                .find(|(_, authored, found)| authored != found && (authored - found).abs() >= 0.05);
            wrong.extend(worst.map(|(p, authored, found)| (k, p, authored, found)));
        }
        wrong
    }

    /// The host's triangles in the slab's own axes, in millimetres.
    pub(super) fn faces(&self, result: &ProcessingResult) -> Vec<[[f64; 3]; 3]> {
        let axes = self.axes();
        let to_world = result.frame.world_mapper();
        let corner = |mesh: &MeshData, i: u32| {
            let p = to_world([0, 1, 2].map(|k| f64::from(mesh.positions[i as usize * 3 + k]) + mesh.origin[k]));
            axes.map(|a| (a[0] * p[0] + a[1] * p[1] + a[2] * p[2]) * 1.0e3)
        };
        let hosts = result.meshes.iter().filter(|m| m.express_id == HOST);
        hosts.flat_map(|m| m.indices.chunks_exact(3).map(move |t| [t[0], t[1], t[2]].map(|i| corner(m, i)))).collect()
    }
}

/// The points `id` to `id + 3` and the closed line through them, `id + 4`.
fn outline(id: usize, [[x0, x1], [y0, y1]]: Rect) -> String {
    let mut lines = String::new();
    for (k, [x, y]) in [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].into_iter().enumerate() {
        lines += &format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?}));\n", id + k);
    }
    lines + &format!("#{}=IFCPOLYLINE((#{id},#{},#{},#{},#{id}));\n", id + 4, id + 1, id + 2, id + 3)
}

/// The height of the highest of `faces` at `[x, y]`, minus infinity where there
/// is none.
fn height(faces: &[[[f64; 3]; 3]], at: [f64; 2]) -> f64 {
    crossings(faces, at).map(|(z, _)| z).fold(f64::NEG_INFINITY, f64::max)
}

/// Intersections along local Z, as (height in mm, faces up).
pub(super) fn crossings(
    faces: &[[[f64; 3]; 3]],
    [x, y]: [f64; 2],
) -> impl Iterator<Item = (f64, bool)> + '_ {
    faces.iter().filter_map(move |[a, b, c]| {
        // Use the same two products in reverse order across a shared
        // diagonal. Rounding cannot then exclude the ray on both sides.
        let side = |p: &[f64; 3], q: &[f64; 3]| (p[0] - x) * (q[1] - y) - (p[1] - y) * (q[0] - x);
        let [u, v, w] = [side(b, c), side(c, a), side(a, b)];
        let total = u + v + w;
        // A side face seen from above has next to no area.
        if total.abs() > 1.0 && [u, v, w].iter().all(|s| s / total >= 0.0) {
            Some(((u * a[2] + v * b[2] + w * c[2]) / total, total > 0.0))
        } else {
            None
        }
    })
}

pub struct Outcome {
    pub result: ProcessingResult,
    pub volume: f64,
    pub failures: u64,
    pub open_edges: usize,
}

pub fn outcome(content: &str) -> Outcome {
    let result = process(content.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    let hosts = result.meshes.iter().filter(|m| m.express_id == HOST);
    Outcome {
        volume: volume(&result, HOST),
        failures: result.stats.total_csg_failures,
        open_edges: hosts.map(|m| open_edges(&m.positions, &m.indices, Key::Bits)).sum(),
        result,
    }
}
