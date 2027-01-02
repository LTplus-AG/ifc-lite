// SPDX-License-Identifier: MPL-2.0
//! A voided host's synchronous driver refuses a step the stepped driver still
//! holds (an opening request or a part cut or clean) and leaves that step
//! acceptable: the refusal never takes the host's phase with it.
use super::VOIDED_WALL;
use crate::program::inner::ProgramError;
use crate::program::product::ProductOutput;
use crate::program::voids::VoidControl;
use crate::GeometryRouter;
use ifc_lite_core::EntityDecoder;

/// Step the wall (#20) cut by its opening (#30) to completion, interrupting
/// the `interrupt`-th void-level step (an opening, cut or clean reply) with a
/// synchronous run between its execution and acceptance. Returns the cut
/// parts' triangle count and how many void-level steps there were.
fn cut(interrupt: Option<usize>) -> (usize, usize) {
    let router = GeometryRouter::with_scale(1.);
    let mut decoder = EntityDecoder::new(VOIDED_WALL);
    let wall = decoder.decode_by_id(20).unwrap();
    let ids = [30];
    let mut control = VoidControl::merged(&wall, &ids, false);
    let mut steps = 0;
    for _ in 0..10_000 {
        if control.stage().unwrap().is_none() {
            break;
        }
        let reply = control.execute(&router, &mut decoder).unwrap();
        // Host walk replies carry the product's own tags; 64.. are the
        // host's opening, cut and clean replies.
        if reply.tag() >= 64 {
            if interrupt == Some(steps) {
                assert_eq!(control.run(&router, &mut decoder), Err(ProgramError::StaleRequest));
                assert!(control.take_result().is_none(), "the held step is still outstanding");
            }
            steps += 1;
        }
        control.accept(reply, &router);
    }
    let result = control.take_result().expect("the stepped host completes");
    let Ok(ProductOutput::Parts(parts)) = result else { panic!("merged parts") };
    (parts.iter().map(|part| part.triangle_count()).sum(), steps)
}

#[test]
fn a_refused_synchronous_run_leaves_the_held_void_step_acceptable() {
    let (triangles, steps) = cut(None);
    // The opening is classified and the one host part is cut and cleaned.
    assert!(steps >= 3, "{steps} void-level steps");
    assert!(triangles > 12, "the through-opening adds faces to the box: {triangles}");
    for interrupt in 0..steps {
        assert_eq!(cut(Some(interrupt)), (triangles, steps), "interrupted at void step {interrupt}");
    }
}
