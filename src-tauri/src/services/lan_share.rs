use qrcode::render::svg;
use qrcode::QrCode;
use serde::Serialize;
use std::fs::File;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const SESSION_TTL_SECS: u64 = 300;
const CHUNK_SIZE: usize = 65_536;

static ACTIVE_SESSION: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);
static TOKEN_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanShareSession {
    pub url: String,
    pub qr_svg: String,
    pub file_count: usize,
    pub primary_name: String,
    pub expires_in_secs: u64,
}

#[derive(Clone)]
struct SharedFileEntry {
    path: PathBuf,
    file_name: String,
    size_bytes: u64,
}

fn generate_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos() as u64;
    let seq = TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id() as u64;
    let mixed = nanos
        .wrapping_mul(0x9E37_79B9_7F4A_7C15)
        ^ seq.rotate_left(17)
        ^ pid.rotate_left(31);
    format!("{mixed:016x}")
}

/// Discovers the local LAN IPv4 address using a non-transmitting UDP route probe.
pub fn detect_lan_ipv4() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_unspecified() => Some(v4),
        _ => None,
    }
}

pub fn render_qr_svg(url: &str) -> Result<String, String> {
    let code = QrCode::new(url.as_bytes()).map_err(|e| format!("Failed to encode QR: {e}"))?;
    let svg = code
        .render::<svg::Color>()
        .min_dimensions(160, 160)
        .dark_color(svg::Color("#0f172a"))
        .light_color(svg::Color("#ffffff"))
        .quiet_zone(true)
        .build();
    Ok(svg)
}

fn html_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn safe_header_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| match c {
            '"' | '\\' | ';' => '_',
            _ => c,
        })
        .collect();
    if cleaned.trim().is_empty() {
        "file.bin".to_string()
    } else {
        cleaned
    }
}

fn format_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else if bytes < 1024 * 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    }
}

