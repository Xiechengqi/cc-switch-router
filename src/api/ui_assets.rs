use std::io::{self, Read};
use std::sync::OnceLock;

pub(super) struct UiAsset {
    pub path: &'static str,
    pub stored: &'static [u8],
    pub gzip: Option<GzipAsset>,
    pub etag: &'static str,
    pub content_type: &'static str,
    pub immutable: bool,
}

pub(super) struct GzipAsset {
    pub identity_len: usize,
    identity: OnceLock<io::Result<Vec<u8>>>,
}

impl GzipAsset {
    pub(super) const fn new(identity_len: usize) -> Self {
        Self {
            identity_len,
            identity: OnceLock::new(),
        }
    }

    // Only an identity GET allocates these bytes, once per compiled asset.
    pub(super) fn identity_bytes(
        &'static self,
        stored: &[u8],
    ) -> Result<&'static [u8], &'static io::Error> {
        self.identity
            .get_or_init(|| {
                let mut decoded = Vec::with_capacity(self.identity_len);
                flate2::read::GzDecoder::new(stored)
                    .take(self.identity_len as u64 + 1)
                    .read_to_end(&mut decoded)?;
                if decoded.len() != self.identity_len {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "incorrect embedded asset length",
                    ));
                }
                Ok(decoded)
            })
            .as_deref()
    }
}

include!(concat!(env!("OUT_DIR"), "/ui_assets.rs"));

pub(super) fn ui_asset(path: &str) -> Option<&'static UiAsset> {
    let index = UI_ASSETS
        .binary_search_by(|asset| asset.path.cmp(path))
        .ok()?;
    Some(&UI_ASSETS[index])
}
