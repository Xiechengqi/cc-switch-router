use std::convert::Infallible;
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::ConnectInfo;
use bytes::Bytes;
use http::{Method, Request, StatusCode, Version};
use http_body::{Body as HttpBody, Frame, SizeHint};
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use hyper_util::server::conn::auto::Builder;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, watch};
use tokio::task::JoinSet;
use tokio::time::Instant;
use tower::Service;

use crate::fd::{AcceptBackoff, ListenerOperation};
use crate::metrics::MetricsRegistry;

const KEEP_ALIVE_IDLE: Duration = Duration::from_secs(60);

pub fn connection_budget(soft_limit: u64, ceiling: usize) -> usize {
    // Other sockets (including both ends of loopback forwards), databases and
    // process overhead share RLIMIT_NOFILE with the public listener.
    ceiling
        .min(usize::try_from(soft_limit / 2).unwrap_or(usize::MAX))
        .max(1)
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpConnectionStatus {
    pub limit: usize,
    pub idle: usize,
    pub active: usize,
    pub upgraded: usize,
    pub idle_closed_total: u64,
}

#[derive(Default, Debug)]
pub struct HttpConnectionMetrics(Mutex<HttpConnectionStatus>);

impl HttpConnectionMetrics {
    pub fn snapshot(&self) -> HttpConnectionStatus {
        *self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn update(&self, change: impl FnOnce(&mut HttpConnectionStatus)) {
        change(&mut self.0.lock().unwrap_or_else(|e| e.into_inner()));
    }
}

#[derive(Clone, Copy)]
enum Usage {
    Idle(Instant),
    Active(usize),
    Upgraded,
    Closed,
}

impl Usage {
    fn gauge(self, metrics: &mut HttpConnectionStatus) -> Option<&mut usize> {
        match self {
            Self::Idle(_) => Some(&mut metrics.idle),
            Self::Active(_) => Some(&mut metrics.active),
            Self::Upgraded => Some(&mut metrics.upgraded),
            Self::Closed => None,
        }
    }
}

struct Connection {
    activity: Arc<Activity>,
    _slot: OwnedSemaphorePermit,
}

struct Activity {
    usage: watch::Sender<Usage>,
    metrics: Arc<HttpConnectionMetrics>,
    http1: AtomicBool,
}

impl Connection {
    fn new(metrics: Arc<HttpConnectionMetrics>, slot: OwnedSemaphorePermit) -> Self {
        let (usage, _) = watch::channel(Usage::Idle(Instant::now()));
        metrics.update(|s| s.idle += 1);
        Self {
            activity: Arc::new(Activity {
                usage,
                metrics,
                http1: AtomicBool::new(false),
            }),
            _slot: slot,
        }
    }
}

impl Activity {
    fn change(&self, next: impl FnOnce(Usage) -> Usage) {
        self.usage.send_if_modified(|state| {
            let previous = *state;
            if matches!(previous, Usage::Closed) {
                return false;
            }
            *state = next(previous);
            let changed = std::mem::discriminant(state) != std::mem::discriminant(&previous);
            if changed {
                self.metrics.update(|s| {
                    if let Some(count) = previous.gauge(s) {
                        *count -= 1;
                    }
                    if let Some(count) = state.gauge(s) {
                        *count += 1;
                    }
                });
            }
            changed
        });
    }

    fn start(self: &Arc<Self>) -> Arc<RequestActivity> {
        self.change(|state| match state {
            Usage::Idle(_) => Usage::Active(1),
            Usage::Active(n) => Usage::Active(n + 1),
            Usage::Upgraded | Usage::Closed => state,
        });
        Arc::new(RequestActivity(self.clone()))
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.activity.change(|_| Usage::Closed);
    }
}

struct RequestActivity(Arc<Activity>);

/// Hyper runs multiplexed streams and CONNECT upgrade bridges on its executor.
/// A CONNECT stream can outlive both HTTP bodies without taking over the TCP socket.
#[derive(Clone)]
struct Http2Executor(Arc<Activity>);

impl<F> hyper::rt::Executor<F> for Http2Executor
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    fn execute(&self, future: F) {
        let activity = self.0.start();
        tokio::spawn(async move {
            let _activity = activity;
            future.await;
        });
    }
}

impl Drop for RequestActivity {
    fn drop(&mut self) {
        self.0.change(|state| match state {
            Usage::Active(1) => Usage::Idle(Instant::now()),
            Usage::Active(n) => Usage::Active(n - 1),
            _ => state,
        });
    }
}

impl RequestActivity {
    fn track(self: &Arc<Self>, body: Body) -> Body {
        if body.is_end_stream() {
            return body;
        }
        Body::new(TrackedBody {
            body,
            activity: Some(self.clone()),
        })
    }
}

/// Keep both upload and response streams active until EOF, error or cancellation.
/// Poll the original body directly to preserve trailers, backpressure and size hints.
struct TrackedBody {
    body: Body,
    activity: Option<Arc<RequestActivity>>,
}

impl HttpBody for TrackedBody {
    type Data = Bytes;
    type Error = axum::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        let frame = Pin::new(&mut self.body).poll_frame(cx);
        if matches!(frame, Poll::Ready(None | Some(Err(_)))) || self.body.is_end_stream() {
            self.activity.take();
        }
        frame
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }
    fn size_hint(&self) -> SizeHint {
        self.body.size_hint()
    }
}

