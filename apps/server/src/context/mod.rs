// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Finite local-source preparation pilot. No remote fetching or coverage claims.
pub mod elevation_catalog;

pub async fn run_cli(args: &[String]) -> anyhow::Result<bool> {
    elevation_catalog::run_cli(args).await.map_err(anyhow::Error::msg)
}

pub fn routes_from_env<S: Clone + Send + Sync + 'static>() -> anyhow::Result<axum::Router<S>> {
    Ok(axum::Router::new())
}
