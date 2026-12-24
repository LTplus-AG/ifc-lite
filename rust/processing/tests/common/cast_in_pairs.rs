// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A plate with a grid of openings, each made of a few boxes, as IFC text
//! (#14976). Lengths in millimetres, as in the file of the issue.

use ifc_lite_processing::{process, ProcessingRequest, ProcessingResult};
use ifc_lite_testkit::mesh::{open_edges, Key};

use super::host_volume::volume;

pub const HOST: u32 = 22;
/// What the plate adds around the grid, and the side of the corner it can lack.
const RIM: f64 = 400.0;
const NOTCH: f64 = 150.0;

/// A box: `[from, to]` along the plate's two sides, and in its thickness. The
/// plate's faces are at 0 and at minus its thickness.
pub type Block = [[f64; 2]; 3];

#[derive(Clone, Copy)]
pub struct Cast<'a> {
    /// `IFCSLAB` or `IFCWALL`.
    pub entity: &'a str,
    /// Whether the plate stands in the building. A lying one has its thickness upwards.
    pub stands: bool,
    /// Whether the body is modelled like a wall, extruded along its height, and
    /// only its placement decides how it stands.
    pub wall_body: bool,
    pub thickness: f64,
    /// How far the plate alone leans off the horizontal, in degrees. Its
    /// openings stay upright.
    pub fall: f64,
    /// Openings along each side of the plate, and their distance.
    pub places: usize,
    pub pitch: f64,
    /// Turns about the vertical, in degrees: the plate's, and that of its site.
    pub turn: f64,
    pub site_turn: f64,
    /// Whether the plate lacks a corner, which makes it no plain box.
    pub notched: bool,
    /// Whether the openings are written from the last place in the grid to the first.
    pub backwards: bool,
    /// The boxes of every opening, about its place in the grid.
    pub blocks: &'a [Block],
}

/// A 400 mm slab with one opening.
pub const SLAB: Cast = Cast {
    entity: "IFCSLAB",
    stands: false,
    wall_body: false,
    thickness: 400.0,
    fall: 0.0,
    places: 1,
    pitch: 700.0,
    turn: 0.0,
    site_turn: 0.0,
    notched: false,
    backwards: false,
    blocks: &[],
};

impl Cast<'_> {
    fn side(&self) -> f64 {
        self.places as f64 * self.pitch + RIM
    }

    /// The plate less the union of each opening's boxes, in cubic metres. The
    /// boxes are cut to the plate's thickness. In a plate with a fall that holds
    /// for boxes wholly inside it and for ones as deep as it is, straight up.
    pub fn expected(&self) -> f64 {
        // What an upright box can remove of a plate with a fall.
        let upright = self.thickness / self.fall.to_radians().cos();
        let blocks: Vec<Block> =
            self.blocks.iter().map(|b| [b[0], b[1], [b[2][0].max(-upright), b[2][1].min(0.0)]]).collect();
        let openings = (self.places * self.places) as f64;
        let notch = if self.notched { NOTCH * NOTCH } else { 0.0 };
        ((self.side() * self.side() - notch) * self.thickness - openings * union_volume(&blocks)) * 1.0e-9
    }

    pub fn ifc(&self) -> String {
        let half = self.side() / 2.0;
        let inner = half - if self.notched { NOTCH } else { 0.0 };
        let outline = [[-half, -half], [half, -half], [half, inner], [inner, inner], [inner, half], [-half, half]];
        let outline = if self.notched { outline.to_vec() } else { [0, 1, 4, 5].map(|k| outline[k]).to_vec() };
        let (lean, upright) = self.fall.to_radians().sin_cos();
        let plate = if self.wall_body {
            assert!(!self.notched && self.fall == 0.0, "a wall body is a plain box");
            // Its height is the plate's second side, its thickness runs along -Y.
            let profile = rectangle([-half, half], [0.0, self.thickness]);
            solid(100, &profile, &format!("(0.,0.,{:?})", -half), "$,$", self.side())
        } else {
            let from = format!("({:?},0.,{:?})", -self.thickness * lean, -self.thickness * upright);
            solid(100, &outline, &from, "#32,#33", self.thickness)
        };
        // An opening is extruded through the thickness of the plate.
        let through = if self.wall_body { "#27,#28" } else { "$,$" };
        let mut openings = String::new();
        let count = self.places * self.places;
        for place in 0..count {
            let at = |k: usize| (k as f64 - (self.places as f64 - 1.0) / 2.0) * self.pitch;
            let spot = if self.backwards { count - 1 - place } else { place };
            let (x, y) = (at(spot % self.places), at(spot / self.places));
            let first = 1_000 + 100 * place;
            let mut solids = Vec::new();
            for (k, &[u, v, [lo, hi]]) in self.blocks.iter().enumerate() {
                let id = first + 20 * k;
                let from = if self.wall_body { format!("(0.,{:?},0.)", -lo) } else { format!("(0.,0.,{lo:?})") };
                openings += &solid(id, &rectangle(u.map(|u| u + x), v.map(|v| v + y)), &from, through, hi - lo);
                solids.push(format!("#{}", id + 10));
            }
            let id = first + 90;
            openings += &format!(
                "#{id}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',({solids}));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{id}));
#{}=IFCOPENINGELEMENT('{:022}',$,'Opening',$,$,#10,#{},$,$);
#{}=IFCRELVOIDSELEMENT('{:022}',$,$,$,#{HOST},#{});
",
                id + 1, id + 2, 100 + 2 * place, id + 1, id + 3, 101 + 2 * place, id + 2,
                solids = solids.join(","),
            );
        }
        let (sin, cos) = self.turn.to_radians().sin_cos();
        let (site_sin, site_cos) = self.site_turn.to_radians().sin_cos();
        // The local Z: across a plate, up a wall.
        let level = self.stands != self.wall_body;
        let axis = if level { format!("({:?},{cos:?},0.)", -sin) } else { "(0.,0.,1.)".into() };
        let kind = if self.entity == "IFCSLAB" { ".FLOOR." } else { "$" };
        format!(
            "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION(({cos:?},{sin:?},0.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.01,#4,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#7=IFCUNITASSIGNMENT((#6));
#8=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#5),#7);
#9=IFCAXIS2PLACEMENT3D(#1,#23,#3);
#10=IFCLOCALPLACEMENT(#26,#9);
{plate}#20=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#110));
#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));
#{HOST}={entity}('0000000000000000000002',$,'Host',$,$,#10,#21,$,{kind});
#23=IFCDIRECTION({axis});
#24=IFCDIRECTION(({site_cos:?},{site_sin:?},0.));
#25=IFCAXIS2PLACEMENT3D(#1,#2,#24);
#26=IFCLOCALPLACEMENT($,#25);
#27=IFCDIRECTION((0.,-1.,0.));
#28=IFCDIRECTION((1.,0.,0.));
#29=IFCSITE('0000000000000000000003',$,'Site',$,$,#26,$,$,.ELEMENT.,$,$,$,$,$);
#30=IFCRELAGGREGATES('0000000000000000000004',$,$,$,#8,(#29));
#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000005',$,$,$,(#{HOST}),#29);
#32=IFCDIRECTION(({lean:?},0.,{upright:?}));
#33=IFCDIRECTION(({upright:?},0.,{:?}));
{openings}ENDSEC;
END-ISO-10303-21;
",
            -lean,
            entity = self.entity,
        )
    }
}