/// Hyper hands the transport to the application on an HTTP/1 upgrade.
/// Keep its connection slot until the upgraded socket closes as well.
struct HttpSocket {
    stream: TcpStream,
    connection: Connection,
}

impl HttpSocket {
    fn written(&self, result: Poll<io::Result<usize>>) -> Poll<io::Result<usize>> {
        let activity = &self.connection.activity;
        // Hyper can still be flushing the final HTTP/1 body bytes after the
        // producer reaches EOF. Progress on those bytes restarts the idle timer.
        // HTTP/2 PING acknowledgements do not represent active streams.
        if matches!(result, Poll::Ready(Ok(n)) if n > 0)
            && activity.http1.load(Ordering::Relaxed)
            && matches!(*activity.usage.borrow(), Usage::Idle(_))
        {
            activity.usage.send_if_modified(|state| {
                if let Usage::Idle(since) = state {
                    *since = Instant::now();
                    return true;
                }
                false
            });
        }
        result
    }
}

impl AsyncRead for HttpSocket {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_read(cx, buf)
    }
}

impl AsyncWrite for HttpSocket {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let result = Pin::new(&mut self.stream).poll_write(cx, buf);
        self.written(result)
    }
    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        let result = Pin::new(&mut self.stream).poll_write_vectored(cx, bufs);
        self.written(result)
    }
    fn is_write_vectored(&self) -> bool {
        self.stream.is_write_vectored()
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

async fn wait_idle(usage: &mut watch::Receiver<Usage>, interval: Duration) {
    loop {
        let current = *usage.borrow_and_update();
        if let Usage::Idle(since) = current {
            tokio::select! {
                biased;
                changed = usage.changed() => if changed.is_err() { return; },
                () = tokio::time::sleep_until(since + interval) => return,
            }
        } else if usage.changed().await.is_err() {
            return;
        }
    }
}

async fn serve_connection(
    stream: TcpStream,
    peer: SocketAddr,
    app: Router,
    admitted: Connection,
    shutdown: watch::Receiver<bool>,
) {
    let activity = admitted.activity.clone();
    let mut usage = activity.usage.subscribe();
    let io = TokioIo::new(HttpSocket {
        stream,
        connection: admitted,
    });
    let metrics = activity.metrics.clone();
    let builder = Builder::new(Http2Executor(activity.clone()));
    let service = service_fn(move |mut req: Request<Incoming>| {
        let guard = activity.start();
        req.extensions_mut().insert(ConnectInfo(peer));
        let http1 = matches!(req.version(), Version::HTTP_10 | Version::HTTP_11);
        if http1 {
            activity.http1.store(true, Ordering::Relaxed);
        }
        let connect = req.method() == Method::CONNECT;
        let reply = app
            .clone()
            .call(req.map(|body| guard.track(Body::new(body))));
        async move {
            let response = reply.await?;
            if http1
                && (response.status() == StatusCode::SWITCHING_PROTOCOLS
                    || (connect && response.status().is_success()))
            {
                guard.0.change(|_| Usage::Upgraded);
            }
            Ok::<_, Infallible>(response.map(|body| guard.track(body)))
        }
    });
    let connection = builder.serve_connection_with_upgrades(io, service);
    tokio::pin!(connection);
    let result = tokio::select! {
        biased;
        result = &mut connection => result,
        () = crate::wait_for_shutdown(shutdown) => {
            connection.as_mut().graceful_shutdown();
            connection.await
        }
        () = wait_idle(&mut usage, KEEP_ALIVE_IDLE) => {
            metrics.update(|s| s.idle_closed_total += 1);
            connection.as_mut().graceful_shutdown();
            // Let Hyper flush queued bytes / GOAWAY. A silent peer must not
            // retain a slot indefinitely. Streams admitted at the boundary drain.
            tokio::select! {
                result = &mut connection => result,
                () = async {
                    let grace = Duration::from_secs(5);
                    tokio::time::sleep(grace).await;
                    wait_idle(&mut usage, grace).await;
                } => return,
            }
        }
    };
    if let Err(error) = result {
        tracing::trace!(%peer, %error, "HTTP connection closed");
    }
}

pub async fn serve(
    listener: TcpListener,
    app: Router,
    limit: usize,
    metrics: Arc<MetricsRegistry>,
    shutdown: watch::Receiver<bool>,
) {
    let slots = Arc::new(Semaphore::new(limit));
    metrics.http_connections.update(|s| s.limit = limit);
    let mut tasks = JoinSet::new();
    let mut backoff = AcceptBackoff::default();
    let stop = crate::wait_for_shutdown(shutdown.clone());
    tokio::pin!(stop);
    loop {
        tokio::select! {
            biased;
            () = &mut stop => break,
            Some(result) = tasks.join_next(), if !tasks.is_empty() => {
                if let Err(error) = result { tracing::warn!(%error, "HTTP connection task failed"); }
            }
            accepted = async {
                let slot = slots.clone().acquire_owned().await.expect("HTTP connection semaphore remains open");
                backoff.accept(&listener).await.map(|(stream, peer)| (stream, peer, slot))
            } => match accepted {
                Ok((stream, peer, slot)) => {
                    backoff.reset();
                    let activity = Connection::new(metrics.http_connections.clone(), slot);
                    tasks.spawn(serve_connection(stream, peer, app.clone(), activity, shutdown.clone()));
                }
                Err(error) => {
                    let op = ListenerOperation::HttpAccept;
                    backoff.retry(op, &error, metrics.listener_error(op, &error));
                }
            },
        }
    }
    drop(listener);
    while tasks.join_next().await.is_some() {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn silent_response_and_overlapping_requests_keep_the_connection_active() {
        let metrics = Arc::new(HttpConnectionMetrics::default());
        let slots = Arc::new(Semaphore::new(1));
        let conn = Connection::new(metrics.clone(), slots.clone().try_acquire_owned().unwrap());
        let activity = conn.activity.clone();
        let mut usage = activity.usage.subscribe();
        let first = activity.start();
        let other = activity.start();
        let body = first.track(Body::from_stream(futures_util::stream::pending::<
            Result<Bytes, Infallible>,
        >()));
        drop(first);
        drop(other);
        assert_eq!(metrics.snapshot().active, 1);
        assert!(
            tokio::time::timeout(KEEP_ALIVE_IDLE * 2, wait_idle(&mut usage, KEEP_ALIVE_IDLE))
                .await
                .is_err()
        );
        drop(body);
        assert_eq!(metrics.snapshot().idle, 1);
        let start = Instant::now();
        wait_idle(&mut usage, KEEP_ALIVE_IDLE).await;
        assert!(start.elapsed() >= KEEP_ALIVE_IDLE);
        activity.change(|_| Usage::Upgraded);
        assert_eq!(metrics.snapshot().upgraded, 1);
        assert_eq!(slots.available_permits(), 0);
        assert!(
            tokio::time::timeout(KEEP_ALIVE_IDLE * 2, wait_idle(&mut usage, KEEP_ALIVE_IDLE))
                .await
                .is_err()
        );
        drop(conn);
        drop(activity.start()); // An outliving handler cannot retain or recreate a socket slot.
        assert_eq!(slots.available_permits(), 1);
        assert_eq!(metrics.snapshot().upgraded, 0);
    }

    #[test]
    fn budget_preserves_shared_fd_headroom_on_small_and_large_hosts() {
        assert_eq!(connection_budget(1024, 8192), 512);
        assert_eq!(connection_budget(65_536, 8192), 8192);
        assert_eq!(connection_budget(65_536, 64), 64);
    }
}