fn stream_file_response(mut stream: TcpStream, entry: &SharedFileEntry) {
    let mut file = match File::open(&entry.path) {
        Ok(f) => f,
        Err(_) => {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nNot Found");
            return;
        }
    };
    let size = file.metadata().map(|m| m.len()).unwrap_or(entry.size_bytes);
    let safe_name = safe_header_filename(&entry.file_name);
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=\"{safe_name}\"\r\nContent-Length: {size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(header.as_bytes()).is_err() {
        return;
    }

    let mut buf = [0u8; CHUNK_SIZE];
    loop {
        match file.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if stream.write_all(&buf[..n]).is_err() {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let _ = stream.flush();
}

fn send_html_index(mut stream: TcpStream, token: &str, entries: &[SharedFileEntry]) {
    let mut items_html = String::new();
    for (idx, entry) in entries.iter().enumerate() {
        let name = html_escape(&entry.file_name);
        let size = format_bytes(entry.size_bytes);
        items_html.push_str(&format!(
            "<a class=\"card\" href=\"/{token}/{idx}\" download=\"{name}\"><span class=\"name\">{name}</span><span class=\"meta\">{size} &middot; Download</span></a>"
        ));
    }

    let body = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>ORBIT Phone Transfer</title><style>body{{margin:0;padding:24px 18px;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;background:#090d16;color:#f8fafc}}h1{{font-size:20px;margin:0 0 6px}}.sub{{font-size:13px;color:#94a3b8;margin:0 0 18px}}.card{{display:flex;flex-direction:column;gap:4px;padding:14px 16px;margin-bottom:10px;border-radius:14px;background:#111827;border:1px solid rgba(56,189,248,.32);color:#f8fafc;text-decoration:none}}.name{{font-weight:700;font-size:15px;word-break:break-word}}.meta{{font-size:12px;color:#38bdf8}}</style></head><body><h1>ORBIT Transfer</h1><p class=\"sub\">Tap any file to download over Wi-Fi</p>{items_html}</body></html>"
    );

    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

fn handle_client(mut stream: TcpStream, token: &str, entries: &[SharedFileEntry]) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(120)));

    let mut req_buf = [0u8; 4096];
    let n = match stream.read(&mut req_buf) {
        Ok(n) if n > 0 => n,
        _ => return,
    };
    let req_text = String::from_utf8_lossy(&req_buf[..n]);
    let first_line = req_text.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if method != "GET" {
        let _ = stream.write_all(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
    }

    let path_only = target.split('?').next().unwrap_or("");
    let root_path = format!("/{token}");
    if path_only == root_path {
        if entries.len() == 1 {
            stream_file_response(stream, &entries[0]);
        } else {
            send_html_index(stream, token, entries);
        }
        return;
    }

    let prefix = format!("{root_path}/");
    if let Some(rest) = path_only.strip_prefix(&prefix) {
        if let Ok(idx) = rest.parse::<usize>() {
            if let Some(entry) = entries.get(idx) {
                stream_file_response(stream, entry);
                return;
            }
        }
    }

    let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nNot Found");
}

pub fn stop_lan_share() {
    if let Ok(mut guard) = ACTIVE_SESSION.lock() {
        if let Some(flag) = guard.take() {
            flag.store(false, Ordering::Relaxed);
        }
    }
}

pub fn start_lan_share(paths: Vec<String>) -> Result<LanShareSession, String> {
    if paths.is_empty() {
        return Err("No files provided to share".to_string());
    }

    let mut entries = Vec::with_capacity(paths.len());
    for raw_path in paths {
        let canonical = crate::services::db::validate_local_safe_path(&raw_path)?;
        if !Path::new(&canonical).is_file() {
            return Err("Only files can be shared via Phone Transfer".to_string());
        }
        let meta = std::fs::metadata(&canonical)
            .map_err(|e| format!("Failed to read file metadata: {e}"))?;
        let file_name = Path::new(&canonical)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "file.bin".to_string());
        entries.push(SharedFileEntry {
            path: canonical,
            file_name,
            size_bytes: meta.len(),
        });
    }

    let lan_ip = detect_lan_ipv4().ok_or_else(|| {
        "Connect to the same Wi-Fi/LAN network to generate a phone transfer link".to_string()
    })?;

    stop_lan_share();

    let listener = TcpListener::bind("0.0.0.0:0")
        .map_err(|e| format!("Failed to start local Wi-Fi transfer server: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to inspect server port: {e}"))?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Failed to configure non-blocking socket: {e}"))?;

    let token = generate_token();
    let url = format!("http://{lan_ip}:{port}/{token}");
    let qr_svg = render_qr_svg(&url)?;
    let primary_name = entries[0].file_name.clone();
    let file_count = entries.len();

    let running = Arc::new(AtomicBool::new(true));
    if let Ok(mut guard) = ACTIVE_SESSION.lock() {
        *guard = Some(running.clone());
    }

    let server_token = token.clone();
    std::thread::Builder::new()
        .name("orbit-lan-share".to_string())
        .spawn(move || {
            let started = Instant::now();
            while running.load(Ordering::Relaxed)
                && started.elapsed() < Duration::from_secs(SESSION_TTL_SECS)
            {
                match listener.accept() {
                    Ok((stream, _peer)) => {
                        let req_entries = entries.clone();
                        let req_token = server_token.clone();
                        std::thread::spawn(move || {
                            handle_client(stream, &req_token, &req_entries);
                        });
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    Err(_) => break,
                }
            }
            running.store(false, Ordering::Relaxed);
        })
        .map_err(|e| format!("Failed to spawn transfer thread: {e}"))?;

    Ok(LanShareSession {
        url,
        qr_svg,
        file_count,
        primary_name,
        expires_in_secs: SESSION_TTL_SECS,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_svg_qr_for_url() {
        let svg = render_qr_svg("http://192.168.1.42:54321/abcdef0123456789")
            .expect("should render SVG QR");
        assert!(svg.contains("<svg"));
        assert!(svg.contains("</svg>"));
    }

    #[test]
    fn rejects_empty_and_unsafe_paths() {
        assert!(start_lan_share(vec![]).is_err());
        assert!(start_lan_share(vec![r"\\server\share\secret.txt".to_string()]).is_err());
        assert!(start_lan_share(vec![r"C:\nonexistent\..\evil.txt".to_string()]).is_err());
    }
}
