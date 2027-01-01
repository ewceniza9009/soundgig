use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

pub const MAX_BACKUP_BYTES: usize = 2 * 1024 * 1024;
const MAX_HEADER_BYTES: usize = 16 * 1024;

#[derive(Clone, Debug, Serialize)]
pub struct SyncServerInfo {
    pub ok: bool,
    pub running: bool,
    pub url: String,
    pub pin: String,
}

#[derive(Default)]
struct SharedData {
    pin: String,
    token: String,
    backup: Option<String>,
    pending: Option<String>,
    pair_attempts: u8,
}

pub struct LocalSyncServer {
    data: Arc<Mutex<SharedData>>,
    running: Arc<AtomicBool>,
    url: Mutex<String>,
}

impl Default for LocalSyncServer {
    fn default() -> Self {
        Self {
            data: Arc::new(Mutex::new(SharedData::default())),
            running: Arc::new(AtomicBool::new(false)),
            url: Mutex::new(String::new()),
        }
    }
}

impl LocalSyncServer {
    pub fn start(&self) -> Result<SyncServerInfo, String> {
        if self.running.load(Ordering::Acquire) {
            return Ok(self.info());
        }
        let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0))
            .map_err(|error| format!("server_bind_failed:{error}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|error| format!("server_config_failed:{error}"))?;
        let port = listener
            .local_addr()
            .map_err(|error| format!("server_address_failed:{error}"))?
            .port();
        let host = local_ipv4().ok_or_else(|| "local_wifi_address_unavailable".to_owned())?;
        let url = format!("http://{host}:{port}");
        let pin = random_pin()?;
        let token = random_token()?;
        {
            let mut data = self.data.lock().map_err(|_| "server_state_poisoned")?;
            data.pin = pin;
            data.token = token;
            data.backup = None;
            data.pending = None;
            data.pair_attempts = 0;
        }
        *self.url.lock().map_err(|_| "server_state_poisoned")? = url;
        self.running.store(true, Ordering::Release);

        let data = Arc::clone(&self.data);
        let running = Arc::clone(&self.running);
        thread::Builder::new()
            .name("soundgig-local-sync".into())
            .spawn(move || {
                while running.load(Ordering::Acquire) {
                    match listener.accept() {
                        Ok((stream, remote)) => {
                            let data = Arc::clone(&data);
                            let running = Arc::clone(&running);
                            let _ = thread::Builder::new()
                                .name("soundgig-sync-peer".into())
                                .spawn(move || handle_peer(stream, remote, data, running));
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(80));
                        }
                        Err(_) => break,
                    }
                }
            })
            .map_err(|error| {
                self.running.store(false, Ordering::Release);
                format!("server_thread_failed:{error}")
            })?;
        Ok(self.info())
    }

    pub fn stop(&self) -> SyncServerInfo {
        self.running.store(false, Ordering::Release);
        if let Ok(mut data) = self.data.lock() {
            *data = SharedData::default();
        }
        if let Ok(mut url) = self.url.lock() {
            url.clear();
        }
        self.info()
    }

    pub fn info(&self) -> SyncServerInfo {
        let running = self.running.load(Ordering::Acquire);
        let pin = self
            .data
            .lock()
            .map(|data| data.pin.clone())
            .unwrap_or_default();
        let url = self.url.lock().map(|url| url.clone()).unwrap_or_default();
        SyncServerInfo {
            ok: true,
            running,
            url: if running { url } else { String::new() },
            pin: if running { pin } else { String::new() },
        }
    }

    pub fn set_backup(&self, backup: String) -> Result<Value, String> {
        validate_backup(&backup)?;
        let mut data = self.data.lock().map_err(|_| "server_state_poisoned")?;
        data.backup = Some(backup);
        Ok(json!({ "ok": true }))
    }

    pub fn take_pending(&self) -> Result<Value, String> {
        let mut data = self.data.lock().map_err(|_| "server_state_poisoned")?;
        Ok(json!({ "ok": true, "backup": data.pending.take() }))
    }
}

pub fn pair_peer(url: String, pin: String) -> Result<Value, String> {
    if pin.len() != 6 || !pin.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("peer_pin_invalid".into());
    }
    let body = request_peer(&url, "POST", "/pair", "X-SG-PIN", &pin, None)?;
    let parsed: Value = serde_json::from_str(&body).map_err(|_| "pair_response_invalid")?;
    let token = parsed
        .get("token")
        .and_then(Value::as_str)
        .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or("pair_response_invalid")?;
    Ok(json!({ "ok": true, "token": token }))
}

pub fn fetch_peer(url: String, token: String) -> Result<Value, String> {
    validate_token(&token)?;
    let body = request_peer(&url, "GET", "/backup", "X-SG-TOKEN", &token, None)?;
    validate_backup(&body)?;
    Ok(json!({ "ok": true, "backup": body }))
}

