// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `dm_peak` command line.

/// A parsed command line.
#[derive(Debug, PartialEq)]
pub(super) struct Cli {
    pub(super) path: String,
    pub(super) variants: Vec<&'static str>,
    pub(super) json: bool,
}

/// What the arguments asked for: a run, or the usage text.
#[derive(Debug, PartialEq)]
pub(super) enum Parsed {
    Run(Cli),
    Help,
}

fn entity_variants(value: &str) -> Option<Vec<&'static str>> {
    Some(match value {
        "all" => vec!["all"],
        "rooted" => vec!["rooted"],
        "rooted-postfilter" => vec!["rooted-postfilter"],
        // `both` is for a quick look, NOT for a peak measurement:
        // two extractions in one process share a high-water mark,
        // so `/usr/bin/time` can no longer attribute it.
        "both" => vec!["all", "rooted"],
        _ => return None,
    })
}

/// Parse the arguments after the program name. `Err` is the message to print
/// before exiting 2. One model per process is the point of this tool, so a
/// second path is refused instead of silently replacing the first.
pub(super) fn parse_args(args: impl IntoIterator<Item = String>) -> Result<Parsed, String> {
    let mut path: Option<String> = None;
    let mut variants = vec!["all"];
    let mut json = false;
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--entities" => {
                let value = args
                    .next()
                    .ok_or("dm_peak: --entities needs all|rooted|rooted-postfilter|both")?;
                variants = entity_variants(&value)
                    .ok_or_else(|| format!("dm_peak: unknown --entities {value:?}"))?;
            }
            "--json" => json = true,
            "-h" | "--help" => return Ok(Parsed::Help),
            other if other.starts_with('-') => return Err(format!("dm_peak: unknown flag {other:?}")),
            other => {
                if let Some(first) = &path {
                    return Err(format!("dm_peak: pass one model path, got {first:?} and {other:?}"));
                }
                path = Some(other.to_string());
            }
        }
    }
    let path = path.ok_or("dm_peak: pass one model path")?;
    Ok(Parsed::Run(Cli { path, variants, json }))
}
