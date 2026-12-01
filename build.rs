use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use flate2::Compression;
use flate2::write::GzEncoder;
use sha2::{Digest, Sha256};

fn main() {
    println!("cargo:rerun-if-changed=.git/HEAD");
    println!("cargo:rerun-if-changed=.git/index");
    println!("cargo:rerun-if-changed=frontend/out");
    println!("cargo:rerun-if-changed=pricing/model-prices.json");
    println!("cargo:rerun-if-changed=install-client.sh");
    println!("cargo:rerun-if-env-changed=TOKENSWITCH_ROUTER_BUILD_COMMIT");

    let commit = std::env::var("TOKENSWITCH_ROUTER_BUILD_COMMIT")
        .ok()
        .map(|value| {
            assert!(
                value.len() == 40 && value.bytes().all(|byte| byte.is_ascii_hexdigit()),
                "TOKENSWITCH_ROUTER_BUILD_COMMIT must be a full Git commit SHA"
            );
            value[..7].to_ascii_lowercase()
        })
        .or_else(|| {
            Command::new("git")
                .args(["rev-parse", "--short", "HEAD"])
                .output()
                .ok()
                .filter(|output| output.status.success())
                .and_then(|output| String::from_utf8(output.stdout).ok())
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        })
        .unwrap_or_else(|| "dev".to_string());

    let build_time = build_time_utc();

    println!("cargo:rustc-env=GIT_COMMIT={commit}");
    println!("cargo:rustc-env=BUILD_TIME={build_time}");
    let out_dir = PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR is set by cargo"));
    let catalog = fs::read("pricing/model-prices.json").expect("read model price catalog");
    fs::write(out_dir.join("model-prices.json.gz"), gzip_bytes(&catalog))
        .expect("write compressed model price catalog");
    generate_ui_assets(&out_dir);
}

/// Build id Next writes into every static-export flight payload (`"b":"..."`).
/// Health checks expose it so an open tab can notice a newer binary without
/// fetching an RSC document. Missing or unreadable HTML yields an empty id.
fn read_ui_build_id(ui_root: &Path) -> String {
    let Ok(html) = fs::read_to_string(ui_root.join("index.html")) else {
        return String::new();
    };
    let marker = if html.contains("<meta name=\"ccr-ui-build\" content=\"") {
        "<meta name=\"ccr-ui-build\" content=\""
    } else {
        "\"b\":\""
    };
    let start = if marker.starts_with("<meta") {
        html.find(marker)
    } else {
        html.rfind(marker)
    };
    let Some(start) = start else {
        return String::new();
    };
    let rest = &html[start + marker.len()..];
    let Some(end) = rest.find('"') else {
        return String::new();
    };
    let id = &rest[..end];
    if id.is_empty()
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b'\\' && byte != b'"')
    {
        return String::new();
    }
    id.to_string()
}

fn build_time_utc() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    match Command::new("date")
        .args(["-u", "-d", &format!("@{secs}"), "+%Y-%m-%dT%H:%M:%SZ"])
        .output()
    {
        Ok(output) if output.status.success() => String::from_utf8(output.stdout)
            .unwrap_or_default()
            .trim()
            .to_string(),
        _ => format!("unix:{secs}"),
    }
}

