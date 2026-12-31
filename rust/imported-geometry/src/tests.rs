// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::*;
#[test]
fn imported_source_survives_assembly_before_narrowing() {
    let raw=16777217.;
    let definition=ImportedDefinition{identity:ImportIdentity{store:7,revision:3,definition:4,occurrence:9},source:ImportedSource::Points(vec![raw,2.,3.]),transform_stack:vec![]};
    let ready=plan(definition);let output=execute(&ready).unwrap();let assembly=assemble(ready,output).unwrap();
    match assembly.definition.source {ImportedSource::Points(v)=>assert_eq!(v[0],raw),_=>panic!("points source")}
    match assembly.output {ImportedOutput::Points(p)=>{assert_eq!(p.positions,vec![16777216.,3.,-2.]);assert_eq!(p.min,[16777216.,3.,-2.]);},_=>panic!("points output")}
}
#[test]
fn stale_assembly_is_rejected() {
    let ready=plan(ImportedDefinition{identity:ImportIdentity::default(),source:ImportedSource::Points(vec![]),transform_stack:vec![]});
    let mut output=execute(&ready).unwrap();output.identity.revision=1;
    assert_eq!(assemble(ready,output).unwrap_err(),ImportError::IdentityMismatch);
}
#[test]
fn provided_normals_stay_perpendicular_under_shear() {
    let raw=RawMesh{points:vec![vec![0.,0.,0.],vec![1.,0.,1.],vec![0.,1.,0.]],face_vertex_indices:vec![0.,1.,2.],face_vertex_counts:None,normals:Some(vec![vec![-1.,0.,1.];3])};
    let stack=vec![vec![vec![2.,0.,0.,0.],vec![1.,3.,0.,0.],vec![0.,0.,4.,0.],vec![0.,0.,0.,1.]]];
    let output=math::mesh(&raw,&stack).unwrap();
    let n=&output.normals;
    for end in [3,6] {let dot=(0..3).map(|j|(output.positions[end+j]-output.positions[j]) as f64*n[j] as f64).sum::<f64>();assert!(dot.abs()<1e-6);}
}
#[test]
fn empty_bbox_and_signed_zero_are_preserved() {
    let p=math::points(&[],&[]).unwrap();assert_eq!(p.min,[f64::INFINITY;3]);assert_eq!(p.max,[f64::NEG_INFINITY;3]);
    let p=math::points(&[0.,0.,-0.],&[]).unwrap();assert_eq!(p.positions[1].to_bits(),(-0.0_f32).to_bits());assert_eq!(p.positions[2].to_bits(),(-0.0_f32).to_bits());
}
#[test]
fn mesh_and_points_check_every_projective_denominator() {
    let stack=vec![vec![vec![1.,0.,0.,1.],vec![0.,1.,0.,0.],vec![0.,0.,1.,0.],vec![0.,0.,0.,1.]]];
    let raw=RawMesh{points:vec![vec![0.,0.,0.],vec![-1.,0.,0.]],face_vertex_indices:vec![],face_vertex_counts:None,normals:None};
    assert_eq!(math::mesh(&raw,&stack).unwrap_err(),ImportError::HomogeneousMesh);
    // A later zero w used to place a non-finite point and poison the bbox.
    assert_eq!(math::points(&[0.,0.,0.,-1.,0.,0.],&stack).unwrap_err(),ImportError::HomogeneousPoints);
    assert!(math::points(&[0.,0.,0.,1.,0.,0.],&stack).is_ok());
}

#[test]
fn invalid_large_indices_never_wrap_into_a_real_vertex_on_wasm32() {
    let positions=vec![0.,0.,0.,1.,0.,0.,0.,1.,0.];
    let normals=compute_normals(&positions,&[0,1,0xaaaaaaab]);
    assert!(normals[..6].iter().all(|v|v.is_nan()));
    assert_eq!(&normals[6..],&[0.,0.,0.]);
}

