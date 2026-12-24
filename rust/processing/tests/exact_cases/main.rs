// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Small exact cases through the whole native pipeline.
//!
//! Every model is written by the test itself, and every expected value is
//! calculated by hand or by a formula beside it, never copied from the
//! engine's output. One binary on purpose: it is compiled and linked once,
//! and a filter picks a group, for example
//! `cargo test -p ifc-lite-processing --test exact_cases openings::`.
//! `-- --nocapture` also prints the measured values of each case.

mod copies;
mod explicit;
mod index;
mod limits;
mod openings;
mod sameness;
mod shared_cuts;
mod support;
mod swept;
mod units;
mod work;
