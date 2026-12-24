// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Work may not grow faster than the model: twice as much of something may
//! cost about twice as much, and what is there many times over is worked out
//! once. Every model is the smallest one that has only this one thing in it.

mod counter;
mod models;

use crate::openings::{grid, Shape};
use crate::support::NEAR;
use counter::{work, Work};
use models::Body;

/// For twice the model. Work in proportion to it gives at most 2, `n log n` 2.3
/// from 64 to 128 and less above, work that grows with the square 4.
const TWICE: f64 = 2.5;

/// Fails if any count grows more than [`TWICE`] from one model to the next.
/// `model` writes the model of a size, and every size is double the one before.
fn grows_evenly(name: &str, sizes: &[usize], model: impl Fn(usize) -> String) {
    // What a process does only once is left out.
    work(&model(sizes[0]));
    let mut wrong = Vec::new();
    let mut before: Option<(usize, Work)> = None;
    for &size in sizes {
        let now = work(&model(size));
        println!("{name}, {size}: {now:?}");
        if let Some((half, before)) = before {
            assert_eq!(size, 2 * half, "{name}: sizes must double");
            for ((what, less), (_, more)) in before.counts().into_iter().zip(now.counts()) {
                let factor = more as f64 / less as f64;
                if less > 0 && factor > TWICE {
                    wrong.push(format!(
                        "{name}: {what} grow {factor:.1} times from {half} to {size}, {less} to {more}"
                    ));
                }
            }
        }
        before = Some((size, now));
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

/// `count` openings in one wall, four above each other.
fn openings(shape: Shape, count: usize) -> String {
    grid(shape, count / 4, 4).model(&NEAR).0.finish()
}

mod wrong_on_main {
    use super::*;

    // 1,000 openings take more than 150 times as long as 100, so something
    // grows at least with the square. If these two pass on main, it is in a
    // loop no counter sees.

    #[test]
    fn square_openings_in_one_wall() {
        grows_evenly("square openings", &[64, 128, 256], |n| {
            openings(Shape::Square, n)
        });
    }

    #[test]
    fn triangular_openings_in_one_wall() {
        grows_evenly("triangular openings", &[64, 128, 256], |n| {
            openings(Shape::Triangle, n)
        });
    }
}

#[test]
fn walls_with_one_opening_each() {
    grows_evenly("different walls", &[25, 50, 100, 200], |n| {
        models::walls(n, 0.01)
    });
}

/// Three equal walls are the fewest that share a cut.
#[test]
fn equal_walls_are_cut_once() {
    let [few, many] = [3, 60].map(|n| work(&models::walls(n, 0.0)));
    println!("3 equal walls: {few:?}\n60 equal walls: {many:?}");
    assert_eq!(few.cuts, many.cuts, "cuts for 3 and for 60 equal walls");
}

#[test]
fn copies_of_a_cut_shape_are_cut_once() {
    let [one, many] = [1, 60].map(|n| work(&models::copies_of_a_cut_shape(n)));
    println!("1 copy: {one:?}\n60 copies: {many:?}");
    assert_eq!(one.cuts, many.cuts, "cuts for 1 and for 60 copies");
}

#[test]
fn copies() {
    grows_evenly("copies", &[100, 200, 400], models::copies_of_a_cut_shape);
}

#[test]
fn plain_products() {
    grows_evenly("products", &[100, 200, 400], |n| models::products(n, 1));
}

/// 90 placements, one in the other, are about 450 records; 400 products have
/// thousands of their own. Walking all 90 again for each would be 36,000 steps.
#[test]
fn a_long_chain_of_placements_is_walked_once() {
    work(&models::products(10, 1));
    let [short, long] = [1, 90].map(|depth| work(&models::products(400, depth)));
    println!("1 placement: {short:?}\n90 placements: {long:?}");
    for ((what, short), (_, long)) in short.counts().into_iter().zip(long.counts()) {
        assert!(
            long as f64 <= 1.5 * short as f64,
            "{what}: {short} with one placement above all products, {long} with 90"
        );
    }
}

#[test]
fn records_nobody_draws() {
    grows_evenly("other records", &[10_000, 20_000, 40_000], |n| {
        models::one_product_among(n)
    });
}

#[test]
fn corners_of_a_profile() {
    grows_evenly("corners", &[100, 200, 400, 800], models::comb);
}

#[test]
fn holes_in_a_profile() {
    grows_evenly("holes", &[25, 50, 100, 200], models::sieve);
}

#[test]
fn faces_of_a_faceted_brep() {
    grows_evenly("B-rep faces", &[100, 200, 400, 800], |n| {
        models::drum(n, Body::Brep)
    });
}

#[test]
fn faces_of_a_polygonal_face_set() {
    grows_evenly("polygons", &[100, 200, 400, 800], |n| {
        models::drum(n, Body::Polygons)
    });
}

#[test]
fn faces_of_a_triangulated_face_set() {
    grows_evenly("triangles", &[100, 200, 400, 800], |n| {
        models::drum(n, Body::Triangles)
    });
}

/// The drum has 200 corners above and 200 below. Each is a corner of three
/// faces, and one record.
#[test]
fn points_of_a_faceted_brep_are_read_once() {
    let work = work(&models::drum(200, Body::Brep));
    println!("a drum of 400 points: {work:?}");
    assert!(work.points <= 400, "{} points read", work.points);
}