#[test]
fn untrusted_face_counts_stay_bounded() {
    let raw = |counts: Vec<f64>| RawMesh { points: vec![vec![0., 0., 0.], vec![1., 0., 0.], vec![0., 1., 0.]], face_vertex_indices: vec![0., 1., 2.], face_vertex_counts: Some(counts), normals: None };
    assert_eq!(crate::math::mesh(&raw(vec![f64::INFINITY]), &[]).unwrap().indices, Vec::<u32>::new());
    assert_eq!(crate::math::mesh(&raw(vec![f64::NAN, 3.]), &[]).unwrap().indices, Vec::<u32>::new());
    assert_eq!(crate::math::mesh(&raw(vec![1e12]), &[]).unwrap().indices, vec![0, 1, 2]);
    assert_eq!(crate::math::mesh(&raw(vec![3.]), &[]).unwrap().indices, vec![0, 1, 2]);
}

#[test]
fn wasm32_shaped_index_boundary_is_rejected_before_wrapping() {
    // usize::MAX / 3 on a 32-bit target: the product is exactly usize::MAX.
    let boundary = 0x5555_5555_u32 as usize;
    assert_eq!(boundary.wrapping_mul(3) & 0xffff_ffff, 0xffff_ffff);
    assert_eq!(crate::math::vertex_offset(u32::MAX as usize / 3), if usize::BITS == 32 { None } else { Some(0x5555_5555 * 3) });
    // Simulated 32-bit arithmetic: checked_mul succeeds, +2 must not.
    assert_eq!(0x5555_5555_u32.checked_mul(3), Some(u32::MAX));
    assert_eq!(0x5555_5555_u32.checked_mul(3).and_then(|o| o.checked_add(2)), None);
    assert_eq!(crate::math::vertex_offset(usize::MAX / 3), None);
    let positions = vec![0., 0., 0., 1., 0., 0., 0., 1., 0.];
    let normals = compute_normals(&positions, &[0, 1, 0x5555_5555]);
    assert!(normals[..6].iter().all(|v| v.is_nan()));
    assert_eq!(&normals[6..], &[0., 0., 0.]);
}

#[test]
fn negative_and_fractional_face_counts_end_the_walk() {
    let raw = |counts: Vec<f64>| RawMesh { points: vec![vec![0., 0., 0.], vec![1., 0., 0.], vec![0., 1., 0.]], face_vertex_indices: vec![0., 1., 2.], face_vertex_counts: Some(counts), normals: None };
    let fan = |counts: Vec<f64>| crate::math::mesh(&raw(counts), &[]).unwrap().indices;
    assert_eq!(fan(vec![-1e12, 1e12]), Vec::<u32>::new());
    assert_eq!(fan(vec![2.5, 3.]), Vec::<u32>::new());
    assert_eq!(fan(vec![3., 1e12]), vec![0, 1, 2]);
    assert_eq!(fan(vec![-1., 3.]), Vec::<u32>::new());
}

#[test]
fn nan_points_pass_through_while_finite_points_check_w() {
    // Organized PCD encodes invalid returns as NaN; they must not refuse the cloud.
    let identity=vec![vec![vec![1.,0.,0.,0.],vec![0.,1.,0.,0.],vec![0.,0.,1.,0.],vec![0.,0.,0.,1.]]];
    let p=math::points(&[0.,0.,0.,f64::NAN,f64::NAN,f64::NAN,1.,2.,3.],&identity).unwrap();
    assert!(p.positions[3].is_nan());
    assert_eq!(p.max,[1.,3.,-0.]);
    let projective=vec![vec![vec![1.,0.,0.,1.],vec![0.,1.,0.,0.],vec![0.,0.,1.,0.],vec![0.,0.,0.,1.]]];
    assert_eq!(math::points(&[0.,0.,0.,-1.,0.,0.],&projective).unwrap_err(),ImportError::HomogeneousPoints);
}

#[test]
fn packet_stack_refuses_oversized_transforms_like_the_graph_path() {
    // Header: version, kind 1, stack length 1, then the matrix (row count + rows).
    let encode=|matrix:Vec<Vec<f64>>|{
        let mut b=Vec::new();
        for w in [1u32,1,1] {b.extend(w.to_le_bytes());}
        b.extend((matrix.len() as u32).to_le_bytes());
        for row in &matrix {b.extend((row.len() as u32).to_le_bytes());for v in row {b.extend(v.to_le_bytes());}}
        b
    };
    let status=|input:&[u8]|u32::from_le_bytes(process_packet(input)[4..8].try_into().unwrap());
    assert_eq!(status(&encode(vec![vec![0.;4];4])),0);
    assert_eq!(status(&encode(vec![vec![0.;4];5])),1);
    assert_eq!(status(&encode(vec![vec![0.;100_000]])),1);
}