fn generate_ui_assets(out_dir: &Path) {
    let dest = out_dir.join("ui_assets.rs");
    let ui_root = Path::new("frontend/out");
    let index_html = ui_root.join("index.html");
    if std::env::var("PROFILE").as_deref() == Ok("release") && !index_html.exists() {
        panic!(
            "frontend assets are missing; run `(cd frontend && npm ci && npm run build)` before `cargo build --release`"
        );
    }
    let mut files = Vec::new();
    if ui_root.exists() {
        collect_files(ui_root, ui_root, &mut files);
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));

    let gzip_dir = out_dir.join("ui_gzip");
    fs::create_dir_all(&gzip_dir).expect("create gzip asset dir");
    let mut gzip_files = std::collections::HashSet::new();

    let ui_build_id = read_ui_build_id(ui_root);
    let mut body = format!(
        "pub const UI_BUILD_ID: &str = {ui_build_id:?};\nstatic UI_ASSETS: [UiAsset; {}] = [\n",
        files.len()
    );
    for (rel, abs) in files {
        let content_type = content_type_for(&rel);
        let immutable = rel.starts_with("_next/static/");
        let bytes = fs::read(&abs).expect("read frontend asset");
        let digest = asset_digest(&bytes);
        let etag = format!("\"{digest}\"");
        let (stored, gzip) =
            match gzip_asset(&gzip_dir, &digest, content_type, &bytes, &mut gzip_files) {
                Some(path) => (path, format!("Some(GzipAsset::new({}))", bytes.len())),
                None => (abs, "None".to_string()),
            };
        body.push_str(&format!(
            "    UiAsset {{ path: {rel:?}, stored: include_bytes!({stored:?}), gzip: {gzip}, etag: {etag:?}, content_type: {content_type:?}, immutable: {immutable} }},\n",
        ));
    }
    body.push_str("];\n");
    fs::write(dest, body).expect("write generated ui asset table");
    prune_gzip_dir(&gzip_dir, &gzip_files);
}

/// Content hash used as the strong validator for conditional revalidation
/// (HTML and RSC payloads are `no-cache`, so every deploy is picked up while
/// unchanged files cost a 304) and as the name of the cached gzip file.
fn asset_digest(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest[..12]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Gzip clients receive the precompressed bytes directly. The content hash
/// lets later builds reuse them. Small files and files that barely shrink
/// keep their original bytes. A `.skip` marker records a poor compression ratio.
fn gzip_asset(
    gzip_dir: &Path,
    digest: &str,
    content_type: &str,
    bytes: &[u8],
    used: &mut std::collections::HashSet<String>,
) -> Option<PathBuf> {
    let compressible = content_type.starts_with("text/")
        || content_type.starts_with("application/javascript")
        || content_type.starts_with("application/json")
        || content_type.starts_with("image/svg+xml");
    if !compressible || bytes.len() < 1024 {
        return None;
    }
    let path = gzip_dir.join(format!("{digest}.gz"));
    let skip = gzip_dir.join(format!("{digest}.skip"));
    if path.exists() {
        used.insert(format!("{digest}.gz"));
        return Some(path);
    }
    if skip.exists() {
        used.insert(format!("{digest}.skip"));
        return None;
    }
    let compressed = gzip_bytes(bytes);
    if compressed.len() * 10 > bytes.len() * 9 {
        fs::write(&skip, b"").expect("write gzip skip marker");
        used.insert(format!("{digest}.skip"));
        return None;
    }
    // A later build may reuse this digest after an interrupted write.
    let pending = path.with_extension("tmp");
    fs::write(&pending, compressed).expect("write gzip frontend asset");
    fs::rename(pending, &path).expect("publish complete gzip frontend asset");
    used.insert(format!("{digest}.gz"));
    Some(path)
}

fn gzip_bytes(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(bytes).expect("compress embedded data");
    encoder.finish().expect("finish embedded gzip stream")
}

fn prune_gzip_dir(gzip_dir: &Path, used: &std::collections::HashSet<String>) {
    let Ok(entries) = fs::read_dir(gzip_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if used.contains(&name) {
            continue;
        }
        let path = entry.path();
        let _ = if path.is_dir() {
            fs::remove_dir_all(path)
        } else {
            fs::remove_file(path)
        };
    }
}

fn collect_files(root: &Path, dir: &Path, files: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_files(root, &path, files);
            continue;
        }
        if !path.is_file() {
            continue;
        }
        let rel = path
            .strip_prefix(root)
            .expect("path under root")
            .to_string_lossy()
            .replace('\\', "/");
        let abs = fs::canonicalize(&path).unwrap_or(path);
        files.push((rel, abs));
    }
}

fn content_type_for(path: &str) -> &'static str {
    match Path::new(path).extension().and_then(|value| value.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("txt") => "text/plain; charset=utf-8",
        Some("svg") => "image/svg+xml; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    }
}
