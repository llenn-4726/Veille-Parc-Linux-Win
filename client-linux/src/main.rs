use network_interface::{NetworkInterface, NetworkInterfaceConfig};
use serde::Serialize;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::cell::RefCell;
use std::rc::Rc;
use std::time::{Duration, SystemTime};
use sysinfo::{Disks, System};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiskInfo { name: String, mount_point: String, total_bytes: u64, used_bytes: u64, percent: u8 }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NetworkInfo { connected: bool, interfaces: Vec<NetworkAddress> }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NetworkAddress { name: String, ip: String, netmask: String, mac: String }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalMetrics {
    host_name: String, os_name: String, cpu_percent: u8, cpu_count: usize,
    ram_total_bytes: u64, ram_used_bytes: u64, ram_percent: u8,
    uptime_seconds: u64, disks: Vec<DiskInfo>, network: NetworkInfo,
    /// Lets the console flag clients that need an update.
    agent_kind: &'static str, agent_version: &'static str,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report { device_id: String, metrics: LocalMetrics }
struct Config { server_ip: String, token: String, port: u16 }

/// French when the desktop session is in French (LANGUAGE/LC_ALL/LC_MESSAGES/LANG), English otherwise.
fn is_french()->bool{
    ["LANGUAGE","LC_ALL","LC_MESSAGES","LANG"].iter()
        .find_map(|name|std::env::var(name).ok().filter(|value|!value.is_empty()))
        .is_some_and(|value|value.to_lowercase().starts_with("fr"))
}
fn tr(en:&str,fr:&str)->String{ if is_french(){fr.to_owned()}else{en.to_owned()} }
fn percent(used: u64, total: u64) -> u8 {
    if total == 0 { 0 } else { ((used as f64 / total as f64) * 100.0).round().clamp(0.0, 100.0) as u8 }
}
fn collect(system: &mut System) -> LocalMetrics {
    system.refresh_cpu_usage(); system.refresh_memory();
    let ram_total_bytes = system.total_memory(); let ram_used_bytes = system.used_memory();
    let disks = Disks::new_with_refreshed_list().iter().map(|disk| {
        let total_bytes = disk.total_space(); let used_bytes = total_bytes.saturating_sub(disk.available_space());
        DiskInfo { name: disk.name().to_string_lossy().into_owned(), mount_point: disk.mount_point().to_string_lossy().into_owned(), total_bytes, used_bytes, percent: percent(used_bytes,total_bytes) }
    }).collect();
    let interfaces = NetworkInterface::show().unwrap_or_default().into_iter().filter(|interface| !interface.internal).flat_map(|interface| {
        let mac = interface.mac_addr.unwrap_or_else(|| "Indisponible".into());
        interface.addr.into_iter().filter_map(move |addr| {
            let ip = addr.ip(); if ip.is_loopback() || ip.is_unspecified() { return None; }
            Some(NetworkAddress { name: interface.name.clone(), ip: ip.to_string(), netmask: addr.netmask().map(|mask|mask.to_string()).unwrap_or_else(||"Indisponible".into()), mac: mac.clone() })
        })
    }).collect::<Vec<_>>();
    let connected = default_net::get_default_interface().map(|interface| interface.is_up() && interface.gateway.is_some()).unwrap_or(false);
    LocalMetrics {
        host_name: System::host_name().unwrap_or_else(||"PC Linux".into()),
        os_name: System::long_os_version().or_else(System::name).unwrap_or_else(||"Linux".into()),
        cpu_percent: system.global_cpu_usage().round().clamp(0.0,100.0) as u8, cpu_count: system.cpus().len(),
        ram_total_bytes, ram_used_bytes, ram_percent: percent(ram_used_bytes,ram_total_bytes), uptime_seconds: System::uptime(), disks,
        network: NetworkInfo { connected, interfaces },
        agent_kind: "linux", agent_version: env!("CARGO_PKG_VERSION"),
    }
}
fn install_executable()->Result<PathBuf,String>{
    let home=std::env::var_os("HOME").ok_or("Dossier personnel introuvable")?;
    let bin=PathBuf::from(home).join(".local/bin"); std::fs::create_dir_all(&bin).map_err(|e|e.to_string())?;
    let target=bin.join("veille-parc-client");
    let current=std::env::current_exe().map_err(|e|e.to_string())?;
    let same_file=std::fs::canonicalize(&current).ok().zip(std::fs::canonicalize(&target).ok()).is_some_and(|(a,b)|a==b);
    if !same_file {
        // Copie puis renommage : écraser directement un binaire en cours d'exécution
        // (l'agent en arrière-plan) échoue sous Linux avec « Text file busy ».
        let staging=bin.join(".veille-parc-client.new");
        std::fs::copy(&current,&staging).map_err(|e|e.to_string())?;
        #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; std::fs::set_permissions(&staging,std::fs::Permissions::from_mode(0o755)).map_err(|e|e.to_string())?; }
        std::fs::rename(&staging,&target).map_err(|e|{let _=std::fs::remove_file(&staging);e.to_string()})?;
    }
    Ok(target)
}
fn write_private(path:&PathBuf,contents:&str)->std::io::Result<()>{
    let mut options=std::fs::OpenOptions::new(); options.create(true).truncate(true).write(true);
    #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; options.mode(0o600); }
    let mut file=options.open(path)?;
    #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; file.set_permissions(std::fs::Permissions::from_mode(0o600))?; }
    file.write_all(contents.as_bytes())
}
fn random_hex(bytes:usize)->String{
    let mut buffer=vec![0u8;bytes];
    if std::fs::File::open("/dev/urandom").and_then(|mut file|file.read_exact(&mut buffer)).is_err(){
        // Repli improbable : horloge + PID, suffisant pour distinguer deux postes.
        let seed=SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d|d.as_nanos()).unwrap_or(0)^(std::process::id() as u128);
        for (index,byte) in buffer.iter_mut().enumerate(){*byte=(seed>>((index%16)*8)) as u8;}
    }
    buffer.iter().map(|byte|format!("{byte:02x}")).collect()
}
/// Identifiant stable du poste. Le nom d'hôte seul ne suffit pas : les salles clonées
/// ont souvent plusieurs PC du même nom, qui se remplaçaient alors dans le tableau de bord.
/// Un nouvel identifiant est créé si le nom d'hôte change (image disque clonée puis renommée).
fn device_id(dir:&std::path::Path)->String{
    let host=System::host_name().unwrap_or_else(||"linux-client".into());
    let path=dir.join(".veille-parc-device-id");
    let label=|id:&str|{let host:String=host.chars().filter(|c|!c.is_whitespace()).take(100).collect();format!("{host}-{}",&id[..8])};
    if let Some((id,saved_host))=std::fs::read_to_string(&path).ok().and_then(|text|text.trim().split_once(' ').map(|(a,b)|(a.to_owned(),b.to_owned()))){
        if saved_host==host && id.len()==32 && id.chars().all(|c|c.is_ascii_hexdigit()) { return label(&id); }
    }
    let id=random_hex(16);
    if let Err(error)=write_private(&path,&format!("{id} {host}\n")){eprintln!("Identifiant du poste non enregistré : {error}");}
    label(&id)
}
fn load_config(path:&PathBuf) -> Result<Config,String> {
    let contents=std::fs::read_to_string(path).map_err(|e|e.to_string())?;
    let mut ip=String::new(); let mut token=String::new(); let mut port=38741;
    for line in contents.lines().map(str::trim).filter(|line|!line.is_empty()&&!line.starts_with('#')) {
        if let Some((key,value))=line.split_once('=') { match key.trim() { "server_ip"=>ip=value.trim().to_owned(),"token"=>token=value.trim().to_owned(),"port"=>port=value.trim().parse().map_err(|_|"Port invalide".to_owned())?,_=>{} } }
    }
    validate_config(Config{server_ip:ip,token,port})
}
fn validate_config(config:Config)->Result<Config,String>{
    config.server_ip.parse::<std::net::Ipv4Addr>().map_err(|_|tr("Enter the local IPv4 address of the admin computer.","Entre l’adresse IPv4 locale de l’ordinateur admin."))?;
    if config.token.trim().len()<16{return Err(tr("The pairing code looks incomplete.","Le code d’association semble incomplet."))}
    if config.port==0{return Err(tr("The port must be between 1 and 65535.","Le port doit être compris entre 1 et 65535."))}
    Ok(config)
}
fn configure_gui(path:&PathBuf)->Result<Config,String>{
    gtk::init().map_err(|_|tr("Cannot open the GTK graphical interface.","Impossible d’ouvrir l’interface graphique GTK."))?;
    use gtk::prelude::*;
    let previous=load_config(path).ok();
    let port=previous.as_ref().map(|config|config.port).unwrap_or(38741);
    let window=gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_title(&tr("Configure Veille-Parc Client","Configurer Veille-Parc Client")); window.set_default_size(480,300); window.set_position(gtk::WindowPosition::Center);
    let outer=gtk::Box::new(gtk::Orientation::Vertical,12); outer.set_margin_top(24); outer.set_margin_bottom(24); outer.set_margin_start(26); outer.set_margin_end(26);
    let title=gtk::Label::new(None); title.set_markup(&format!("<span size='large' weight='bold'>{}</span>",tr("Pair this computer with Veille-Parc","Associer cet ordinateur à Veille-Parc"))); title.set_xalign(0.0); outer.pack_start(&title,false,false,0);
    let help=gtk::Label::new(Some(&tr("Enter the IPv4 address of the admin PC and the code shown in its Veille-Parc window.","Saisis l’adresse IPv4 du PC admin et le code affiché dans sa fenêtre Veille-Parc."))); help.set_line_wrap(true); help.set_xalign(0.0); outer.pack_start(&help,false,false,0);
    let grid=gtk::Grid::new(); grid.set_row_spacing(10); grid.set_column_spacing(12);
    let ip_label=gtk::Label::new(Some(&tr("Admin IP address","Adresse IP admin"))); ip_label.set_xalign(0.0); let ip_entry=gtk::Entry::new(); ip_entry.set_placeholder_text(Some(&tr("e.g. 192.168.10.91","ex. 192.168.10.91")));
    let token_label=gtk::Label::new(Some(&tr("Pairing code","Code d’association"))); token_label.set_xalign(0.0); let token_entry=gtk::Entry::new(); token_entry.set_visibility(false); token_entry.set_placeholder_text(Some(&tr("Code shown on the admin PC","Code affiché sur le PC admin")));
    if let Some(config)=previous { ip_entry.set_text(&config.server_ip); token_entry.set_text(&config.token); }
    grid.attach(&ip_label,0,0,1,1); grid.attach(&ip_entry,1,0,1,1); grid.attach(&token_label,0,1,1,1); grid.attach(&token_entry,1,1,1,1); outer.pack_start(&grid,false,false,0);
    let status=gtk::Label::new(Some(&tr(&format!("TCP port {port} must be allowed between the two PCs."),&format!("Le port TCP {port} doit être autorisé entre les deux PC.")))); status.set_xalign(0.0); status.set_line_wrap(true); outer.pack_start(&status,false,false,0);
    let buttons=gtk::Box::new(gtk::Orientation::Horizontal,8); buttons.set_halign(gtk::Align::End);
    let cancel=gtk::Button::with_label(&tr("Cancel","Annuler")); let save=gtk::Button::with_label(&tr("Save and start","Enregistrer et démarrer")); buttons.pack_start(&cancel,false,false,0); buttons.pack_start(&save,false,false,0); outer.pack_start(&buttons,false,false,0);
    window.add(&outer); let result:Rc<RefCell<Option<Config>>>=Rc::new(RefCell::new(None));
    {let result=result.clone();let ip=ip_entry.clone();let token=token_entry.clone();let status=status.clone();save.connect_clicked(move |_|{
      match validate_config(Config{server_ip:ip.text().trim().to_string(),token:token.text().trim().to_string(),port}){
        Ok(config)=>{*result.borrow_mut()=Some(config);status.set_text(&tr("Configuration saved. Starting the client…","Configuration enregistrée. Démarrage du client…"));gtk::main_quit();},
        Err(error)=>status.set_text(&error),
      }
    });}
    cancel.connect_clicked(|_|gtk::main_quit()); window.connect_delete_event(|_,_|{gtk::main_quit();gtk::glib::Propagation::Proceed}); window.show_all(); gtk::main();
    let saved=result.borrow_mut().take();
    saved.ok_or_else(||tr("Configuration cancelled.","Configuration annulée."))
}
fn send_report(ip:&str,port:u16,token:&str,report:&Report)->Result<(),String>{
    let address=format!("{ip}:{port}").to_socket_addrs().map_err(|e|e.to_string())?.next().ok_or("Adresse serveur invalide")?;
    let mut stream=TcpStream::connect_timeout(&address,Duration::from_secs(3)).map_err(|e|e.to_string())?;
    stream.set_read_timeout(Some(Duration::from_secs(3))).ok(); stream.set_write_timeout(Some(Duration::from_secs(3))).ok();
    let body=serde_json::to_vec(report).map_err(|e|e.to_string())?;
    write!(stream,"POST /api/report HTTP/1.1\r\nHost: {address}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).map_err(|e|e.to_string())?;
    stream.write_all(&body).map_err(|e|e.to_string())?;
    let mut response=String::new(); stream.read_to_string(&mut response).map_err(|e|e.to_string())?;
    if response.starts_with("HTTP/1.1 200")||response.starts_with("HTTP/1.0 200"){Ok(())}else{Err(response.lines().next().unwrap_or("Erreur serveur").into())}
}
fn install_autostart(executable:&PathBuf)->Result<(),String>{
    let home=std::env::var_os("HOME").ok_or("Dossier personnel introuvable")?;
    let dir=PathBuf::from(home).join(".config/autostart");
    std::fs::create_dir_all(&dir).map_err(|e|e.to_string())?;
    let path=executable.to_string_lossy().replace('\\',"\\\\").replace('"',"\\\"").replace('%',"%%");
    let entry=format!("[Desktop Entry]\nType=Application\nName=Veille-Parc Client\nComment=Envoi des mesures système à Veille-Parc\nExec=\"{path}\" --background\nTerminal=false\nX-GNOME-Autostart-enabled=true\n");
    std::fs::write(dir.join("veille-parc-client.desktop"),entry).map_err(|e|e.to_string())
}
fn start_background(executable:&PathBuf)->Result<(),String>{
    std::process::Command::new(executable).arg("--background").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().map(|_|()).map_err(|e|e.to_string())
}
fn modified(path:&PathBuf)->Option<SystemTime>{std::fs::metadata(path).and_then(|meta|meta.modified()).ok()}
/// Verrou d'instance unique : relancer le client (démarrage de session + lancement manuel,
/// ou reconfiguration) ne doit pas créer un second agent qui enverrait des rapports en double.
/// Le verrou est libéré automatiquement par le noyau quand le processus se termine.
fn acquire_agent_lock(dir:&std::path::Path)->Option<std::fs::File>{
    let file=std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join(".veille-parc-client.lock")).ok()?;
    file.try_lock().ok().map(|_|file)
}
fn run_agent(config_path:PathBuf,config:Config){
    let Some(_lock)=acquire_agent_lock(config_path.parent().unwrap()) else { println!("Un agent Veille-Parc est déjà actif sur cette session."); return; };
    let mut config=config;
    let mut config_time=modified(&config_path);
    let mut system=System::new_all(); std::thread::sleep(Duration::from_millis(250));
    let device_id=device_id(config_path.parent().unwrap());
    let server_addr:Option<SocketAddr>=format!("{}:{}",config.server_ip,config.port).to_socket_addrs().ok().and_then(|mut values|values.next());
    if server_addr.is_none(){eprintln!("Adresse admin invalide");std::process::exit(2)}
    println!("Client Veille-Parc actif pour {} → {}:{}",device_id,config.server_ip,config.port);
    loop {
        // Recharge la configuration si `--configure` l'a modifiée, sans redémarrer l'agent.
        let current_time=modified(&config_path);
        if current_time!=config_time {
            config_time=current_time;
            match load_config(&config_path){Ok(updated)=>{println!("Configuration rechargée → {}:{}",updated.server_ip,updated.port);config=updated;},Err(error)=>eprintln!("Nouvelle configuration ignorée : {error}")}
        }
        let report=Report{device_id:device_id.clone(),metrics:collect(&mut system)};
        match send_report(&config.server_ip,config.port,&config.token,&report){Ok(())=>println!("Mesures envoyées · CPU {}% · RAM {}%",report.metrics.cpu_percent,report.metrics.ram_percent),Err(error)=>eprintln!("Admin injoignable ({error}); nouvel essai dans 5 s")}
        std::thread::sleep(Duration::from_secs(5));
    }
}
fn main(){
    let args:Vec<String>=std::env::args().collect();
    let executable=install_executable().unwrap_or_else(|error|{eprintln!("Impossible d’installer le client : {error}");std::process::exit(2)});
    let config_path=executable.parent().unwrap().join("client.conf");
    let ready_marker=executable.parent().unwrap().join(".veille-parc-client-ready");
    if args.iter().any(|arg|arg=="--background") {
        let config=load_config(&config_path).unwrap_or_else(|error|{eprintln!("Configuration invalide : {error}");std::process::exit(2)});
        // Les installations antérieures écrivaient client.conf (qui contient le code) en lecture pour tous.
        #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; let _=std::fs::set_permissions(&config_path,std::fs::Permissions::from_mode(0o600)); }
        run_agent(config_path,config); return;
    }
    if args.iter().any(|arg|arg=="--configure")||!ready_marker.exists(){
        let config=configure_gui(&config_path).unwrap_or_else(|error|{eprintln!("Configuration annulée : {error}");std::process::exit(2)});
        let contents=format!("server_ip={}\ntoken={}\nport={}\n",config.server_ip,config.token,config.port);
        if let Err(error)=write_private(&config_path,&contents).and_then(|_|std::fs::write(&ready_marker,"ok")){eprintln!("Impossible d’enregistrer la configuration : {error}");std::process::exit(2)}
        if let Err(error)=install_autostart(&executable){eprintln!("Configuration enregistrée, mais démarrage automatique indisponible : {error}");}
        if let Err(error)=start_background(&executable){eprintln!("Configuration enregistrée, mais démarrage du client impossible : {error}");std::process::exit(2)}
        return;
    }
    if let Err(error)=start_background(&executable){eprintln!("Démarrage du client impossible : {error}");std::process::exit(2)}
}