pub fn send_peer(url: String, token: String, backup: String) -> Result<Value, String> {
    validate_token(&token)?;
    validate_backup(&backup)?;
    request_peer(&url, "POST", "/backup", "X-SG-TOKEN", &token, Some(&backup))?;
    Ok(json!({ "ok": true }))
}

fn validate_backup(backup: &str) -> Result<(), String> {
    if backup.len() > MAX_BACKUP_BYTES {
        return Err("backup_too_large".into());
    }
    let value: Value = serde_json::from_str(backup).map_err(|_| "backup_json_invalid")?;
    if value.get("schema").and_then(Value::as_str) != Some("soundgig-full-gig-backup-v1") {
        return Err("backup_schema_invalid".into());
    }
    if !value.get("data").is_some_and(Value::is_object) {
        return Err("backup_contents_invalid".into());
    }
    Ok(())
}

fn validate_token(token: &str) -> Result<(), String> {
    if token.len() != 64 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("peer_token_invalid".into());
    }
    Ok(())
}

fn handle_peer(
    mut stream: TcpStream,
    remote: SocketAddr,
    data: Arc<Mutex<SharedData>>,
    running: Arc<AtomicBool>,
) {
    if !is_private_ip(remote.ip()) || !running.load(Ordering::Acquire) {
        let _ = respond(&mut stream, 403, "private network required", "text/plain");
        return;
    }
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let Ok(clone) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(clone);
    let mut first = String::new();
    if reader.read_line(&mut first).is_err() || first.len() > 2048 {
        let _ = respond(&mut stream, 400, "bad request", "text/plain");
        return;
    }
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let path = parts
        .next()
        .unwrap_or_default()
        .split('?')
        .next()
        .unwrap_or_default();
    let mut headers = HashMap::new();
    let mut header_bytes = first.len();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).is_err() {
            let _ = respond(&mut stream, 400, "bad headers", "text/plain");
            return;
        }
        header_bytes = header_bytes.saturating_add(line.len());
        if header_bytes > MAX_HEADER_BYTES {
            let _ = respond(&mut stream, 413, "headers too large", "text/plain");
            return;
        }
        if line == "\r\n" || line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_owned());
        }
    }
    let content_length = headers
        .get("content-length")
        .and_then(|length| length.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_BACKUP_BYTES {
        let _ = respond(&mut stream, 413, "payload too large", "text/plain");
        return;
    }
    let mut body = vec![0_u8; content_length];
    if reader.read_exact(&mut body).is_err() {
        let _ = respond(&mut stream, 400, "incomplete body", "text/plain");
        return;
    }

    if method == "POST" && path == "/pair" {
        if let Ok(mut state) = data.lock() {
            state.pair_attempts = state.pair_attempts.saturating_add(1);
            let supplied = headers
                .get("x-sg-pin")
                .map(String::as_str)
                .unwrap_or_default();
            if state.pair_attempts <= 12
                && constant_time_eq(supplied, &state.pin)
                && !state.token.is_empty()
            {
                let token = state.token.clone();
                let _ = respond(
                    &mut stream,
                    200,
                    &json!({ "token": token }).to_string(),
                    "application/json",
                );
                return;
            }
        }
        let _ = respond(&mut stream, 401, "pairing rejected", "text/plain");
        return;
    }

    let supplied_token = headers
        .get("x-sg-token")
        .map(String::as_str)
        .unwrap_or_default();
    let Ok(mut state) = data.lock() else {
        let _ = respond(&mut stream, 500, "server state unavailable", "text/plain");
        return;
    };
    if state.token.is_empty() || !constant_time_eq(supplied_token, &state.token) {
        let _ = respond(&mut stream, 401, "unauthorized", "text/plain");
    } else if method == "GET" && path == "/backup" {
        if let Some(backup) = state.backup.as_ref() {
            let _ = respond(&mut stream, 200, backup, "application/json");
        } else {
            let _ = respond(&mut stream, 404, "no backup available", "text/plain");
        }
    } else if method == "POST" && path == "/backup" {
        match String::from_utf8(body)
            .map_err(|_| "backup_utf8_invalid".to_owned())
            .and_then(|backup| {
                validate_backup(&backup)?;
                Ok(backup)
            }) {
            Ok(backup) => {
                state.pending = Some(backup);
                let _ = respond(&mut stream, 200, "{\"ok\":true}", "application/json");
            }
            Err(_) => {
                let _ = respond(&mut stream, 400, "invalid backup", "text/plain");
            }
        }
    } else {
        let _ = respond(&mut stream, 404, "not found", "text/plain");
    }
}

