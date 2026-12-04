#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use network_interface::{NetworkInterface, NetworkInterfaceConfig};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use sysinfo::{Disks, System};
use tauri::Manager;

static SYSTEM: OnceLock<Mutex<System>> = OnceLock::new();

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiskInfo { name: String, mount_point: String, total_bytes: u64, used_bytes: u64, percent: u8 }

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NetworkInfo { connected: bool, interfaces: Vec<NetworkAddress> }

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NetworkAddress { name: String, ip: String, netmask: String, mac: String }

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocalMetrics {
    host_name: String, os_name: String, cpu_percent: u8, cpu_count: usize,
    ram_total_bytes: u64, ram_used_bytes: u64, ram_percent: u8,
    uptime_seconds: u64, disks: Vec<DiskInfo>, network: NetworkInfo,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientReport { device_id: String, metrics: LocalMetrics }

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ClientSnapshot { device_id: String, metrics: LocalMetrics, last_seen: u64, online: bool }

struct AdminState { token: String, clients: Arc<Mutex<HashMap<String, (LocalMetrics, u64)>>> }

fn percent(used: u64, total: u64) -> u8 {
    if total == 0 { 0 } else { ((used as f64 / total as f64) * 100.0).round().clamp(0.0, 100.0) as u8 }
}

fn collect_metrics() -> LocalMetrics {
    let system = SYSTEM.get_or_init(|| {
        let system = System::new_all();
        std::thread::sleep(std::time::Duration::from_millis(250));
        Mutex::new(system)
    });
    let mut system = system.lock().expect("Verrou système indisponible");
    system.refresh_cpu_usage();
    system.refresh_memory();
    let ram_total_bytes = system.total_memory();
    let ram_used_bytes = system.used_memory();
    let cpu_percent = system.global_cpu_usage().round().clamp(0.0, 100.0) as u8;
    let disks = Disks::new_with_refreshed_list().iter().map(|disk| {
        let total_bytes = disk.total_space();
        let used_bytes = total_bytes.saturating_sub(disk.available_space());
        DiskInfo { name: disk.name().to_string_lossy().into_owned(), mount_point: disk.mount_point().to_string_lossy().into_owned(), total_bytes, used_bytes, percent: percent(used_bytes, total_bytes) }
    }).collect();
    let interfaces = NetworkInterface::show().unwrap_or_default().into_iter()
        .filter(|interface| !interface.internal)
        .flat_map(|interface| {
            let mac = interface.mac_addr.unwrap_or_else(|| "Indisponible".into());
            interface.addr.into_iter().filter_map(move |addr| {
                let ip = addr.ip();
                if ip.is_loopback() || ip.is_unspecified() { return None; }
                Some(NetworkAddress { name: interface.name.clone(), ip: ip.to_string(), netmask: addr.netmask().map(|mask| mask.to_string()).unwrap_or_else(|| "Indisponible".into()), mac: mac.clone() })
            })
        }).collect::<Vec<_>>();
    let connected = default_net::get_default_interface().map(|interface| interface.is_up() && interface.gateway.is_some()).unwrap_or(false);
    LocalMetrics {
        host_name: System::host_name().unwrap_or_else(|| "Mon ordinateur".into()),
        os_name: System::long_os_version().or_else(System::name).unwrap_or_else(|| "Système inconnu".into()),
        cpu_percent, cpu_count: system.cpus().len(), ram_total_bytes, ram_used_bytes,
        ram_percent: percent(ram_used_bytes, ram_total_bytes), uptime_seconds: System::uptime(), disks,
        network: NetworkInfo { connected, interfaces },
    }
}

#[tauri::command]
fn get_local_metrics() -> LocalMetrics { collect_metrics() }

#[tauri::command]
fn get_clients(state: tauri::State<'_, AdminState>) -> Vec<ClientSnapshot> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    state.clients.lock().map(|clients| clients.iter().map(|(id, (metrics, seen))| ClientSnapshot {
        device_id: id.clone(), metrics: metrics.clone(), last_seen: *seen, online: now.saturating_sub(*seen) <= 15,
    }).collect()).unwrap_or_default()
}

#[tauri::command]
fn get_pairing_token(state: tauri::State<'_, AdminState>) -> String { state.token.clone() }

fn start_receiver(token: String, clients: Arc<Mutex<HashMap<String, (LocalMetrics, u64)>>>) {
    std::thread::spawn(move || {
        let server = match tiny_http::Server::http("0.0.0.0:38741") {
            Ok(server) => server,
            Err(error) => { eprintln!("Serveur clients Veille-Parc indisponible : {error}"); return; }
        };
        for mut request in server.incoming_requests() {
            if request.method() != &tiny_http::Method::Post || request.url() != "/api/report" {
                let _ = request.respond(tiny_http::Response::from_string("Not found").with_status_code(404));
                continue;
            }
            let expected = format!("Bearer {token}");
            let authorized = request.headers().iter().any(|header| header.field.equiv("Authorization") && header.value.as_str() == expected);
            if !authorized { let _ = request.respond(tiny_http::Response::from_string("Unauthorized").with_status_code(401)); continue; }
            let mut body = String::new();
            let result = request.as_reader().read_to_string(&mut body);
            let response = match result.ok().and_then(|_| serde_json::from_str::<ClientReport>(&body).ok()) {
                Some(report) if !report.device_id.trim().is_empty() => {
                    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
                    if let Ok(mut map) = clients.lock() { map.insert(report.device_id, (report.metrics, now)); }
                    tiny_http::Response::from_string("ok")
                }
                _ => tiny_http::Response::from_string("Invalid report").with_status_code(400),
            };
            let _ = request.respond(response);
        }
    });
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            std::fs::create_dir_all(&config_dir)?;
            let token_path = config_dir.join("client-token.txt");
            let token = if token_path.exists() { std::fs::read_to_string(&token_path)?.trim().to_owned() }
                else { let value = uuid::Uuid::new_v4().simple().to_string(); std::fs::write(&token_path, &value)?; value };
            let clients = Arc::new(Mutex::new(HashMap::new()));
            start_receiver(token.clone(), clients.clone());
            app.manage(AdminState { token, clients });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_local_metrics, get_clients, get_pairing_token])
        .run(tauri::generate_context!())
        .expect("Impossible de démarrer Veille-Parc");
}