#[test]
fn crease_normals_split_sharp_box_edges_and_keep_smooth_cylinder_walls() {
    // Unit box with 8 shared vertices and 12 triangles (outward winding).
    let box_mesh = RawMesh {
        points: vec![
            vec![0., 0., 0.], vec![1., 0., 0.], vec![1., 1., 0.], vec![0., 1., 0.],
            vec![0., 0., 1.], vec![1., 0., 1.], vec![1., 1., 1.], vec![0., 1., 1.],
        ],
        face_vertex_indices: vec![
            0., 2., 1., 0., 3., 2., // bottom (-Z -> -Y in Y-up)
            4., 5., 6., 4., 6., 7., // top (+Z -> +Y in Y-up)
            0., 1., 5., 0., 5., 4., // front (-Y -> +Z in Y-up)
            2., 3., 7., 2., 7., 6., // back (+Y -> -Z in Y-up)
            0., 4., 7., 0., 7., 3., // left (-X)
            1., 2., 6., 1., 6., 5., // right (+X)
        ],
        face_vertex_counts: None,
        normals: None,
    };
    let out = crate::math::mesh(&box_mesh, &[]).unwrap();
    // 6 faces * 4 unique corners per face = 24 vertices (each corner split cleanly across 90° edges).
    assert_eq!(out.positions.len(), 24 * 3);
    assert_eq!(out.normals.len(), 24 * 3);
    assert_eq!(out.indices.len(), 36);
    for n in out.normals.chunks_exact(3) {
        let max_axis = n[0].abs().max(n[1].abs()).max(n[2].abs());
        assert!((max_axis - 1.0).abs() < 1e-5, "box normal must be strictly axis-aligned, got {n:?}");
    }

    // Open 32-segment cylinder side wall (11.25° per step < 30° crease threshold):
    // must keep smooth shared vertices without duplicating along the curved wall.
    let segs = 32usize;
    let mut pts = Vec::with_capacity(segs * 2);
    for i in 0..segs {
        let a = (i as f64) * std::f64::consts::TAU / (segs as f64);
        pts.push(vec![a.cos(), a.sin(), 0.]);
        pts.push(vec![a.cos(), a.sin(), 1.]);
    }
    let mut idx = Vec::with_capacity(segs * 6);
    for i in 0..segs {
        let n = (i + 1) % segs;
        let (b0, t0, b1, t1) = ((2 * i) as f64, (2 * i + 1) as f64, (2 * n) as f64, (2 * n + 1) as f64);
        idx.extend([b0, b1, t1, b0, t1, t0]);
    }
    let cyl = crate::math::mesh(&RawMesh { points: pts, face_vertex_indices: idx, face_vertex_counts: None, normals: None }, &[]).unwrap();
    assert_eq!(cyl.positions.len(), segs * 2 * 3, "smooth 32-segment cylinder wall should not split vertices");

    // Large coplanar n-gon fan (5,000 corners): must collapse coplanar incident triangles
    // in O(k) without quadratic rescanning or vertex duplication.
    let fan_n = 5_000usize;
    let fan_pts: Vec<Vec<f64>> = (0..fan_n)
        .map(|i| {
            let a = (i as f64) * std::f64::consts::TAU / (fan_n as f64);
            vec![a.cos(), a.sin(), 0.]
        })
        .collect();
    let fan_idx: Vec<f64> = (0..fan_n).map(|i| i as f64).collect();
    let fan = crate::math::mesh(
        &RawMesh { points: fan_pts, face_vertex_indices: fan_idx, face_vertex_counts: Some(vec![fan_n as f64]), normals: None },
        &[],
    ).unwrap();
    assert_eq!(fan.positions.len(), fan_n * 3);
    assert_eq!(fan.indices.len(), (fan_n - 2) * 3);
    for n in fan.normals.chunks_exact(3) {
        assert!((n[1] - 1.0).abs() < 1e-5, "planar Z-up fan must have +Y normal in Y-up, got {n:?}");
    }
}
