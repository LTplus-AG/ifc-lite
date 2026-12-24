// SPDX-License-Identifier: MPL-2.0
//! #14634: the retained engine reads each product in the units of its own
//! project. The peer notes what it is asked to build and builds nothing.

use super::super::inert_tests::{Domain, InertReceipt};
use super::super::model::{run_model, ModelOptions, ProductOutcome};
use super::super::runtime::{AsyncRetainedExecutor, Invocation, NumericalLimits, RuntimeFault};
use super::super::*;
use crate::project_units::tests::mixed_units::{
    id, model, with_a_refused_unit, BEAM, BEND, DOOR, METRE, METRE_DEGREE, MILLIMETRE_DEGREE, TYPE, WALL,
};
use std::cell::{Cell, RefCell};
use std::future::Future;
use std::rc::Rc;
use std::task::{Context, Poll, Waker};

/// The solids of the wall, the door and the type of a project.
const OWN_SOLIDS: [u32; 3] = [201, 221, 231];
/// The solid of the map both beams draw.
const SHARED_SOLID: u32 = 41;

/// The extrusions asked for: the solid, and metres per file unit.
type Asked = Vec<(u32, f64)>;
/// The products refused, each with the code of its refusal.
type Refused = Vec<(u32, &'static str)>;

struct Peer(Domain, Rc<RefCell<Asked>>);
impl RetainedRuntime for Peer {
    type Receipt = InertReceipt;
    fn domain(&self) -> Domain {
        self.0.clone()
    }
    fn incarnation(&self) -> u64 {
        1
    }
}
impl AsyncRetainedExecutor for Peer {
    async fn invoke(&mut self, call: Invocation<'_, InertReceipt>, _: NumericalLimits) -> Result<InertReceipt, RuntimeFault> {
        if let Invocation::Construction(request) = call {
            if let RetainedRecipe::Extrusion(recipe) = request.recipe() {
                self.1.borrow_mut().push((recipe.source.solid_id, recipe.length_unit_scale));
            }
        }
        // A typed refusal is the product's own outcome: the next one still gets a peer.
        Err(RuntimeFault::kernel(4, "nothing is built here"))
    }
}

fn run(file: String) -> (Asked, Refused) {
    let asked = Rc::<RefCell<Asked>>::default();
    let mut refused = Refused::new();
    let acquire = || Ok(Peer(Domain(Rc::new(Cell::new(true))), Rc::clone(&asked)));
    let options = ModelOptions::default();
    let future = run_model(ifc_lite_core::SourceBundle::new(file.into_bytes()), &options, acquire, |outcome| {
        let ProductOutcome::Refused { product_id, refusal, .. } = outcome else { panic!("nothing was built") };
        refused.push((product_id, refusal.code()));
    });
    let Poll::Ready(summary) = std::pin::pin!(future).as_mut().poll(&mut Context::from_waker(Waker::noop())) else {
        panic!("a peer that never waits must settle")
    };
    summary.expect("the run ends");
    let asked = asked.borrow().clone();
    (asked, refused)
}

fn scales_of(asked: &[(u32, f64)], solid: u32) -> Vec<f64> {
    asked.iter().filter(|(id, _)| *id == solid).map(|&(_, scale)| scale).collect()
}

#[test]
fn every_product_is_built_in_the_units_of_its_project_14634() {
    for units in [[METRE, MILLIMETRE_DEGREE], [MILLIMETRE_DEGREE, METRE], [METRE, METRE_DEGREE]] {
        let (asked, _) = run(model(units));
        for (project, unit) in units.into_iter().enumerate() {
            for solid in OWN_SOLIDS {
                assert_eq!(scales_of(&asked, id(project, solid)), [unit.metres], "{units:?}: solid {solid} of project {project}");
            }
        }
        assert_eq!(scales_of(&asked, SHARED_SOLID), units.map(|unit| unit.metres), "{units:?}: the shape both beams draw");
    }
}

/// Products of a project whose length unit is unusable are refused before
/// anything is built, a type without a placement included.
#[test]
fn a_refused_unit_refuses_the_products_of_its_project_alone_14634() {
    let (asked, refused) = run(with_a_refused_unit());
    for solid in OWN_SOLIDS {
        assert_eq!(scales_of(&asked, id(0, solid)), [METRE.metres]);
    }
    assert_eq!(scales_of(&asked, SHARED_SOLID), [METRE.metres], "the first project's beam alone");
    assert!(asked.iter().all(|(solid, _)| *solid < id(1, 0)), "{asked:?}");
    for object in [WALL, DOOR, BEND, BEAM, TYPE] {
        assert!(refused.contains(&(id(1, object), "source_invalid")), "object {object}: {refused:?}");
    }
}
