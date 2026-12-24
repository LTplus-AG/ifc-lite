// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A plate with a grid of openings, each made of a few boxes, as IFC text
//! (#14976). Lengths in millimetres, as in the file of the issue.

use ifc_lite_processing::{process, ProcessingRequest, ProcessingResult};
use ifc_lite_testkit::mesh::{open_edges, Key};

use super::host_volume::volume;

pub const HOST: u32 = 22;
/// The grid's pitch, and what the plate adds around the grid.
const PITCH: f64 = 700.0;
const RIM: f64 = 400.0;

/// A box: `[from, to]` along the plate's two sides, and in its thickness.
pub type Block = [[f64; 2]; 3];

/// Which way the plate's thickness runs.
#[derive(Clone, Copy, PartialEq)]
pub enum Plate {
    /// Upwards, top face at 0.
    Slab,
    /// Sideways: the plate stands on one of its sides.
    Wall,
}

pub struct Cast<'a> {
    pub plate: Plate,
    pub thickness: f64,
    /// Openings along each side of the plate.
    pub places: usize,
    /// Turn about the vertical, in degrees.
    pub turn: f64,
    /// The boxes of every opening, about its place in the grid.
    pub blocks: &'a [Block],
}

impl Cast<'_> {
    fn side(&self) -> f64 {
        self.places as f64 * PITCH + RIM
    }

    /// The plate less the union of each opening's boxes, in cubic metres. The
    /// boxes are cut to the plate's thickness.
    pub fn expected(&self) -> f64 {
        let blocks: Vec<Block> =
            self.blocks.iter().map(|b| [b[0], b[1], [b[2][0].max(-self.thickness), b[2][1].min(0.0)]]).collect();
        let openings = (self.places * self.places) as f64;
        (self.side() * self.side() * self.thickness - openings * union_volume(&blocks)) * 1.0e-9
    }

    pub fn ifc(&self) -> String {
        let (sin, cos) = self.turn.to_radians().sin_cos();
        let axis = if self.plate == Plate::Slab { "(0.,0.,1.)".into() } else { format!("({:?},{cos:?},0.)", -sin) };
        let half = self.side() / 2.0;
        let plate = extrusion(11, [[-half, half], [-half, half], [-self.thickness, 0.0]]);
        let mut openings = String::new();
        for place in 0..self.places * self.places {
            let at = |k: usize| (k as f64 - (self.places as f64 - 1.0) / 2.0) * PITCH;
            let (x, y) = (at(place % self.places), at(place / self.places));
            let first = 1_000 + 100 * place;
            let mut solids = Vec::new();
            for (k, [u, v, w]) in self.blocks.iter().enumerate() {
                let id = first + 10 * k;
                openings += &extrusion(id, [u.map(|u| u + x), v.map(|v| v + y), *w]);
                solids.push(format!("#{}", id + 8));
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
        let host = if self.plate == Plate::Slab {
            "IFCSLAB('0000000000000000000002',$,'Slab',$,$,#10,#21,$,.FLOOR.)"
        } else {
            "IFCWALL('0000000000000000000002',$,'Wall',$,$,#10,#21,$,$)"
        };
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
#23=IFCDIRECTION({axis});
#9=IFCAXIS2PLACEMENT3D(#1,#23,#3);
#10=IFCLOCALPLACEMENT($,#9);
{plate}#20=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#19));
#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));
#{HOST}={host};
{openings}ENDSEC;
END-ISO-10303-21;
"
        )
    }
}

/// The entities `id` to `id + 8`, the last one the extrusion of `block`.
fn extrusion(id: usize, [[x0, x1], [y0, y1], [z0, z1]]: Block) -> String {
    let mut lines = String::new();
    for (k, [x, y]) in [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].into_iter().enumerate() {
        lines += &format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?}));\n", id + k);
    }
    lines += &format!(
        "#{}=IFCPOLYLINE((#{id},#{},#{},#{},#{id}));
#{}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});
#{}=IFCCARTESIANPOINT((0.,0.,{z0:?}));
",
        id + 4, id + 1, id + 2, id + 3, id + 5, id + 4, id + 6,
    );
    lines += &format!(
        "#{}=IFCAXIS2PLACEMENT3D(#{},$,$);
#{}=IFCEXTRUDEDAREASOLID(#{},#{},#2,{:?});
",
        id + 7, id + 6, id + 8, id + 5, id + 7, z1 - z0,
    );
    lines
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
}

pub fn outcome(content: &str) -> Outcome {
    let result: ProcessingResult = process(content.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    let hosts = result.meshes.iter().filter(|m| m.express_id == HOST);
    Outcome {
        volume: volume(&result, HOST),
        failures: result.stats.total_csg_failures as u64,
        open_edges: hosts.map(|m| open_edges(&m.positions, &m.indices, Key::Bits)).sum(),
    }
}
