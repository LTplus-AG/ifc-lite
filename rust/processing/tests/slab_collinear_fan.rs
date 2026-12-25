// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14343 / #15102: a smaller version of O-S1 slab #5511597. In the
//! E,F,C,D,A,B fan the 0.23 µm step in X disappears in f32. EAB has no
//! area, but ECD and the two cap ears still do. Restoring EAB made the
//! default processing backstop remove all four.

use ifc_lite_processing::process_geometry;
use nalgebra::Vector3;
use std::collections::HashSet;
use std::fmt::Write;

fn slab(height: f64) -> String {
    let mut data = String::from(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#3,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-06,#4,$);
#6=IFCPROJECT('11tEAnIV5BixApwp1YzpwS',$,'t',$,$,$,$,(#5),#2);
#7=IFCLOCALPLACEMENT($,#4);
#8=IFCSLAB('36FTsOKg956eWgO6DwnT8U',$,'slab',$,$,#7,#9,$,.FLOOR.);
#9=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));
#10=IFCSHAPEREPRESENTATION(#5,'Body','Brep',(#11));
#11=IFCFACETEDBREP(#12);
",
    );
    let points = [
        [6.000000115, 8., 0.],
        [5.999999885, 8.000023, 0.],
        [5.999999885, 8.000023, height],
        [6.000000115, 8., height],
        [5.999999885, 13., 0.],
        [5.999999885, 13., height],
        [5.7, 4., 0.],
        [5.7, 4., height],
        [5.7, 13., 0.],
        [5.7, 13., height],
    ];
    for (i, [x, y, z]) in points.into_iter().enumerate() {
        writeln!(data, "#{}=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));", 20 + i).unwrap();
    }
    let mut faces = Vec::new();
    for (i, ring) in [
        "EFCDAB", "GBA", "GEB", "GIE", "HDC", "HCF", "HFJ", "ADHG", "HJIG", "EIJF",
    ]
    .into_iter()
    .enumerate()
    {
        let refs: Vec<_> = ring
            .bytes()
            .map(|v| format!("#{}", 20 + v - b'A'))
            .collect();
        let id = 100 + 3 * i;
        writeln!(data, "#{id}=IFCPOLYLOOP(({}));", refs.join(",")).unwrap();
        writeln!(data, "#{}=IFCFACEOUTERBOUND(#{id},.T.);", id + 1).unwrap();
        writeln!(data, "#{}=IFCFACE((#{}));", id + 2, id + 1).unwrap();
        faces.push(format!("#{}", id + 2));
    }
    writeln!(data, "#12=IFCCLOSEDSHELL(({}));", faces.join(",")).unwrap();
    data.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    data
}

#[test]
fn slab_keeps_the_wedge_and_splits_the_collapsed_fan_edge() {
    for height in [0.07, 0.02] {
        let result = process_geometry(&slab(height));
        assert_eq!(result.meshes.len(), 1);
        let mesh = &result.meshes[0];
        let key = |p: [f32; 3]| p.map(|v| if v == 0.0 { 0 } else { v.to_bits() });
        let point = |i: u32| {
            let at = i as usize * 3;
            std::array::from_fn(|k| mesh.positions[at + k])
        };
        let [a, b, c, d, e] = [
            [6., 8., 0.],
            [6., 8.000023, 0.],
            [6., 8.000023, height as f32],
            [6., 8., height as f32],
            [6., 13., 0.],
        ]
        .map(key);
        let mut edges = HashSet::new();
        let mut wedge = false;
        for tri in mesh.indices.chunks_exact(3) {
            let points = [tri[0], tri[1], tri[2]].map(point);
            let [p, q, r] = points.map(|v| Vector3::from(v.map(f64::from)));
            assert!(
                (q - p).cross(&(r - p)).norm_squared() > 0.0,
                "collapsed face"
            );
            let keys = points.map(key);
            wedge |= [e, c, d].iter().all(|v| keys.contains(v));
            for i in 0..3 {
                assert!(
                    edges.insert((keys[i], keys[(i + 1) % 3])),
                    "repeated directed edge"
                );
            }
        }
        assert!(wedge, "lost ECD at height {height}");
        assert!(
            edges.iter().all(|&(u, v)| edges.contains(&(v, u))),
            "open slab"
        );
        assert!(edges.contains(&(a, b)) && edges.contains(&(b, e)));
        assert!(!edges.contains(&(a, e)), "unsplit AE across B");
    }
}