fn request_peer(
    url: &str,
    method: &str,
    path: &str,
    header_name: &str,
    header_value: &str,
    body: Option<&str>,
) -> Result<String, String> {
    let addr = parse_private_peer_url(url)?;
    if header_value.is_empty() || header_value.len() > 128 {
        return Err("peer_auth_invalid".into());
    }
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(5))
        .map_err(|error| format!("peer_connect_failed:{error}"))?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok();
    stream.set_write_timeout(Some(Duration::from_secs(5))).ok();
    let body = body.unwrap_or_default();
    let content_header = if method == "POST" {
        format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            body.len()
        )
    } else {
        String::new()
    };
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\nHost: {}:{}\r\nConnection: close\r\n{header_name}: {header_value}\r\n{content_header}\r\n{body}",
        addr.ip(),
        addr.port()
    )
    .map_err(|error| format!("peer_request_failed:{error}"))?;
    let mut response = Vec::new();
    stream
        .take((MAX_BACKUP_BYTES + MAX_HEADER_BYTES + 1) as u64)
        .read_to_end(&mut response)
        .map_err(|error| format!("peer_response_failed:{error}"))?;
    if response.len() > MAX_BACKUP_BYTES + MAX_HEADER_BYTES {
        return Err("peer_response_too_large".into());
    }
    let response = String::from_utf8(response).map_err(|_| "peer_response_utf8_invalid")?;
    let (head, body) = response
        .split_once("\r\n\r\n")
        .ok_or("peer_response_invalid")?;
    if !head.starts_with("HTTP/1.1 200 ") {
        return Err(format!(
            "peer_http_error:{}",
            head.lines().next().unwrap_or("unknown")
        ));
    }
    Ok(body.to_owned())
}

fn parse_private_peer_url(url: &str) -> Result<SocketAddr, String> {
    let authority = url
        .strip_prefix("http://")
        .ok_or("peer_url_requires_http")?;
    if authority.contains('/')
        || authority.contains('@')
        || authority.contains('?')
        || authority.contains('#')
    {
        return Err("peer_url_invalid".into());
    }
    let addr = SocketAddr::from_str(authority).map_err(|_| "peer_url_invalid")?;
    if !is_private_ip(addr.ip()) {
        return Err("peer_url_not_local".into());
    }
    Ok(addr)
}

fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        IpAddr::V6(ip) => ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local(),
    }
}

fn constant_time_eq(left: &str, right: &str) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.as_bytes()
        .iter()
        .zip(right.as_bytes())
        .fold(0_u8, |diff, (a, b)| diff | (a ^ b))
        == 0
}

fn random_pin() -> Result<String, String> {
    let mut bytes = [0_u8; 4];
    getrandom::fill(&mut bytes).map_err(|_| "secure_random_unavailable")?;
    let value = u32::from_le_bytes(bytes) % 900_000 + 100_000;
    Ok(value.to_string())
}

fn random_token() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "secure_random_unavailable")?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn local_ipv4() -> Option<Ipv4Addr> {
    ["192.168.1.1:9", "10.0.0.1:9", "172.16.0.1:9"]
        .iter()
        .find_map(|route| {
            let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
            socket.connect(route).ok()?;
            match socket.local_addr().ok()?.ip() {
                IpAddr::V4(ip) if ip.is_private() => Some(ip),
                _ => None,
            }
        })
}

fn respond(
    stream: &mut TcpStream,
    status: u16,
    body: &str,
    content_type: &str,
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        413 => "Payload Too Large",
        _ => "Internal Server Error",
    };
    write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )?;
    stream.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peer_urls_accept_private_ipv4_and_reject_public_or_malformed_urls() {
        assert_eq!(
            parse_private_peer_url("http://192.168.1.4:39812")
                .unwrap()
                .port(),
            39812
        );
        assert!(parse_private_peer_url("http://8.8.8.8:39812").is_err());
        assert!(parse_private_peer_url("https://192.168.1.4:39812").is_err());
        assert!(parse_private_peer_url("http://192.168.1.4:39812/backup").is_err());
        assert!(parse_private_peer_url("http://user@192.168.1.4:39812").is_err());
    }

    #[test]
    fn backup_validation_enforces_schema_contents_and_size() {
        let valid = r#"{"schema":"soundgig-full-gig-backup-v1","data":{},"keyCount":0}"#;
        assert!(validate_backup(valid).is_ok());
        assert_eq!(validate_backup("{}"), Err("backup_schema_invalid".into()));
        assert!(validate_backup(&"x".repeat(MAX_BACKUP_BYTES + 1)).is_err());
    }

    #[test]
    fn peer_credentials_reject_header_injection_and_malformed_tokens() {
        assert!(validate_token(&"a".repeat(64)).is_ok());
        assert!(validate_token("bad\r\nX-Injected: yes").is_err());
        assert!(validate_token(&"g".repeat(64)).is_err());
    }
}