fn rectangle([x0, x1]: [f64; 2], [y0, y1]: [f64; 2]) -> Vec<[f64; 2]> {
    vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
}

/// The entities `id` to `id + 10`, the last one `ring` (of at most six points)
/// extruded by `depth` `from` a point along the axes of a placement.
fn solid(id: usize, ring: &[[f64; 2]], from: &str, axes: &str, depth: f64) -> String {
    let points: String =
        ring.iter().enumerate().map(|(k, [x, y])| format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?}));\n", id + k)).collect();
    let closed = (0..=ring.len()).map(|k| format!("#{}", id + k % ring.len())).collect::<Vec<_>>().join(",");
    format!(
        "{points}#{}=IFCPOLYLINE(({closed}));
#{}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});
#{}=IFCCARTESIANPOINT({from});
#{}=IFCAXIS2PLACEMENT3D(#{},{axes});
#{}=IFCEXTRUDEDAREASOLID(#{},#{},#2,{depth:?});
",
        id + 6, id + 7, id + 6, id + 8, id + 9, id + 8, id + 10, id + 7, id + 9,
    )
}

/// Volume of a union of boxes: the cells of the grid their faces span.
fn union_volume(blocks: &[Block]) -> f64 {
    let cuts: [Vec<f64>; 3] = std::array::from_fn(|k| {
        let mut cuts: Vec<f64> = blocks.iter().flat_map(|b| b[k]).collect();
        cuts.sort_by(f64::total_cmp);
        cuts
    });
    let mut volume = 0.0;
    for x in cuts[0].windows(2) {
        for y in cuts[1].windows(2) {
            for z in cuts[2].windows(2) {
                let cell = [x, y, z];
                if blocks.iter().any(|b| (0..3).all(|k| b[k][0] <= cell[k][0] && cell[k][1] <= b[k][1])) {
                    volume += cell.iter().map(|c| c[1] - c[0]).product::<f64>();
                }
            }
        }
    }
    volume
}

pub struct Outcome {
    pub volume: f64,
    pub failures: u64,
    pub open_edges: usize,
    /// The open edges left when corners within a tenth of a millimetre are one.
    pub wide_open_edges: usize,
    /// Which way the host was cut: how many boxes the grid cut of a plain box
    /// took, and how often it left the host to the exact kernel as too many.
    pub boxes_cut_by_grid: u64,
    pub too_many_for_grid: u64,
}

pub fn outcome(content: &str) -> Outcome {
    let result: ProcessingResult = process(content.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    let paths = result.stats.geometry_diagnostics.as_ref().map(|d| d.rect_fast);
    let open = |key: Key| -> usize {
        result.meshes.iter().filter(|m| m.express_id == HOST).map(|m| open_edges(&m.positions, &m.indices, key)).sum()
    };
    Outcome {
        volume: volume(&result, HOST),
        failures: result.stats.total_csg_failures,
        open_edges: open(Key::Bits),
        wide_open_edges: open(Key::Grid(1.0e-4)),
        boxes_cut_by_grid: paths.map_or(0, |p| p.openings_cut),
        too_many_for_grid: paths.map_or(0, |p| p.defer_too_many_openings),
    }
}
