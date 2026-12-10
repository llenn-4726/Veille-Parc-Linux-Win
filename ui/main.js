import { invoke } from '@tauri-apps/api/core';

const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const expanded = new Set();
let localMetrics = null;
let clients = [];
let incidents = [];
let auditEvents = [];
let aggregates = [];
// Historique CPU/RAM pour le mini-graphique : le PC admin est échantillonné ici, les clients côté Rust.
const HISTORY_SECONDS = 30 * 60;
const localHistory = [];
const histories = new Map();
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
const percentPair = (p95, p99) => `${p95}% / ${p99}%`;
const localDate = (seconds) => new Date(seconds * 1000).toLocaleString('fr-FR');
const duration = (seconds) => `${Math.floor(seconds / 60)} min`;

function allDevices() {
  const local = localMetrics ? [{ id: 'local', metrics: localMetrics, online: localMetrics.network.connected, local: true, lastSeen: Math.floor(Date.now()/1000) }] : [];
  return [...local, ...clients.map((client) => ({ ...client, id: client.deviceId, local: false }))];
}
function diskMain(metrics) {
  return metrics.disks.find((disk) => disk.mountPoint === '/') || metrics.disks[0] || { percent: 0, usedBytes: 0, totalBytes: 0, mountPoint: 'Aucun volume détecté' };
}
function sparkline(points) {
  if (!points || points.length < 2) return '<div class="history-empty">Historique disponible après quelques rapports.</div>';
  const first = points[0].timestamp, span = Math.max(1, points[points.length - 1].timestamp - first);
  const line = (key) => points.map((point) => `${(((point.timestamp - first) / span) * 300).toFixed(1)},${(60 - (point[key] / 100) * 58 - 1).toFixed(1)}`).join(' ');
  const minutes = Math.max(1, Math.round(span / 60));
  return `<svg class="history-chart" viewBox="0 0 300 60" preserveAspectRatio="none" role="img" aria-label="CPU et RAM sur ${minutes} min">
    <line x1="0" y1="30" x2="300" y2="30" class="history-grid" /><polyline points="${line('cpuPercent')}" class="history-cpu" /><polyline points="${line('ramPercent')}" class="history-ram" /></svg>
    <div class="history-legend"><span class="legend-cpu">CPU</span><span class="legend-ram">RAM</span><span>${minutes} dernière${minutes > 1 ? 's' : ''} minute${minutes > 1 ? 's' : ''} · pic par point</span></div>`;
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
    ${isExpanded ? `<div class="device-details"><div class="details-title">ACTIVITÉ RÉCENTE</div>${sparkline(device.local ? localHistory : histories.get(device.id))}<div class="details-title" style="margin-top:16px">STOCKAGE</div>${drives}<div class="details-title" style="margin-top:16px">RÉSEAU</div><div class="network-details">${network}</div>${!device.local && !device.online ? `<div class="details-actions"><button class="secondary-button" type="button" data-forget="${escapeHtml(device.id)}">Retirer ce poste de la liste</button></div>` : ''}</div>` : ''}
  </article>`;
}
function alerts() {
  const items = [];
  if (localMetrics && !localMetrics.network.connected) items.push({name:localMetrics.hostName,message:'Le PC admin ne détecte pas de connexion réseau principale.',age:'Maintenant'});
  for (const client of clients) if (!client.online) items.push({name:client.metrics.hostName,message:`Client silencieux depuis ${Math.max(0,Math.floor(Date.now()/1000)-client.lastSeen)} s.`,age:'À vérifier'});
  for (const incident of incidents) items.push({name:incident.hostName,message:`${incident.metric} à ${incident.value} ${incident.unit} · alerte active depuis ${duration(Math.max(0, Date.now()/1000-incident.startedAt))}.`,age:'Performance'});
  return items;
}
function renderAlerts(target) {
  const items=alerts();
  target.innerHTML=items.length?items.map((item)=>`<div class="alert-item"><span class="alert-symbol">⚠</span><div><b>${escapeHtml(item.name)}</b><br>${escapeHtml(item.message)}</div><span class="alert-time">${escapeHtml(item.age)}</span></div>`).join(''):'<div class="no-alerts">Aucune alerte. Tous les ordinateurs détectés sont en ligne.</div>';
}
function render() {
  const devices=allDevices(), online=devices.filter((device)=>device.online).length, issueCount=alerts().length;
  $('#total').textContent=devices.length; $('#online').textContent=online; $('#offline').textContent=issueCount;
  $('#menuDeviceCount').textContent=devices.length; $('#menuAlertCount').textContent=issueCount;
  $('#updated').textContent=`Actualisé à ${new Date().toLocaleTimeString('fr-FR')}`;
  $('#overviewDevices').innerHTML=devices.slice(0,2).map(deviceCard).join('')||'<div class="empty-state">Lecture du PC admin…</div>';
  const query=($('#search')?.value||'').trim().toLocaleLowerCase('fr');
  const matches=(device)=>[device.metrics.hostName,device.sourceIp||'',...device.metrics.network.interfaces.map((entry)=>entry.ip)].some((value)=>value.toLocaleLowerCase('fr').includes(query));
  const visible=devices.filter((device)=>!query||matches(device));
  $('#allDevices').innerHTML=visible.map(deviceCard).join('')||'<div class="empty-state">Aucun ordinateur ne correspond à la recherche.</div>';
  renderAlerts($('#overviewAlerts')); renderAlerts($('#allAlerts'));
  const addresses=(localMetrics?.network.interfaces||[]).filter((entry)=>/^\d{1,3}(\.\d{1,3}){3}$/.test(entry.ip));
  $('#serverAddresses').innerHTML=addresses.length?addresses.map((entry)=>`<span class="address-chip">${escapeHtml(entry.name)} · ${escapeHtml(entry.ip)}</span>`).join(''):'<span class="address-chip">Adresse IPv4 indisponible</span>';
}
function recordLocalHistory(metrics){
  const now=Math.floor(Date.now()/1000);
  localHistory.push({timestamp:now,cpuPercent:metrics.cpuPercent,ramPercent:metrics.ramPercent});
  while(localHistory.length&&localHistory[0].timestamp<now-HISTORY_SECONDS)localHistory.shift();
}
async function refreshHistories(){
  const ids=[...expanded].filter((id)=>id!=='local'&&clients.some((client)=>client.deviceId===id));
  for(const id of [...histories.keys()])if(!ids.includes(id))histories.delete(id);
  await Promise.all(ids.map(async(id)=>{try{histories.set(id,await invoke('get_device_history',{deviceId:id,minutes:30}));}catch{histories.delete(id);}}));
}
async function refreshLocal(){try{localMetrics=await invoke('get_local_metrics');recordLocalHistory(localMetrics);$('#error').hidden=true;render();}catch(error){$('#error').textContent=`Lecture du PC admin impossible : ${error}`;$('#error').hidden=false;}}
async function refreshClients(){try{clients=await invoke('get_clients');incidents=await invoke('get_active_incidents');await refreshHistories();render();}catch(error){$('#error').textContent=`Lecture des clients impossible : ${error}`;$('#error').hidden=false;}}
async function loadToken(){try{$('#token').textContent=await invoke('get_pairing_token');}catch{$('#token').textContent='Indisponible';}}

const eventLabels={client_connected:'Connexion du poste',client_disconnected:'Déconnexion du poste',pairing_auth_failed:'Échec du code',pairing_auth_anomaly:'Échecs répétés',client_forgotten:'Poste retiré',performance_alert:'Alerte performance',performance_resolved:'Incident résolu',notification_sent:'Notification envoyée',notification_failed:'Échec de notification'};
async function refreshAudit(){
  try {
    auditEvents=await invoke('get_audit_events',{limit:500});
    $('#auditRows').innerHTML=auditEvents.length?auditEvents.map((event)=>`<tr><td>${escapeHtml(localDate(event.timestamp))}</td><td><span class="event-pill ${event.eventType.includes('failed')||event.eventType.includes('anomaly')?'event-danger':''}">${escapeHtml(eventLabels[event.eventType]||event.eventType)}</span></td><td>${escapeHtml(event.deviceName||event.deviceId||'—')}</td><td>${escapeHtml(event.sourceIp||'—')}</td><td>${escapeHtml(event.details)}</td></tr>`).join(''):'<tr><td colspan="5" class="table-empty">Aucun événement enregistré pour le moment.</td></tr>';
  } catch(error) { $('#auditRows').innerHTML=`<tr><td colspan="5" class="table-empty">Journal indisponible : ${escapeHtml(error)}</td></tr>`; }
}
async function refreshPerformance(){
  try {
    const [result,history,serverHistory,recentRequests]=await Promise.all([invoke('get_performance_overview'),invoke('get_performance_history',{limit:200}),invoke('get_server_performance_history',{limit:200}),invoke('get_recent_requests',{limit:100})]);
    const [devices,server]=result; aggregates=history;
    $('#apiP95').textContent=`${server.latencyP95Ms} ms`; $('#apiP99').textContent=`${server.latencyP99Ms} ms`;
    $('#apiRate').textContent=server.requestsPerSecond.toLocaleString('fr-FR',{maximumFractionDigits:2});
    $('#apiRate').parentElement.querySelector('small').textContent=`Sur les ${server.windowSeconds} dernières secondes`;
    $('#apiErrors').textContent=`${server.errorRatePercent.toLocaleString('fr-FR',{maximumFractionDigits:2})} %`;
    $('#apiErrorCounts').textContent=`4xx ${server.http4xx} · 5xx ${server.http5xx}`;
    $('#performanceRows').innerHTML=devices.length?devices.map((item)=>`<tr><td><b>${escapeHtml(item.hostName)}</b><small class="table-sub">${escapeHtml(item.deviceId)}</small></td><td>${escapeHtml(item.appVersion)}</td><td>${percentPair(item.cpuP95,item.cpuP99)}</td><td>${percentPair(item.ramP95,item.ramP99)}</td><td>${percentPair(item.diskP95,item.diskP99)}</td><td>${item.ingestMsP95} / ${item.ingestMsP99} ms</td><td>${item.sampleCount}</td></tr>`).join(''):'<tr><td colspan="7" class="table-empty">Aucune mesure reçue dans les cinq dernières minutes.</td></tr>';
    $('#aggregateRows').innerHTML=aggregates.length?aggregates.map((item)=>`<tr><td>${escapeHtml(localDate(item.bucketStart))}</td><td>${escapeHtml(item.hostName)}</td><td>${percentPair(item.cpuP95,item.cpuP99)}</td><td>${percentPair(item.ramP95,item.ramP99)}</td><td>${percentPair(item.diskP95,item.diskP99)}</td><td>${item.sampleCount}</td></tr>`).join(''):'<tr><td colspan="6" class="table-empty">Les agrégats apparaîtront après le premier quart d’heure.</td></tr>';
    $('#serverAggregateRows').innerHTML=serverHistory.length?serverHistory.map((item)=>`<tr><td>${escapeHtml(localDate(item.bucketStart))}</td><td><code>${escapeHtml(item.route)}</code></td><td>${item.requestCount}</td><td>${item.http4xx} / ${item.http5xx}</td><td>${item.errorRatePercent.toLocaleString('fr-FR',{maximumFractionDigits:2})} %</td><td>${item.latencyP95Ms} / ${item.latencyP99Ms} ms</td></tr>`).join(''):'<tr><td colspan="6" class="table-empty">Les agrégats apparaîtront après le premier quart d’heure.</td></tr>';
    $('#recentRequestRows').innerHTML=recentRequests.length?recentRequests.map((item)=>`<tr><td>${escapeHtml(localDate(item.timestamp))}</td><td><code>${escapeHtml(item.route)}</code></td><td><span class="event-pill ${item.status>=400?'event-danger':''}">${item.status}</span></td><td>${item.latencyMs} ms</td><td><code>${escapeHtml(item.traceId)}</code></td></tr>`).join(''):'<tr><td colspan="5" class="table-empty">Aucune requête récente.</td></tr>';
  } catch(error) { $('#performanceRows').innerHTML=`<tr><td colspan="7" class="table-empty">Métriques indisponibles : ${escapeHtml(error)}</td></tr>`; }
}
async function loadNotificationSettings(){
  try {
    const settings=await invoke('get_notification_settings');
    $('#securityWebhook').value=settings.securityWebhook; $('#offlineWebhook').value=settings.offlineWebhook; $('#performanceWebhook').value=settings.performanceWebhook;
    $('#cooldownSeconds').value=settings.cooldownSeconds; $('#sustainMinutes').value=settings.sustainMinutes; $('#errorSustainMinutes').value=settings.errorRateSustainMinutes;
    $('#apiLatencyThreshold').value=settings.apiLatencyThresholdMs; $('#errorRateThreshold').value=settings.errorRateThresholdPercent;
    $('#cpuThreshold').value=settings.cpuThreshold; $('#ramThreshold').value=settings.ramThreshold; $('#diskThreshold').value=settings.diskThreshold;
  } catch(error) { setSettingsStatus(`Réglages indisponibles : ${error}`,true); }
}
function setSettingsStatus(message,isError=false){const status=$('#settingsStatus');status.textContent=message;status.className=isError?'status-error':'status-ok';}
async function saveNotificationSettings(event){
  event.preventDefault();
  const settings={securityWebhook:$('#securityWebhook').value.trim(),offlineWebhook:$('#offlineWebhook').value.trim(),performanceWebhook:$('#performanceWebhook').value.trim(),cooldownSeconds:Number($('#cooldownSeconds').value),sustainMinutes:Number($('#sustainMinutes').value),errorRateSustainMinutes:Number($('#errorSustainMinutes').value),apiLatencyThresholdMs:Number($('#apiLatencyThreshold').value),errorRateThresholdPercent:Number($('#errorRateThreshold').value),cpuThreshold:Number($('#cpuThreshold').value),ramThreshold:Number($('#ramThreshold').value),diskThreshold:Number($('#diskThreshold').value)};
  try { await invoke('save_notification_settings',{settings}); setSettingsStatus('Réglages enregistrés sur ce PC.'); }
  catch(error) { setSettingsStatus(String(error),true); }
}
async function testNotifications(){
  const button=$('#testNotifications');button.disabled=true;setSettingsStatus('Envoi du test…');
  try { const result=await invoke('send_test_notification');setSettingsStatus(result); }
  catch(error) { setSettingsStatus(String(error),true); }
  finally { button.disabled=false; }
}

const titles={overview:'Vue d’ensemble',devices:'Ordinateurs',alerts:'Centre d’alertes',pairing:'Associer un client',audit:'Journal des sessions',performance:'Performances',notifications:'Notifications'};
function showView(name){document.querySelectorAll('.view').forEach((view)=>view.classList.toggle('active',view.id===`view-${name}`));document.querySelectorAll('.nav-item').forEach((item)=>item.classList.toggle('active',item.dataset.view===name));$('#pageTitle').textContent=titles[name]||titles.overview;if(name==='audit')refreshAudit();if(name==='performance')refreshPerformance();if(name==='notifications')loadNotificationSettings();}
document.querySelectorAll('.nav-item').forEach((item)=>item.addEventListener('click',()=>showView(item.dataset.view)));
document.querySelectorAll('[data-goto]').forEach((item)=>item.addEventListener('click',()=>showView(item.dataset.goto)));
async function forgetClient(deviceId){
  if(!window.confirm('Retirer ce poste de la liste ? Il réapparaîtra s’il envoie un nouveau rapport.'))return;
  try{await invoke('forget_client',{deviceId});expanded.delete(deviceId);await refreshClients();}
  catch(error){$('#error').textContent=`Retrait impossible : ${error}`;$('#error').hidden=false;}
}
document.querySelectorAll('.device-grid').forEach((grid)=>grid.addEventListener('click',(event)=>{const forget=event.target.closest('[data-forget]');if(forget){forgetClient(forget.dataset.forget);return;}const head=event.target.closest('[data-device]');if(!head)return;const id=head.dataset.device;expanded.has(id)?expanded.delete(id):expanded.add(id);render();refreshHistories().then(render);}));
document.querySelectorAll('.device-grid').forEach((grid)=>grid.addEventListener('keydown',(event)=>{const head=event.target.closest('[data-device]');if(head&&(event.key==='Enter'||event.key===' ')){event.preventDefault();const id=head.dataset.device;expanded.has(id)?expanded.delete(id):expanded.add(id);render();refreshHistories().then(render);}}));
$('#search').addEventListener('input',render);
$('#copyToken').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('#token').textContent);$('#copyToken').textContent='Copié !';setTimeout(()=>$('#copyToken').textContent='Copier le code',1500);}catch{$('#copyToken').textContent='Sélectionne le code';}});
$('#settingsForm').addEventListener('submit',saveNotificationSettings);
$('#testNotifications').addEventListener('click',testNotifications);
$('#refreshAudit').addEventListener('click',refreshAudit);
$('#refreshPerformance').addEventListener('click',refreshPerformance);
refreshLocal();refreshClients();loadToken();setInterval(refreshLocal,4000);setInterval(refreshClients,4000);
setInterval(()=>{if($('#view-audit').classList.contains('active'))refreshAudit();if($('#view-performance').classList.contains('active'))refreshPerformance();},15000);
