// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What the groups share: a case with its hand-calculated expectation, and the
//! measures the two are compared by.

mod boxes;
mod case;
mod measure;
mod section;
mod threads;

pub use ifc_lite_testkit::step_model::{real, refs, StepModel, P2, P3};

pub use boxes::{Block, Boxes};
pub use case::{compare, Case, Closure, Detail, Expected, Face, Facets, Site, NEAR};
pub use measure::vertices;
pub use section::{arc_loss, sagitta, sector_loss, Section};
pub use threads::on_threads;

/// A module's case functions as its list `cases()`, and one test for each, so
/// that no case is in one and not in the other.
///
/// Cases that main is known to get wrong come after `wrong_on_main:`, those
/// it takes minutes for after `too_slow_on_main:`. Their tests are in a module
/// of that name until the engine is fixed; then the case moves to the front.
/// `--skip _on_main` leaves both out, a filter of that name runs one of them.
macro_rules! cases {
    ($($case:ident),* $(,)? $(; $group:ident: $($other:ident),* $(,)?)*) => {
        $crate::support::cases![@list $($case,)* $($($other,)*)*];
        $crate::support::cases![@check check $($case)*];
        $($crate::support::cases![@check $group $($other)*];)*
    };
    (@list $($case:ident,)*) => {
        pub fn cases() -> Vec<$crate::support::Case> {
            vec![$($case()),*]
        }
    };
    (@check $group:ident $($case:ident)*) => {
        mod $group {
            $(
                #[test]
                fn $case() {
                    super::$case().check();
                }
            )*
        }
    };
}
pub(crate) use cases;
