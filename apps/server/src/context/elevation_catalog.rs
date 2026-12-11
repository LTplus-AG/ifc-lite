// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Metadata availability only: no raster, vertical, ocean or polar qualification.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, io::Read, path::Path, time::Duration};

const HOST: &str = "https://copernicus-dem-30m.s3.amazonaws.com/";
pub const MAX_ENTRIES: usize = 40_000;
const MAX_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourcePin {
    pub id: String, pub url: String, pub etag: String, pub byte_length: u64,
    pub bounds: [f64; 4], pub last_modified: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ElevationCatalog {
    pub schema_version: u32, pub revision: String,
    #[serde(default)]
    pub digest: String,
    pub tiles: Vec<SourcePin>,
}

pub fn bounds_for_id(id: &str) -> Result<[f64; 4], String> {
    let fields: Vec<_> = id.split('_').collect();
    if fields.len() != 9 || fields[0..4] != ["Copernicus", "DSM", "COG", "10"]
        || fields[5] != "00" || fields[7] != "00" || fields[8] != "DEM" {
        return Err("unapproved Copernicus tile identifier".into());
    }
    fn coordinate(text: &str, width: usize, positive: u8, negative: u8, limit: i32) -> Result<i32, String> {
        let bytes = text.as_bytes();
        if bytes.len() != width + 1 || !bytes[1..].iter().all(u8::is_ascii_digit)
            || (bytes[0] != positive && bytes[0] != negative) { return Err("invalid tile coordinate".into()); }
        let n: i32 = text[1..].parse::<i32>().map_err(|e| e.to_string())?;
        if n > limit || (n == 0 && bytes[0] == negative) { return Err("invalid tile coordinate".into()); }
        Ok(if bytes[0] == negative { -n } else { n })
    }
    let lat = coordinate(fields[4], 2, b'N', b'S', 90)?;
    let lon = coordinate(fields[6], 3, b'E', b'W', 180)?;
    if lat >= 90 || lon >= 180 { return Err("tile exceeds geographic domain".into()); }
    Ok([lon as f64, lat as f64, (lon + 1) as f64, (lat + 1) as f64])
}

impl ElevationCatalog {
    pub fn admit(mut self) -> Result<Self, String> {
        if self.schema_version != 1 || self.revision.is_empty() || self.revision.len() > 256
            || self.tiles.is_empty() || self.tiles.len() > MAX_ENTRIES { return Err("invalid bounded elevation catalog".into()); }
        let mut ids = HashSet::new();
        for pin in &self.tiles {
            if pin.id.len() > 64 || pin.bounds != bounds_for_id(&pin.id)?
                || pin.url != format!("{HOST}{0}/{0}.tif", pin.id)
                || pin.byte_length == 0 || pin.byte_length > 512 * 1024 * 1024
                || pin.last_modified.is_empty() || pin.last_modified.len() > 64
                || !strong_s3_etag(&pin.etag)
                || !ids.insert(&pin.id) { return Err("invalid, duplicate or unapproved elevation pin".into()); }
        }
        self.tiles.sort_by(|a,b| a.id.cmp(&b.id));
        let encoded = serde_json::to_vec(&(1u32, &self.tiles)).map_err(|e| e.to_string())?;
        let digest = format!("sha256:{}", hex::encode(Sha256::digest(encoded)));
        if !self.digest.is_empty() && self.digest != digest { return Err("elevation catalog digest mismatch".into()); }
        self.digest = digest;
        Ok(self)
    }
    pub fn load(path: &Path) -> Result<Self, String> {
        let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
        if !file.metadata().map_err(|e| e.to_string())?.is_file() { return Err("catalog must be a regular file".into()); }
        let mut bytes = Vec::new();
        file.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if bytes.len() > MAX_BYTES { return Err("elevation catalog byte cap exceeded".into()); }
        serde_json::from_slice::<Self>(&bytes).map_err(|e| e.to_string())?.admit()
    }
    #[cfg(test)]
    pub fn committed() -> Self {
        serde_json::from_str::<Self>(include_str!("../../../../packages/site-context/src/providers/elevation-catalog.json"))
            .expect("committed catalog JSON").admit().expect("committed catalog pins")
    }
}

fn strong_s3_etag(value: &str) -> bool {
    if value.len() > 80 { return false; }
    let Some(inner) = value.strip_prefix('"').and_then(|s|s.strip_suffix('"')) else { return false; };
    let (hash, parts) = inner.split_once('-').map_or((inner,None), |(hash,parts)|(hash,Some(parts)));
    hash.len() == 32 && hash.bytes().all(|b|b.is_ascii_hexdigit())
        && parts.is_none_or(|parts| !parts.is_empty() && parts.bytes().all(|b|b.is_ascii_digit()))
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Listing {
    #[serde(default)] contents: Vec<ListedObject>,
    is_truncated: bool, next_continuation_token: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct ListedObject { key: String, #[serde(rename = "ETag")] etag: String, size: u64, last_modified: String }
fn listing_pins(xml: &str) -> Result<(Vec<SourcePin>, Option<String>, usize), String> {
    let listing: Listing = quick_xml::de::from_str(xml).map_err(|e| e.to_string())?;
    if listing.contents.len() > 1000 { return Err("listing entry cap exceeded".into()); }
    let object_count = listing.contents.len();
    let mut pins = Vec::new();
    for object in listing.contents {
        if !object.key.ends_with(".tif") { continue; }
        let Some((id, filename)) = object.key.split_once('/') else { return Err("invalid raster key".into()); };
        if filename.contains('/') { continue; }
        if filename != format!("{id}.tif") { return Err("unapproved raster key".into()); }
        pins.push(SourcePin { id: id.into(), url: format!("{HOST}{}", object.key), bounds: bounds_for_id(id)?,
            etag: object.etag, byte_length: object.size, last_modified: object.last_modified });
    }
    let next = if listing.is_truncated { Some(listing.next_continuation_token.filter(|v| !v.is_empty() && v.len() <= 4096)
        .ok_or("truncated listing has no bounded continuation token")?) } else { None };
    Ok((pins, next, object_count))
}

async fn official_listing(max_pages: usize) -> Result<ElevationCatalog, String> {
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20)).build().map_err(|e| e.to_string())?;
    let mut token = None;
    let mut seen = HashSet::new();
    let mut tiles = Vec::new();
    let mut total = 0;
    let mut objects = 0;
    let started = std::time::Instant::now();
    for page in 0..max_pages {
        let mut request = client.get(HOST).query(&[("list-type", "2"), ("max-keys", "1000"), ("prefix", "Copernicus_DSM_COG_10_")]);
        if let Some(ref value) = token { request = request.query(&[("continuation-token", value)]); }
        let mut response = request.send().await.map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?;
        if response.status() != reqwest::StatusCode::OK { return Err("listing did not return 200".into()); }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
            total += chunk.len();
            if total > 256 * 1024 * 1024 || bytes.len() + chunk.len() > 2 * 1024 * 1024 { return Err("listing byte cap exceeded".into()); }
            bytes.extend_from_slice(&chunk);
        }
        let (pins, next, count) = listing_pins(std::str::from_utf8(&bytes).map_err(|e| e.to_string())?)?;
        objects += count;
        tiles.extend(pins);
        if tiles.len() > MAX_ENTRIES { return Err("catalog entry cap exceeded".into()); }
        if next.is_none() {
            eprintln!("official listing pages={} metadata_bytes={} objects={} DEM_pins={} omitted_auxiliary_objects={} wall_ms={}",
                page + 1, total, objects, tiles.len(), objects - tiles.len(), started.elapsed().as_millis());
            return ElevationCatalog { schema_version: 1, revision: "copernicus-s3-metadata-v1".into(), digest: String::new(), tiles }.admit();
        }
        if !seen.insert(next.clone()) { return Err("listing continuation cycle".into()); }
        token = next;
    }
    Err("listing page cap reached; refusing incomplete catalog".into())
}

fn atomic_write(output: &Path, catalog: &ElevationCatalog) -> Result<(), String> {
    use std::io::Write;
    let bytes = serde_json::to_vec_pretty(catalog).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BYTES { return Err("output byte cap exceeded".into()); }
    let parent = output.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
    let temporary = parent.join(format!(".elevation-{}-{nonce}.tmp", std::process::id()));
    let result = (|| {
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(|e| e.to_string())?;
        file.write_all(&bytes).and_then(|_| file.sync_all()).map_err(|e| e.to_string())?;
        std::fs::rename(&temporary, output).map_err(|e| e.to_string())?;
        std::fs::File::open(parent).and_then(|file| file.sync_all()).map_err(|e| e.to_string())
    })();
    if result.is_err() && temporary.exists() { std::fs::remove_file(&temporary).map_err(|e| e.to_string())?; }
    result
}

pub async fn run_cli(args: &[String]) -> Result<bool, String> {
    if args.first().map(String::as_str) != Some("context-elevation-prepare") { return Ok(false); }
    let mut manifest = None;
    let mut output = None;
    let mut official = false;
    let mut max_pages = 1000usize;
    let mut cursor = 1;
    while cursor < args.len() {
        let flag = args[cursor].as_str(); cursor += 1;
        if flag == "--official-listing" { official = true; continue; }
        let value = args.get(cursor).ok_or("missing elevation preparation argument")?; cursor += 1;
        match flag {
            "--manifest" if manifest.is_none() => manifest = Some(value),
            "--output" if output.is_none() => output = Some(value),
            "--max-pages" => max_pages = value.parse().map_err(|_| "invalid page cap")?,
            _ => return Err("unknown or duplicate elevation preparation argument".into()),
        }
    }
    if official == manifest.is_some() || !(1..=1000).contains(&max_pages) { return Err("choose --manifest FILE or --official-listing, page cap 1..1000".into()); }
    let catalog = if official { tokio::time::timeout(Duration::from_secs(900), official_listing(max_pages)).await
        .map_err(|_| "listing total deadline exceeded")?? } else { ElevationCatalog::load(Path::new(manifest.unwrap()))? };
    atomic_write(Path::new(output.ok_or("--output FILE is required")?), &catalog)?;
    println!("{} pins; {}; metadata availability only; raster/vertical/ocean/polar qualification unchanged", catalog.tiles.len(), catalog.digest);
    Ok(true)
}

#[cfg(test)]
#[path = "elevation_catalog_tests.rs"]
mod tests;
