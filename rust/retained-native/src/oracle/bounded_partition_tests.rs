// SPDX-License-Identifier: MPL-2.0
use super::*;
use std::f64::consts::{FRAC_PI_2, PI, TAU};

fn reversed(edges: &[Edge]) -> Vec<Edge> {
    edges.iter().rev().map(|edge| match *edge {
        Edge::Line(a,b) => Edge::Line(b,a),
        Edge::Arc{c,u,v,a,sweep} => Edge::Arc{c,u,v,a:a+sweep,sweep:-sweep},
    }).collect()
}

#[test]
fn m6_7955_arc_endpoint_crossings_are_orientation_independent() {
    // The first sector is the review's (2,0) -> (0,2) -> (0,0) repro.
    // Rotate it to exercise both crossing directions and both arc endpoints.
    for (a,start,end) in [(0.,[2.,0.],[0.,2.]), (FRAC_PI_2,[0.,2.],[-2.,0.]),
        (PI,[-2.,0.],[0.,-2.]), (-FRAC_PI_2,[0.,-2.],[2.,0.])] {
        let arc=Edge::Arc{c:[0.;2],u:[2.,0.],v:[0.,2.],a,sweep:FRAC_PI_2};
        let edges=vec![arc.clone(),Edge::Line(end,[0.;2]),Edge::Line([0.;2],start)];
        let reverse=reversed(&edges);
        for y in [0.,start[1],end[1]] {
            let p=[-3.,y];
            let forward=inside_distance(&edges,p);
            let backward=inside_distance(&reverse,p);
            assert!(forward<0. && backward<0.,"a={a}, p={p:?}: {forward} vs {backward}");
            assert!((forward-backward).abs()<1e-12);
        }
        let p=[(a+FRAC_PI_2/2.).cos(),(a+FRAC_PI_2/2.).sin()];
        assert!(inside_distance(&edges,p)>0.);
        assert!(inside_distance(&reverse,p)>0.);
    }
}

#[test]
fn m6_7955_full_circle_seam_counts_once_in_both_orientations() {
    for a in [0.,PI] {
        let edges=[Edge::Arc{c:[0.;2],u:[2.,0.],v:[0.,2.],a,sweep:TAU}];
        let reverse=reversed(&edges);
        for p in [[-3.,0.],[0.,0.],[3.,0.],[0.,2.],[0.,-2.]] {
            assert!((inside_distance(&edges,p)-inside_distance(&reverse,p)).abs()<1e-12,"{p:?}");
        }
    }
}

#[test]
fn m6_7955_degenerate_partition_returns_none_without_panicking() {
    for points in [vec![],vec![[0.,0.]],vec![[0.,0.],[1.,0.]]] {
        assert!(triangles(points).is_none());
    }
}

#[test]
fn m6_full_circle_tangent_at_its_seam_only_touches_the_ray() {
    // The seam of a full circle is smooth: a ray tangent to it there touches, never crosses.
    for (a,p) in [(FRAC_PI_2,[-3.,2.]),(-FRAC_PI_2,[-3.,-2.])] {
        let edges=[Edge::Arc{c:[0.;2],u:[2.,0.],v:[0.,2.],a,sweep:TAU}];
        assert!(inside_distance(&edges,p)<0.,"a={a}, {p:?} is outside");
        assert!(inside_distance(&reversed(&edges),p)<0.,"reversed a={a}, {p:?} is outside");
        assert!(inside_distance(&edges,[0.,0.])>0.);
    }
}

#[test]
fn m6_partition_refuses_a_collinear_or_clockwise_last_triangle() {
    assert!(triangles(vec![[0.,0.],[1.,0.],[2.,0.]]).is_none(),"collinear");
    assert!(triangles(vec![[0.,0.],[0.,1.],[1.,0.]]).is_none(),"clockwise");
    assert_eq!(triangles(vec![[0.,0.],[1.,0.],[0.,1.]]).map(|t|t.len()),Some(1));
}

#[test]
fn m6_extrusion_partition_refuses_a_non_finite_height() {
    let square=[[0.,0.],[1.,0.],[1.,1.],[0.,1.]];
    let loops=vec![(true,(0..4).map(|i|Edge::Line(square[i],square[(i+1)%4])).collect::<Vec<_>>())];
    for depth in [f64::NAN,f64::INFINITY] {
        let host=super::super::sections::ExtrudedHost{loops:loops.clone(),frame:IDENTITY,direction:[0.,0.,1.],depth,jacobian:1.};
        assert!(extrusion_pieces(&host).is_none(),"depth {depth}");
    }
}

#[test]
fn m6_arc_chords_follow_the_frames_longer_axis() {
    // One circle stretched 4x along X or along Y has the same world chord height either way.
    let circle=vec![Edge::Arc{c:[0.;2],u:[0.01,0.],v:[0.,0.01],a:0.,sweep:TAU}];
    let triangles=|sx:f64,sy:f64| {
        let mut frame=IDENTITY;frame[0]=sx;frame[5]=sy;
        pieces(&Clip{plane:([0.,0.,1.],0.),frame,edges:Some(circle.clone())}).map(|p|p.len())
    };
    let (x,y)=(triangles(4.,1.),triangles(1.,4.));
    assert!(x.is_some_and(|n|n>triangles(1.,1.).unwrap_or(usize::MAX)),"{x:?}");
    assert_eq!(x,y);
}

#[test]
fn m6_curved_prism_range_uses_the_sheared_frames_reciprocal_axis() {
    // Host box [1.5, 2.5] x [-0.5, 0.5] x [0, 1], all of it inside the circle (centre (2, 0),
    // r = 1) whose plane X = (1, 0, 2) is sheared over the prism axis Z: a point sits at prism
    // parameter z - 2x in [-5, -2], not at its z. The halfspace z <= 1 removes the whole box.
    let square=[[1.5,-0.5],[2.5,-0.5],[2.5,0.5],[1.5,0.5]];
    let loops=vec![(true,(0..4).map(|i|Edge::Line(square[i],square[(i+1)%4])).collect())];
    let host=super::super::sections::ExtrudedHost{loops,frame:IDENTITY,direction:[0.,0.,1.],depth:1.,jacobian:1.};
    let mut frame=IDENTITY;frame[2]=2.;
    let circle=vec![Edge::Arc{c:[2.,0.],u:[1.,0.],v:[0.,1.],a:0.,sweep:TAU}];
    let clip=Clip{plane:([0.,0.,1.],1.),frame,edges:Some(circle)};
    let volume=super::super::bounded_curved::result_volume(&host,&clip).unwrap();
    assert!(volume.abs()<1e-9,"the box is removed, {volume} m3 left");
}
