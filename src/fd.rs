use std::io;
use std::net::SocketAddr;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::Instant;

#[cfg(unix)]
fn limits() -> io::Result<libc::rlimit> {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: getrlimit writes a single rlimit to a valid pointer.
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(limit)
}

#[cfg(unix)]
pub fn soft_limit() -> Option<u64> {
    limits().ok().map(|limit| limit.rlim_cur as u64)
}

#[cfg(not(unix))]
pub fn soft_limit() -> Option<u64> {
    None
}

/// Run inside the binary so tmux launches and upgrade replacements get the same limit.
#[cfg(unix)]
pub fn configure_process_limit() -> u64 {
    let mut limit = match limits() {
        Ok(limit) => limit,
        Err(error) => {
            tracing::warn!(%error, "cannot read process file descriptor limit");
            return 1024;
        }
    };
    let inherited = limit.rlim_cur;
    let target = limit.rlim_max.min(65_536);
    if inherited < target {
        limit.rlim_cur = target;
        // SAFETY: only the soft limit changes, within the inherited hard limit.
        if unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) } != 0 {
            tracing::warn!(error = %io::Error::last_os_error(), inherited, target, "cannot raise process file descriptor limit");
            return inherited as u64;
        }
    }
    tracing::info!(
        soft = limit.rlim_cur,
        hard = limit.rlim_max,
        inherited,
        "Router file descriptor limits"
    );
    limit.rlim_cur as u64
}

#[cfg(not(unix))]
pub fn configure_process_limit() -> u64 {
    1024
}

/// Linux exposes allocated, unused and maximum system-wide file handles.
pub fn system_file_slots_available() -> Option<bool> {
    let raw = std::fs::read_to_string("/proc/sys/fs/file-nr").ok()?;
    let mut fields = raw.split_whitespace();
    let allocated = fields.next()?.parse::<u64>().ok()?;
    let unused = fields.next()?.parse::<u64>().ok()?;
    let maximum = fields.next()?.parse::<u64>().ok()?;
    (maximum > 0).then(|| allocated.saturating_sub(unused) < maximum)
}

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct FdErrors {
    pub emfile: u64,
    pub enfile: u64,
}

impl FdErrors {
    fn record(&mut self, error: &io::Error) -> bool {
        match error.raw_os_error() {
            Some(libc::EMFILE) => self.emfile += 1,
            Some(libc::ENFILE) => self.enfile += 1,
            _ => return false,
        }
        true
    }

    pub fn total(self) -> u64 {
        self.emfile + self.enfile
    }

    fn since(self, previous: Self) -> Self {
        Self {
            emfile: self.emfile.saturating_sub(previous.emfile),
            enfile: self.enfile.saturating_sub(previous.enfile),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub enum ListenerOperation {
    HttpAccept,
    SshAccept,
    ForwardBind,
    ForwardAccept,
}

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListenerFdErrors {
    pub ssh_accept: FdErrors,
    pub forward_bind: FdErrors,
    pub forward_accept: FdErrors,
    pub http_accept: FdErrors,
}

impl ListenerFdErrors {
    pub fn record(&mut self, operation: ListenerOperation, error: &io::Error) -> bool {
        match operation {
            ListenerOperation::SshAccept => &mut self.ssh_accept,
            ListenerOperation::ForwardBind => &mut self.forward_bind,
            ListenerOperation::ForwardAccept => &mut self.forward_accept,
            ListenerOperation::HttpAccept => &mut self.http_accept,
        }
        .record(error)
    }

    pub fn ssh_total(self) -> u64 {
        self.ssh_accept.total() + self.forward_bind.total() + self.forward_accept.total()
    }

    pub fn since(self, previous: Self) -> Self {
        Self {
            ssh_accept: self.ssh_accept.since(previous.ssh_accept),
            forward_bind: self.forward_bind.since(previous.forward_bind),
            forward_accept: self.forward_accept.since(previous.forward_accept),
            http_accept: self.http_accept.since(previous.http_accept),
        }
    }
}

/// Keep the deadline outside the select loop so completed bridges and shutdown
/// signals can still be processed while this listener is backing off.
#[derive(Default)]
pub struct AcceptBackoff {
    next: Option<Instant>,
    delay: Duration,
}

impl AcceptBackoff {
    pub async fn accept(&self, listener: &TcpListener) -> io::Result<(TcpStream, SocketAddr)> {
        if let Some(next) = self.next {
            tokio::time::sleep_until(next).await;
        }
        listener.accept().await
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }

    pub fn retry(
        &mut self,
        location: ListenerOperation,
        error: &io::Error,
        fd_exhausted: bool,
    ) -> bool {
        if matches!(
            error.kind(),
            io::ErrorKind::ConnectionReset
                | io::ErrorKind::ConnectionAborted
                | io::ErrorKind::ConnectionRefused
                | io::ErrorKind::Interrupted
                | io::ErrorKind::WouldBlock
        ) {
            self.reset();
            return true;
        }
        if !fd_exhausted && !matches!(location, ListenerOperation::HttpAccept) {
            return false;
        }
        if self.next.is_none() {
            tracing::warn!(?location, %error, "listener temporarily unable to accept connections");
        }
        self.delay = (self.delay * 2).clamp(Duration::from_millis(100), Duration::from_secs(5));
        self.next = Some(Instant::now() + self.delay);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguishes_process_and_system_exhaustion_at_each_listener() {
        let mut counts = ListenerFdErrors::default();
        let last = counts;
        for op in [
            ListenerOperation::ForwardBind,
            ListenerOperation::SshAccept,
            ListenerOperation::HttpAccept,
        ] {
            counts.record(op, &io::Error::from_raw_os_error(libc::EMFILE));
        }
        counts.record(
            ListenerOperation::ForwardAccept,
            &io::Error::from_raw_os_error(libc::ENFILE),
        );
        assert!(!counts.record(
            ListenerOperation::ForwardBind,
            &io::Error::other("Too many open files")
        ));
        let added = counts.since(last);
        assert_eq!(added.ssh_total(), 3);
        assert_eq!(added.http_accept.emfile, 1);
        assert_eq!(added.forward_accept.enfile, 1);
        assert_eq!(counts.since(counts).ssh_total(), 0);
    }

    #[test]
    fn repeated_exhaustion_backs_off_and_success_resets_the_delay() {
        let mut backoff = AcceptBackoff::default();
        let error = io::Error::from_raw_os_error(libc::EMFILE);
        for _ in 0..12 {
            assert!(backoff.retry(ListenerOperation::ForwardAccept, &error, true));
        }
        assert_eq!(backoff.delay, Duration::from_secs(5));
        backoff.reset();
        assert!(backoff.next.is_none());
        assert!(backoff.retry(ListenerOperation::SshAccept, &error, true));
        assert_eq!(backoff.delay, Duration::from_millis(100));
        assert!(!backoff.retry(
            ListenerOperation::SshAccept,
            &io::Error::from_raw_os_error(libc::EBADF),
            false
        ));
    }
}
