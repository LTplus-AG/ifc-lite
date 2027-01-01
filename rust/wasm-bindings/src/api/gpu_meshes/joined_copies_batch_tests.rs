// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14824: copies of a shape whose floor lies 9.8 um below its walls. At its own size the
//! gap is closed. A copy twice as large has a gap too wide for that, and it must not get the
//! closed corners from the template: every copy looks as it does on its own.

use super::{prepare, wire, BatchSource, IfcAPI};
use std::collections::BTreeMap;
use std::fmt::Write;

/// Metres. 0.3 m wide, so closing it changes 0.96 cm3. The floor comes last in the file, so
/// it goes up to the walls also where as many triangles use either corner.
const LOW: f64 = 9.8e-6;
const SMALL_FIRST: [f64; 12] = [1.0, 1.0, 2.0, 1.0, 1.0, 0.5, 1.0, 1.0, 16.0, 1.0, 1.0, 1.0];
const LARGE_FIRST: [f64; 12] = [2.0, 1.0, 1.0, 1.0, 1.0, 0.5, 1.0, 1.0, 16.0, 1.0, 1.0, 1.0];

/// Product #(100 + 10 n) is the copy of size `sizes[n]`, every one 10 m along y.
fn model(sizes: &[f64]) -> String {
    let wall = |k: usize| format!("({:?},{:?},{:?})", 0.3125 * (k & 1) as f64, 0.3125 * (k >> 1 & 1) as f64, (k >> 2) as f64);
    let floor = |k: usize| format!("({:?},{:?},{:.7})", 0.3125 * (k & 1) as f64, 0.3125 * (k >> 1 & 1) as f64, -LOW);
    let points: Vec<String> = (0..8).map(wall).chain((0..4).map(floor)).collect();
    let mut file = format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCUNITASSIGNMENT((#3));
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#2,$);
#6=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#5),#4);
#7=IFCCARTESIANPOINTLIST3D(({}));
#8=IFCTRIANGULATEDFACESET(#7,$,$,((5,6,8),(5,8,7),(1,2,6),(1,6,5),(3,7,8),(3,8,4),(1,5,7),(1,7,3),(2,4,8),(2,8,6),(9,11,12),(9,12,10)),$);
#9=IFCSHAPEREPRESENTATION(#5,'Body','Tessellation',(#8));
#10=IFCREPRESENTATIONMAP(#2,#9);
",
        points.join(",")
    );
    for (n, size) in sizes.iter().enumerate() {
        let id = 100 + 10 * n;
        let _ = write!(
            file,
            "#{}=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,{size:?},$);
#{}=IFCMAPPEDITEM(#10,#{});
#{}=IFCSHAPEREPRESENTATION(#5,'Body','MappedRepresentation',(#{}));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));
#{}=IFCCARTESIANPOINT((0.,{:?},0.));
#{}=IFCAXIS2PLACEMENT3D(#{},$,$);
#{}=IFCLOCALPLACEMENT($,#{});
#{id}=IFCBUILDINGELEMENTPROXY('00000000000000000000{n:02}',$,$,$,$,#{},#{},$,$);
",
            id + 1, id + 2, id + 1, id + 3, id + 2, id + 4, id + 3, id + 5, 10.0 * n as f64, id + 6, id + 5, id + 7, id + 6, id + 7, id + 4,
        );
    }
    file + "ENDSEC;\nEND-ISO-10303-21;\n"
}

type Lowest = BTreeMap<u32, f64>;

/// The height of the lowest corner of each mesh; those of the browser are turned to y up.
fn lowest(meshes: &crate::zero_copy::MeshCollection) -> Lowest {
    let low = |positions: &[f32], origin: [f64; 3]| {
        positions.chunks_exact(3).map(|p| f64::from(p[1]) + origin[1]).fold(f64::INFINITY, f64::min)
    };
    meshes.test_meshes().into_iter().map(|(id, positions, _, _, origin, _)| (id, low(positions, origin))).collect()
}

fn lowest_instances(shard: &[u8]) -> Lowest {
    let shard = ifc_lite_geometry::decode_instanced(shard).expect("a shard");
    let low = |instance: &ifc_lite_geometry::DecodedInstance| {
        let (template, m) = (&shard.templates[instance.template_index as usize], instance.transform.map(f64::from));
        let height = |p: &[f32]| m[11] + (0..3).map(|k| m[8 + k] * (f64::from(p[k]) + template.origin[k])).sum::<f64>();
        (instance.entity_id, template.positions.chunks_exact(3).map(height).fold(f64::INFINITY, f64::min))
    };
    shard.instances.iter().map(low).collect()
}

#[test]
fn a_copy_of_any_size_looks_as_it_does_on_its_own_14824() {
    for sizes in [SMALL_FIRST, LARGE_FIRST] {
        let content = model(&sizes);
        let content = content.as_bytes();
        let p = prepare(content);
        let jobs: Vec<u32> = p.jobs.iter().flatten().copied().collect();
        let worker = || {
            let api = IfcAPI::new();
            api.build_prepass_once_data(content);
            api
        };
        let alone = lowest(&worker().batch_flat(BatchSource::Borrowed(content), wire(&jobs, &p.pre)));
        for global in [false, true] {
            let api = worker();
            if global {
                api.set_global_instance_plan(&p.sources, &p.counts);
            } else {
                api.set_mapped_instance_plan(&p.sources);
            }
            let mut batch = api.batch_partitioned(BatchSource::Borrowed(content), wire(&jobs, &p.pre));
            let flat = lowest(&batch.take_meshes().expect("meshes"));
            let shared = lowest_instances(&batch.take_shard());
            for (n, size) in sizes.iter().enumerate() {
                let id = 100 + 10 * n as u32;
                let what = format!("size {size} after {}, global plan: {global}", sizes[0]);
                let open = -LOW * size;
                let own = if *size > 1.0 { open } else { 0.0 };
                assert!((alone[&id] - own).abs() < 1e-6, "{what}, alone: {} m, not {own}", alone[&id]);
                // Without a mesh of its own a copy is as open as the large first one.
                let expected = if sizes[0] > 1.0 && !global { open } else { own };
                let here = match (flat.get(&id), shared.get(&id)) {
                    (Some(low), None) | (None, Some(low)) => *low,
                    found => panic!("{what}: drawn as {found:?}"),
                };
                assert!((here - expected).abs() < 1e-6, "{what}: {here} m, not {expected}");
                assert!(*size != 1.0 || shared.contains_key(&id), "{what}: copies of one size are shared");
            }
        }
    }
}
