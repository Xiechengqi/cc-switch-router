//! All federation egress uses public HTTPS on port 443. Connect only to the
//! addresses inspected here, retaining the domain for TLS/SNI verification.
use anyhow::{Context, Result, bail, ensure};
use futures_util::StreamExt;
use reqwest::{Client, Response};
use serde::de::DeserializeOwned;
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;
use url::{Host, Url};

pub const TIMEOUT: Duration = Duration::from_secs(5);

pub fn origin(input: &str) -> Result<String> {
    let raw = input.trim();
    let authority = raw
        .strip_prefix("https://")
        .context("a public HTTPS origin is required")?
        .trim_end_matches('/');
    let authority = authority.strip_suffix(":443").unwrap_or(authority);
    ensure!(
        raw.len() <= 270
            && authority
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b)),
        "use a bare HTTPS domain with no port, path or credentials"
    );
    let url = Url::parse(raw)?;
    let Some(Host::Domain(host)) = url.host() else {
        bail!("a public DNS name is required")
    };
    let labels: Vec<_> = host.split('.').collect();
    ensure!(
        labels.len() > 1
            && host.len() <= 253
            && labels.iter().all(|s| !s.is_empty()
                && s.len() <= 63
                && !s.starts_with('-')
                && !s.ends_with('-'))
            && ![
                "localhost",
                "local",
                "internal",
                "lan",
                "home",
                "arpa",
                "test",
                "invalid",
                "onion"
            ]
            .contains(labels.last().unwrap()),
        "a public DNS name is required"
    );
    Ok(format!("https://{host}"))
}

pub(super) fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(addr) => {
            let [a, b, c, _] = addr.octets();
            !(a == 0
                || a == 10
                || a == 127
                || a >= 224
                || (a == 100 && (64..128).contains(&b))
                || (a == 169 && b == 254)
                || (a == 172 && (16..32).contains(&b))
                || (a == 192
                    && (b == 168 || (b == 0 && (c == 0 || c == 2)) || (b == 88 && c == 99)))
                || (a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100)))
                || (a == 203 && b == 0 && c == 113))
        }
        IpAddr::V6(addr) => {
            let [a, b, ..] = addr.segments();
            // Global unicast only, excluding transition/special and documentation prefixes.
            (a & 0xe000) == 0x2000
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && !(a == 0x3fff && b < 0x1000)
        }
    }
}

pub async fn public_addresses(base: &str) -> Result<Vec<SocketAddr>> {
    let normalized = origin(base)?;
    ensure!(normalized == base, "noncanonical origin");
    let host = &normalized[8..];
    let resolved = tokio::time::timeout(TIMEOUT, tokio::net::lookup_host((host, 443))).await??;
    let addresses: Vec<SocketAddr> = resolved.take(33).collect();
    ensure!(
        !addresses.is_empty()
            && addresses.len() <= 32
            && addresses.iter().all(|a| public_ip(a.ip())),
        "unsafe or empty DNS response"
    );
    Ok(addresses)
}

pub async fn client(base: &str) -> Result<Client> {
    let addresses = public_addresses(base).await?;
    let host = &base[8..];
    Ok(Client::builder()
        .no_proxy()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .resolve_to_addrs(host, &addresses)
        .connect_timeout(Duration::from_secs(3))
        .timeout(TIMEOUT)
        .user_agent("tokenswitch-router/federation-v1")
        .build()?)
}

pub async fn json<T: DeserializeOwned>(response: Response) -> Result<T> {
    const LIMIT: usize = 32 * 1024;
    ensure!(
        response.status().is_success() && response.content_length().unwrap_or(0) <= LIMIT as u64,
        "unexpected response"
    );
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        ensure!(bytes.len() + chunk.len() <= LIMIT, "response too large");
        bytes.extend_from_slice(&chunk);
    }
    Ok(serde_json::from_slice(&bytes)?)
}
