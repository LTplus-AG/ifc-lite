// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native admission oracle: cargo run -p ifc-lite-city-model --example
//! inspect_cityjson -- [--3dbag|--berlin-lod2|--vienna-lod21] source.city.json [exact-lod]
use ifc_lite_city_model::{
    parse_3dbag_cityjson, parse_citygml, parse_citygml_display, parse_cityjson,
    CityGmlDisplaySource, ParseOptions,
};
use std::io::{Read, Write};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let usage = "usage: inspect_cityjson [--3dbag|--berlin-lod2|--vienna-lod21] FILE [LOD]";
    let first = args.next().ok_or(usage)?;
    let citygml_source = match first.as_str() {
        "--berlin-lod2" => Some(CityGmlDisplaySource::BerlinLod2),
        "--vienna-lod21" => Some(CityGmlDisplaySource::ViennaLod21),
        _ => None,
    };
    let bag = first == "--3dbag";
    let path = if bag || citygml_source.is_some() {
        args.next().ok_or(usage)?
    } else {
        first
    };
    let options = ParseOptions {
        preferred_lod: args.next(),
        ..Default::default()
    };
    // Bound the read itself; parse admission also enforces the exact byte cap.
    let mut bytes = Vec::new();
    std::fs::File::open(path)?
        .take(options.limits.max_bytes as u64 + 1)
        .read_to_end(&mut bytes)?;
    let xml = bytes.iter().copied().find(|b| !b.is_ascii_whitespace()) == Some(b'<');
    let model = if bag {
        parse_3dbag_cityjson(&bytes, &options)?
    } else if let Some(source) = citygml_source {
        parse_citygml_display(&bytes, &options, source)?
    } else if xml {
        parse_citygml(&bytes, &options)?
    } else {
        parse_cityjson(&bytes, &options)?
    };
    let stdout = std::io::stdout();
    let mut writer = std::io::BufWriter::new(stdout.lock());
    serde_json::to_writer(&mut writer, &model)?;
    writer.write_all(b"\n")?;
    Ok(())
}
