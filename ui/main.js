import { invoke } from '@tauri-apps/api/core';

const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const expanded = new Set();
let localMetrics = null;
let clients = [];
const bytes = (value) => {
  if (!value) return '0 o';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  const step = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** step).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} ${units[step]}`;
};
const uptime = (seconds) => {
  const days = Math.floor(seconds / 86400), hours = Math.floor((seconds % 86400) / 3600), minutes = Math.floor((seconds % 3600) / 60);
  return `${days ? `${days} j ` : ''}${hours} h ${minutes} min`;
};
const percentBar = (label, value, color) => `<div><div class="metric-label">${label}</div><div class="metric-value">${value}%</div><div class="track"><div class="fill" style="--bar:${color};width:${value}%"></div></div></div>`;

function allDevices() {
  const local = localMetrics ? [{ id: 'local', metrics: localMetrics, online: localMetrics.network.connected, local: true, lastSeen: Math.floor(Date.now()/1000) }] : [];
  return [...local, ...clients.map((client) => ({ ...client, local: false }))];
}
function diskMain(metrics) {
  return metrics.disks.find((disk) => disk.mountPoint === '/') || metrics.disks[0] || { percent: 0, usedBytes: 0, totalBytes: 0, mountPoint: 'Aucun volume détecté' };
}
function deviceCard(device) {
  const { metrics } = device;
  const disk = diskMain(metrics);
  const isExpanded = expanded.has(device.id);
  const stateLabel = device.online ? 'En ligne' : 'Déconnecté';
  const subtitle = device.local ? `${metrics.osName} · ${metrics.cpuCount} cœurs · démarré depuis ${uptime(metrics.uptimeSeconds)}` : `${metrics.osName} · rapport reçu il y a ${Math.max(0, Math.floor(Date.now()/1000)-device.lastSeen)} s`;
  const drives = metrics.disks.length ? metrics.disks.map((volume) => `<div class="detail-volume"><span><b>${escapeHtml(volume.mountPoint || volume.name)}</b><br>${bytes(volume.usedBytes)} utilisés / ${bytes(volume.totalBytes)}</span><span>${bytes(volume.totalBytes-volume.usedBytes)} restants</span></div>`).join('') : '<div class="detail-volume">Aucun volume détecté</div>';
  const network = metrics.network.interfaces.length ? metrics.network.interfaces.map((address) => `<div class="network-item"><b>${escapeHtml(address.name)} · IP</b>${escapeHtml(address.ip)}</div><div class="network-item"><b>MASQUE</b>${escapeHtml(address.netmask)}</div><div class="network-item"><b>ADRESSE MAC</b>${escapeHtml(address.mac)}</div>`).join('') : '<div class="network-item">Aucune interface réseau disponible</div>';
  return `<article class="device-card ${device.online ? '' : 'offline'}">
    <div class="device-card-head" role="button" tabindex="0" data-device="${escapeHtml(device.id)}" aria-expanded="${isExpanded}">
      <div><div class="device-title">${escapeHtml(metrics.hostName)}${device.local ? ' <span class="local-tag">CE PC</span>' : ''}</div><div class="device-subtitle">${escapeHtml(subtitle)}</div></div>
      <div class="device-status ${device.online ? 'on' : 'off'}">${stateLabel}</div>
    </div>
    <div class="metrics">${percentBar('PROCESSEUR',metrics.cpuPercent,'#438be0')}${percentBar('MÉMOIRE RAM',metrics.ramPercent,'#7b68c9')}${percentBar('DISQUE PRINCIPAL',disk.percent,'#e4a33b')}</div>
    <div class="volume-summary">${metrics.disks.length} volume${metrics.disks.length===1?'':'s'} · ${bytes(disk.totalBytes-disk.usedBytes)} libres sur ${escapeHtml(disk.mountPoint || disk.name)}</div>
    ${isExpanded ? `<div class="device-details"><div class="details-title">STOCKAGE</div>${drives}<div class="details-title" style="margin-top:16px">RÉSEAU</div><div class="network-details">${network}</div></div>` : ''}
  </article>`;
}
function alerts() {
  const items = [];
  if (localMetrics && !localMetrics.network.connected) items.push({name:localMetrics.hostName,message:'Le PC admin ne détecte pas de connexion réseau principale.',age:'Maintenant'});
  for (const client of clients) if (!client.online) items.push({name:client.metrics.hostName,message:`Client silencieux depuis ${Math.max(0,Math.floor(Date.now()/1000)-client.lastSeen)} s.`,age:'À vérifier'});
  return items;
}
function renderAlerts(target) {
  const items=alerts();
  target.innerHTML=items.length?items.map((item)=>`<div class="alert-item"><span class="alert-symbol">⚠</span><div><b>${escapeHtml(item.name)}</b><br>${escapeHtml(item.message)}</div><span class="alert-time">${escapeHtml(item.age)}</span></div>`).join(''):'<div class="no-alerts">Aucune alerte. Tous les ordinateurs détectés sont en ligne.</div>';
}
function render() {
  const devices=allDevices(), online=devices.filter((device)=>device.online).length, issueCount=devices.length-online;
  $('#total').textContent=devices.length; $('#online').textContent=online; $('#offline').textContent=issueCount;
  $('#menuDeviceCount').textContent=devices.length; $('#menuAlertCount').textContent=issueCount;
  $('#updated').textContent=`Actualisé à ${new Date().toLocaleTimeString('fr-FR')}`;
  $('#overviewDevices').innerHTML=devices.slice(0,2).map(deviceCard).join('')||'<div class="empty-state">Lecture du PC admin…</div>';
  const query=($('#search')?.value||'').trim().toLocaleLowerCase('fr');
  const visible=devices.filter((device)=>!query||device.metrics.hostName.toLocaleLowerCase('fr').includes(query));
  $('#allDevices').innerHTML=visible.map(deviceCard).join('')||'<div class="empty-state">Aucun ordinateur ne correspond à la recherche.</div>';
  renderAlerts($('#overviewAlerts')); renderAlerts($('#allAlerts'));
  const addresses=(localMetrics?.network.interfaces||[]).filter((entry)=>/^\d{1,3}(\.\d{1,3}){3}$/.test(entry.ip));
  $('#serverAddresses').innerHTML=addresses.length?addresses.map((entry)=>`<span class="address-chip">${escapeHtml(entry.name)} · ${escapeHtml(entry.ip)}</span>`).join(''):'<span class="address-chip">Adresse IPv4 indisponible</span>';
}
async function refreshLocal(){try{localMetrics=await invoke('get_local_metrics');$('#error').hidden=true;render();}catch(error){$('#error').textContent=`Lecture du PC admin impossible : ${error}`;$('#error').hidden=false;}}
async function refreshClients(){try{clients=await invoke('get_clients');render();}catch(error){$('#error').textContent=`Lecture des clients impossible : ${error}`;$('#error').hidden=false;}}
async function loadToken(){try{$('#token').textContent=await invoke('get_pairing_token');}catch{$('#token').textContent='Indisponible';}}

const titles={overview:'Vue d’ensemble',devices:'Ordinateurs',alerts:'Centre d’alertes',pairing:'Associer un client'};
function showView(name){document.querySelectorAll('.view').forEach((view)=>view.classList.toggle('active',view.id===`view-${name}`));document.querySelectorAll('.nav-item').forEach((item)=>item.classList.toggle('active',item.dataset.view===name));$('#pageTitle').textContent=titles[name]||titles.overview;}
document.querySelectorAll('.nav-item').forEach((item)=>item.addEventListener('click',()=>showView(item.dataset.view)));
document.querySelectorAll('[data-goto]').forEach((item)=>item.addEventListener('click',()=>showView(item.dataset.goto)));
document.querySelectorAll('.device-grid').forEach((grid)=>grid.addEventListener('click',(event)=>{const head=event.target.closest('[data-device]');if(!head)return;const id=head.dataset.device;expanded.has(id)?expanded.delete(id):expanded.add(id);render();}));
document.querySelectorAll('.device-grid').forEach((grid)=>grid.addEventListener('keydown',(event)=>{const head=event.target.closest('[data-device]');if(head&&(event.key==='Enter'||event.key===' ')){event.preventDefault();const id=head.dataset.device;expanded.has(id)?expanded.delete(id):expanded.add(id);render();}}));
$('#search').addEventListener('input',render);
$('#copyToken').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('#token').textContent);$('#copyToken').textContent='Copié !';setTimeout(()=>$('#copyToken').textContent='Copier le code',1500);}catch{$('#copyToken').textContent='Sélectionne le code';}});
refreshLocal();refreshClients();loadToken();setInterval(refreshLocal,4000);setInterval(refreshClients,4000);
