import { invoke } from '@tauri-apps/api/core';
import { setupInventory } from './inventory.js';
import { setupIncidents } from './incidents.js';
import { setupChannels } from './channels.js';
import { t, setLanguage, getLanguage, languages, locale, translateMessage, translateDetail, applyTranslations } from './i18n.js';

const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const expanded = new Set();
let localMetrics = null;
let clients = [];
let incidents = [];
let auth = { accountExists: false, authenticated: false, username: null, language: 'en', autoLockMinutes: 15 };
let currentView = 'overview';
// CPU/RAM history for the mini chart: this PC is sampled here, clients on the Rust side.
const HISTORY_SECONDS = 30 * 60;
const localHistory = [];
const histories = new Map();

const now = () => Math.floor(Date.now() / 1000);
const number = (value, digits = 1) => Number(value).toLocaleString(locale(), { maximumFractionDigits: digits });
const bytes = (value) => {
  if (!value) return getLanguage() === 'fr' ? '0 o' : '0 B';
  const units = getLanguage() === 'fr' ? ['o', 'Ko', 'Mo', 'Go', 'To'] : ['B', 'KB', 'MB', 'GB', 'TB'];
  const step = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${number(value / 1024 ** step)} ${units[step]}`;
};
const uptime = (seconds) => {
  const days = Math.floor(seconds / 86400), hours = Math.floor((seconds % 86400) / 3600), minutes = Math.floor((seconds % 3600) / 60);
  const dayUnit = getLanguage() === 'fr' ? 'j' : 'd';
  return `${days ? `${days} ${dayUnit} ` : ''}${hours} h ${minutes} min`;
};
const textMetric = (label, value) => `<div><div class="metric-label">${label}</div><div class="metric-value muted-value">${value}</div><div class="track"></div></div>`;
const percentBar = (label, value, color) => `<div><div class="metric-label">${label}</div><div class="metric-value">${value}%</div><div class="track"><div class="fill" style="--bar:${color};width:${value}%"></div></div></div>`;
const percentPair = (p95, p99) => `${p95}% / ${p99}%`;
const localDate = (seconds) => new Date(seconds * 1000).toLocaleString(locale());
const duration = (seconds) => `${Math.floor(seconds / 60)} min`;
const errorText = (error) => translateMessage(error);

/** Calls a backend command; a missing or expired session sends the user back to the sign-in screen. */
async function call(command, args) {
  try { return await invoke(command, args); }
  catch (error) {
    if (String(error) === 'auth.required' && auth.authenticated) { auth.authenticated = false; showAuth(t('auth.required')); }
    throw error;
  }
}

// ---------- Language ----------

function fillLanguageSelects() {
  document.querySelectorAll('.language-select:not(.period-select)').forEach((select) => {
    select.innerHTML = languages.map((language) => `<option value="${language.code}">${language.label}</option>`).join('');
    select.value = getLanguage();
  });
}
async function changeLanguage(code) {
  setLanguage(code);
  fillLanguageSelects();
  refreshDynamicText();
  try { await invoke('set_language', { language: code }); } catch { /* the choice still applies to this session */ }
}
function refreshDynamicText() {
  $('#pageTitle').textContent = t(titles[currentView] || titles.overview);
  if (!auth.authenticated) renderAuth();
  else { inventory.fillFilters(); renderAccount(); render(); incidentsUi.render(); if (notificationSettings) channelsUi.renderList(); if (currentView === 'audit') refreshAudit(); if (currentView === 'performance') refreshPerformance(); }
}

// ---------- Admin account ----------

function renderAuth(message = '') {
  const creating = !auth.accountExists;
  $('#authTitle').textContent = creating ? t('auth.welcome') : t('auth.signInTitle');
  $('#authIntro').textContent = creating ? t('auth.createIntro') : t('auth.signInIntro');
  $('#authSubmit').textContent = creating ? t('auth.createButton') : t('auth.signInButton');
  $('#authConfirmField').hidden = !creating;
  $('#authRule').hidden = !creating;
  $('#authForgotten').hidden = creating;
  $('#authConfirm').required = creating;
  $('#authPassword').autocomplete = creating ? 'new-password' : 'current-password';
  if (message) $('#authStatus').textContent = message;
}
function showAuth(message = '') {
  document.body.classList.add('locked');
  $('#authPassword').value = ''; $('#authConfirm').value = '';
  $('#authStatus').textContent = '';
  renderAuth(message);
  setTimeout(() => ($('#authUsername').value ? $('#authPassword') : $('#authUsername')).focus(), 0);
}
function renderAccount() {
  const name = auth.username || '';
  $('#sidebarUser').textContent = t('sidebar.signedInAs', { name });
  $('#helloTitle').textContent = name ? t('overview.helloUser', { name }) : t('overview.hello');
  $('#accountHelp').textContent = t('settings.accountHelp', { name });
  $('#autoLockMinutes').value = auth.autoLockMinutes;
}
async function openConsole() {
  auth = await invoke('get_auth_status');
  document.body.classList.remove('locked');
  renderAccount();
  showView(currentView);
  refreshLocal(); refreshClients(); loadToken(); incidentsUi.refresh();
}
async function submitAuth(event) {
  event.preventDefault();
  const username = $('#authUsername').value.trim(), password = $('#authPassword').value;
  if (!auth.accountExists && password !== $('#authConfirm').value) { $('#authStatus').textContent = t('auth.passwordMismatch'); return; }
  const button = $('#authSubmit'); button.disabled = true; $('#authStatus').textContent = t('auth.working');
  try {
    await invoke(auth.accountExists ? 'login' : 'create_admin_account', { username, password });
    $('#authPassword').value = ''; $('#authConfirm').value = ''; $('#authStatus').textContent = '';
    await openConsole();
  } catch (error) { $('#authStatus').textContent = errorText(error); }
  finally { button.disabled = false; }
}
async function lockConsole() {
  try { await invoke('logout'); } catch { /* already closed */ }
  auth.authenticated = false;
  localMetrics = null; clients = []; incidents = []; histories.clear();
  $('#token').textContent = '';
  showAuth();
}
// Keyboard/mouse activity postpones the automatic lock (reported at most every 30 s).
let lastTouch = 0;
function reportActivity() {
  if (!auth.authenticated || Date.now() - lastTouch < 30_000) return;
  lastTouch = Date.now();
  call('touch_session').catch(() => {});
}
async function saveAutoLock(event) {
  event.preventDefault();
  const minutes = Number($('#autoLockMinutes').value);
  try { await call('set_auto_lock', { minutes }); auth.autoLockMinutes = minutes; setStatus('#lockStatus', t('settings.lockSaved')); }
  catch (error) { setStatus('#lockStatus', errorText(error), true); }
}
async function changePassword(event) {
  event.preventDefault();
  const currentPassword = $('#currentPassword').value, newPassword = $('#newPassword').value;
  if (newPassword !== $('#confirmNewPassword').value) { setStatus('#passwordStatus', t('auth.passwordMismatch'), true); return; }
  try {
    await call('change_password', { currentPassword, newPassword });
    event.target.reset();
    setStatus('#passwordStatus', t('settings.passwordChanged'));
  } catch (error) { setStatus('#passwordStatus', errorText(error), true); }
}
function setStatus(selector, message, isError = false) { const status = $(selector); status.textContent = message; status.className = isError ? 'status-error' : 'status-ok'; }

// ---------- Devices ----------

function allDevices() {
  const local = localMetrics ? [{ id: 'local', metrics: localMetrics, online: localMetrics.network.connected, local: true, lastSeen: now() }] : [];
  return [...local, ...clients.map((client) => ({ ...client, id: client.deviceId, local: false }))];
}
function diskMain(metrics) {
  return metrics.disks.find((disk) => disk.mountPoint === '/') || metrics.disks[0] || { percent: 0, usedBytes: 0, totalBytes: 0, mountPoint: t('device.noVolume') };
}
function sparkline(points) {
  if (!points || points.length < 2) return `<div class="history-empty">${t('history.empty')}</div>`;
  const first = points[0].timestamp, span = Math.max(1, points[points.length - 1].timestamp - first);
  const line = (key) => points.map((point) => `${(((point.timestamp - first) / span) * 300).toFixed(1)},${(60 - (point[key] / 100) * 58 - 1).toFixed(1)}`).join(' ');
  const minutes = Math.max(1, Math.round(span / 60));
  return `<svg class="history-chart" viewBox="0 0 300 60" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(t('history.aria', { minutes }))}">
    <line x1="0" y1="30" x2="300" y2="30" class="history-grid" /><polyline points="${line('cpuPercent')}" class="history-cpu" /><polyline points="${line('ramPercent')}" class="history-ram" /></svg>
    <div class="history-legend"><span class="legend-cpu">CPU</span><span class="legend-ram">RAM</span><span>${escapeHtml(t('history.legend', { minutes }))}</span></div>`;
}
function deviceCard(device) {
  const { metrics } = device;
  const disk = diskMain(metrics);
  const isExpanded = expanded.has(device.id);
  const phone = metrics.deviceKind === 'phone';
  const subtitle = device.local
    ? t('device.localSubtitle', { os: metrics.osName, cores: metrics.cpuCount, uptime: uptime(metrics.uptimeSeconds) })
    : t('device.remoteSubtitle', { os: metrics.osName, seconds: Math.max(0, now() - device.lastSeen) });
  const drives = metrics.disks.length ? metrics.disks.map((volume) => `<div class="detail-volume"><span><b>${escapeHtml(volume.mountPoint || volume.name)}</b><br>${escapeHtml(t('device.used', { used: bytes(volume.usedBytes), total: bytes(volume.totalBytes) }))}</span><span>${escapeHtml(t('device.left', { free: bytes(volume.totalBytes - volume.usedBytes) }))}</span></div>`).join('') : `<div class="detail-volume">${t('device.noVolume')}</div>`;
  const network = metrics.network.interfaces.length ? metrics.network.interfaces.map((address) => `<div class="network-item"><b>${escapeHtml(address.name)} · ${t('device.ip')}</b>${escapeHtml(address.ip)}</div><div class="network-item"><b>${t('device.netmask')}</b>${escapeHtml(address.netmask)}</div><div class="network-item"><b>${t('device.mac')}</b>${escapeHtml(address.mac)}</div>`).join('') : `<div class="network-item">${t('device.noInterface')}</div>`;
  const forget = `<div class="details-actions"><button class="secondary-button" type="button" data-edit-inventory="${escapeHtml(device.id)}" data-host="${escapeHtml(metrics.hostName)}">${t('inventory.edit')}</button>${!device.local && !device.online ? `<button class="secondary-button" type="button" data-forget="${escapeHtml(device.id)}">${t('device.forget')}</button>` : ''}</div>`;
  return `<article class="device-card ${device.online ? '' : 'offline'}">
    <div class="device-card-head" role="button" tabindex="0" data-device="${escapeHtml(device.id)}" aria-expanded="${isExpanded}">
      <div><div class="device-title">${escapeHtml(metrics.hostName)}${device.local ? ` <span class="local-tag">${t('device.thisPc')}</span>` : ''}${inventory.headTags(device.id)}${phone ? ` <span class="local-tag phone-tag">${t('device.phone')}</span>` : ''}</div><div class="device-subtitle">${escapeHtml(subtitle)}</div></div>
      <div class="device-status ${device.online ? 'on' : 'off'}">${device.online ? t('device.online') : t('device.offline')}</div>
    </div>
    <div class="metrics">${phone
      ? (metrics.batteryPercent == null ? textMetric(t('device.battery'), '—') : percentBar(`${t('device.battery')}${metrics.batteryCharging ? ` · ${t('device.charging')}` : ''}`, metrics.batteryPercent, '#2e8b57'))
      : percentBar(t('device.cpu'), metrics.cpuPercent, '#438be0')}${percentBar(t('device.ram'), metrics.ramPercent, '#7b68c9')}${percentBar(phone ? t('device.storageShort') : t('device.disk'), disk.percent, '#e4a33b')}</div>
    <div class="volume-summary">${escapeHtml(t('device.volumes', { count: metrics.disks.length, free: bytes(disk.totalBytes - disk.usedBytes), mount: disk.mountPoint || disk.name }))}</div>
    ${isExpanded ? `<div class="device-details"><div class="details-title">${t('device.recentActivity')}</div>${sparkline(device.local ? localHistory : histories.get(device.id))}<div class="details-title" style="margin-top:16px">${t('device.storage')}</div>${drives}<div class="details-title" style="margin-top:16px">${t('device.network')}</div><div class="network-details">${network}</div>${inventory.detailsHtml(device.id, incidentsUi.statsFor(device.id))}${forget}</div>` : ''}
  </article>`;
}
function alerts() {
  const items = [];
  if (localMetrics && !localMetrics.network.connected) items.push({ id: 'local', name: localMetrics.hostName, message: t('alerts.adminNoNetwork'), age: t('alerts.now') });
  for (const client of clients) if (!client.online) items.push({ id: client.deviceId, name: client.metrics.hostName, message: t('alerts.silent', { seconds: Math.max(0, now() - client.lastSeen) }), age: t('alerts.toCheck') });
  for (const incident of incidents) items.push({ id: incident.deviceId || 'local', name: incident.hostName, message: t('alerts.incident', { metric: t(`metric.${incident.metric}`), value: number(incident.value, 2), unit: incident.unit, duration: duration(Math.max(0, now() - incident.startedAt)) }), age: t('alerts.performance') });
  return items;
}
function renderAlerts(target, filtered = false) {
  const items = alerts().filter((item) => !filtered || inventory.matches(item.id));
  target.innerHTML = items.length ? items.map((item) => `<div class="alert-item"><span class="alert-symbol" aria-hidden="true"></span><div><b>${escapeHtml(item.name)}</b><br>${escapeHtml(item.message)}</div><span class="alert-time">${escapeHtml(item.age)}</span></div>`).join('') : `<div class="no-alerts">${t('alerts.none')}</div>`;
}
function render() {
  if (!auth.authenticated) return;
  const devices = allDevices(), online = devices.filter((device) => device.online).length, issueCount = alerts().length;
  $('#total').textContent = devices.length; $('#online').textContent = online; $('#offline').textContent = issueCount;
  $('#menuDeviceCount').textContent = devices.length; $('#menuAlertCount').textContent = issueCount;
  $('#updated').textContent = localMetrics ? t('overview.updatedAt', { time: new Date().toLocaleTimeString(locale()) }) : t('overview.refreshing');
  $('#overviewDevices').innerHTML = devices.slice(0, 2).map(deviceCard).join('') || `<div class="empty-state">${t('overview.readingAdmin')}</div>`;
  const query = ($('#search')?.value || '').trim().toLocaleLowerCase();
  const matches = (device) => [device.metrics.hostName, device.sourceIp || '', ...device.metrics.network.interfaces.map((entry) => entry.ip)].some((value) => value.toLocaleLowerCase().includes(query));
  const visible = devices.filter((device) => (!query || matches(device)) && inventory.matches(device.id));
  $('#allDevices').innerHTML = visible.map(deviceCard).join('') || `<div class="empty-state">${t('devices.noMatch')}</div>`;
  renderAlerts($('#overviewAlerts')); renderAlerts($('#allAlerts'), true);
  if (currentView === 'alerts') incidentsUi.render();
  const addresses = (localMetrics?.network.interfaces || []).filter((entry) => /^\d{1,3}(\.\d{1,3}){3}$/.test(entry.ip));
  $('#serverAddresses').innerHTML = addresses.length ? addresses.map((entry) => `<span class="address-chip">${escapeHtml(entry.name)} · ${escapeHtml(entry.ip)}</span>`).join('') : `<span class="address-chip">${localMetrics ? t('pairing.noIpv4') : t('pairing.searching')}</span>`;
}
function showError(message) { $('#error').textContent = message; $('#error').hidden = false; }
function recordLocalHistory(metrics) {
  localHistory.push({ timestamp: now(), cpuPercent: metrics.cpuPercent, ramPercent: metrics.ramPercent });
  while (localHistory.length && localHistory[0].timestamp < now() - HISTORY_SECONDS) localHistory.shift();
}
async function refreshHistories() {
  const ids = [...expanded].filter((id) => id !== 'local' && clients.some((client) => client.deviceId === id));
  for (const id of [...histories.keys()]) if (!ids.includes(id)) histories.delete(id);
  await Promise.all(ids.map(async (id) => { try { histories.set(id, await call('get_device_history', { deviceId: id, minutes: 30 })); } catch { histories.delete(id); } }));
}
async function refreshLocal() {
  if (!auth.authenticated) return;
  try { localMetrics = await call('get_local_metrics'); recordLocalHistory(localMetrics); $('#error').hidden = true; render(); }
  catch (error) { if (auth.authenticated) showError(t('error.readAdmin', { error: errorText(error) })); }
}
async function refreshClients() {
  if (!auth.authenticated) return;
  try { clients = await call('get_clients'); incidents = await call('get_active_incidents'); await inventory.load(); await refreshHistories(); render(); }
  catch (error) { if (auth.authenticated) showError(t('error.readClients', { error: errorText(error) })); }
}
async function loadToken() { try { $('#token').textContent = await call('get_pairing_token'); } catch { $('#token').textContent = t('pairing.unavailable'); } loadMobileAccess(); }
let mobileAccess = null;
function renderMobileAccess() {
  if (!mobileAccess) return;
  const { enabled, token, port } = mobileAccess;
  $('#mobileState').textContent = enabled ? t('mobile.on') : t('mobile.off');
  $('#mobileState').classList.toggle('event-muted', !enabled);
  $('#mobileDetails').hidden = !enabled;
  $('#mobileRegenerate').hidden = !enabled;
  $('#mobileToggle').textContent = enabled ? t('mobile.disable') : t('mobile.enable');
  $('#mobileToggle').className = enabled ? 'secondary-button' : 'primary-button';
  $('#mobileToken').textContent = token;
  const addresses = (localMetrics?.network.interfaces || []).filter((entry) => entry.ip.includes('.'));
  $('#mobileAddress').innerHTML = addresses.length ? addresses.map((entry) => `<span class="address-chip">${escapeHtml(entry.ip)}:${port}</span>`).join('') : `<span class="address-chip">${t('pairing.noIpv4')}</span>`;
}
async function loadMobileAccess() { try { mobileAccess = await call('get_mobile_access'); renderMobileAccess(); } catch { /* the pairing code above already reports errors */ } }
async function toggleMobileAccess() {
  if (!mobileAccess) return;
  try { await call('set_mobile_access', { enabled: !mobileAccess.enabled }); $('#mobileStatus').textContent = ''; await loadMobileAccess(); }
  catch (error) { $('#mobileStatus').textContent = errorText(error); }
}
async function regenerateMobileToken() {
  if (!window.confirm(t('mobile.regenerateConfirm'))) return;
  try { mobileAccess.token = await call('regenerate_mobile_token'); renderMobileAccess(); $('#mobileStatus').textContent = t('mobile.regenerated'); }
  catch (error) { $('#mobileStatus').textContent = errorText(error); }
}
async function forgetClient(deviceId) {
  if (!window.confirm(t('device.forgetConfirm'))) return;
  try { await call('forget_client', { deviceId }); expanded.delete(deviceId); await refreshClients(); }
  catch (error) { showError(t('device.forgetFailed', { error: errorText(error) })); }
}

// ---------- Activity log and performance ----------

async function refreshAudit() {
  try {
    const events = await call('get_audit_events', { limit: 500 });
    $('#auditRows').innerHTML = events.length ? events.map((event) => {
      const danger = /failed|anomaly/.test(event.eventType);
      const label = t(`event.${event.eventType}`);
      return `<tr><td>${escapeHtml(localDate(event.timestamp))}</td><td><span class="event-pill ${danger ? 'event-danger' : ''}">${escapeHtml(label.startsWith('event.') ? event.eventType : label)}</span></td><td>${escapeHtml(event.deviceName || event.deviceId || '—')}</td><td>${escapeHtml(event.sourceIp || '—')}</td><td>${escapeHtml(translateDetail(event.details))}</td></tr>`;
    }).join('') : `<tr><td colspan="5" class="table-empty">${t('audit.empty')}</td></tr>`;
  } catch (error) { $('#auditRows').innerHTML = `<tr><td colspan="5" class="table-empty">${escapeHtml(t('audit.unavailable', { error: errorText(error) }))}</td></tr>`; }
}
async function refreshPerformance() {
  try {
    const [result, history, serverHistory, recentRequests] = await Promise.all([call('get_performance_overview'), call('get_performance_history', { limit: 200 }), call('get_server_performance_history', { limit: 200 }), call('get_recent_requests', { limit: 100 })]);
    const [devices, server] = result;
    $('#apiP95').textContent = `${server.latencyP95Ms} ms`; $('#apiP99').textContent = `${server.latencyP99Ms} ms`;
    $('#apiRate').textContent = number(server.requestsPerSecond, 2);
    $('#apiRateWindow').textContent = t('perf.rateWindow', { seconds: server.windowSeconds });
    $('#apiErrors').textContent = `${number(server.errorRatePercent, 2)} %`;
    $('#apiErrorCounts').textContent = `4xx ${server.http4xx} · 5xx ${server.http5xx}`;
    $('#performanceRows').innerHTML = devices.length ? devices.map((item) => `<tr><td><b>${escapeHtml(item.hostName)}</b><small class="table-sub">${escapeHtml(item.deviceId)}</small></td><td>${escapeHtml(item.appVersion)}</td><td>${percentPair(item.cpuP95, item.cpuP99)}</td><td>${percentPair(item.ramP95, item.ramP99)}</td><td>${percentPair(item.diskP95, item.diskP99)}</td><td>${item.ingestMsP95} / ${item.ingestMsP99} ms</td><td>${item.sampleCount}</td></tr>`).join('') : `<tr><td colspan="7" class="table-empty">${t('perf.noSamples')}</td></tr>`;
    $('#aggregateRows').innerHTML = history.length ? history.map((item) => `<tr><td>${escapeHtml(localDate(item.bucketStart))}</td><td>${escapeHtml(item.hostName)}</td><td>${percentPair(item.cpuP95, item.cpuP99)}</td><td>${percentPair(item.ramP95, item.ramP99)}</td><td>${percentPair(item.diskP95, item.diskP99)}</td><td>${item.sampleCount}</td></tr>`).join('') : `<tr><td colspan="6" class="table-empty">${t('perf.aggregatesSoon')}</td></tr>`;
    $('#serverAggregateRows').innerHTML = serverHistory.length ? serverHistory.map((item) => `<tr><td>${escapeHtml(localDate(item.bucketStart))}</td><td><code>${escapeHtml(item.route)}</code></td><td>${item.requestCount}</td><td>${item.http4xx} / ${item.http5xx}</td><td>${number(item.errorRatePercent, 2)} %</td><td>${item.latencyP95Ms} / ${item.latencyP99Ms} ms</td></tr>`).join('') : `<tr><td colspan="6" class="table-empty">${t('perf.aggregatesSoon')}</td></tr>`;
    $('#recentRequestRows').innerHTML = recentRequests.length ? recentRequests.map((item) => `<tr><td>${escapeHtml(localDate(item.timestamp))}</td><td><code>${escapeHtml(item.route)}</code></td><td><span class="event-pill ${item.status >= 400 ? 'event-danger' : ''}">${item.status}</span></td><td>${item.latencyMs} ms</td><td><code>${escapeHtml(item.traceId)}</code></td></tr>`).join('') : `<tr><td colspan="5" class="table-empty">${t('perf.noRequests')}</td></tr>`;
  } catch (error) { $('#performanceRows').innerHTML = `<tr><td colspan="7" class="table-empty">${escapeHtml(t('perf.unavailable', { error: errorText(error) }))}</td></tr>`; }
}

// ---------- Notifications ----------

const inventory = setupInventory({ call, $, escapeHtml, onChange: () => { render(); incidentsUi.render(); } });
const incidentsUi = setupIncidents({ call, $, escapeHtml, inventory });
let notificationSettings = null;
const channelsUi = setupChannels({
  call,
  getSettings: () => notificationSettings,
  saveSettings: async (settings) => { await call('save_notification_settings', { settings }); notificationSettings = await call('get_notification_settings'); },
});
async function loadNotificationSettings() {
  try {
    const settings = await call('get_notification_settings');
    notificationSettings = settings;
    channelsUi.renderList();
    $('#cooldownSeconds').value = settings.cooldownSeconds; $('#sustainMinutes').value = settings.sustainMinutes; $('#errorSustainMinutes').value = settings.errorRateSustainMinutes;
    $('#apiLatencyThreshold').value = settings.apiLatencyThresholdMs; $('#errorRateThreshold').value = settings.errorRateThresholdPercent;
    $('#cpuThreshold').value = settings.cpuThreshold; $('#ramThreshold').value = settings.ramThreshold; $('#diskThreshold').value = settings.diskThreshold;
  } catch (error) { setStatus('#settingsStatus', t('notif.unavailable', { error: errorText(error) }), true); }
}
async function saveNotificationSettings(event) {
  event.preventDefault();
  const settings = { channels: notificationSettings?.channels || [], cooldownSeconds: Number($('#cooldownSeconds').value), sustainMinutes: Number($('#sustainMinutes').value), errorRateSustainMinutes: Number($('#errorSustainMinutes').value), apiLatencyThresholdMs: Number($('#apiLatencyThreshold').value), errorRateThresholdPercent: Number($('#errorRateThreshold').value), cpuThreshold: Number($('#cpuThreshold').value), ramThreshold: Number($('#ramThreshold').value), diskThreshold: Number($('#diskThreshold').value) };
  try { await call('save_notification_settings', { settings }); notificationSettings = await call('get_notification_settings'); setStatus('#settingsStatus', t('notif.saved')); }
  catch (error) { setStatus('#settingsStatus', errorText(error), true); }
}
async function testNotifications() {
  const button = $('#testNotifications'); button.disabled = true; setStatus('#settingsStatus', '');
  try { await channelsUi.testAll($('#testAllResult')); } finally { button.disabled = false; }
}

// ---------- Navigation and start-up ----------

const titles = { overview: 'nav.overview', devices: 'nav.devices', alerts: 'alerts.title', pairing: 'nav.pairing', audit: 'audit.title', performance: 'nav.performance', notifications: 'nav.notifications', settings: 'nav.settings' };
function showView(name) {
  currentView = titles[name] ? name : 'overview';
  document.querySelectorAll('.view').forEach((view) => view.classList.toggle('active', view.id === `view-${currentView}`));
  document.querySelectorAll('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.view === currentView));
  $('#pageTitle').textContent = t(titles[currentView]);
  if (currentView === 'audit') refreshAudit();
  if (currentView === 'performance') refreshPerformance();
  if (currentView === 'notifications') loadNotificationSettings();
  if (currentView === 'pairing') loadToken();
  if (currentView === 'alerts') incidentsUi.refresh();
}
function toggleDevice(id) { expanded.has(id) ? expanded.delete(id) : expanded.add(id); render(); refreshHistories().then(render); }

document.querySelectorAll('.nav-item').forEach((item) => item.addEventListener('click', () => showView(item.dataset.view)));
document.querySelectorAll('[data-goto]').forEach((item) => item.addEventListener('click', () => showView(item.dataset.goto)));
document.querySelectorAll('.device-grid').forEach((grid) => grid.addEventListener('click', (event) => {
  const forget = event.target.closest('[data-forget]'); if (forget) { forgetClient(forget.dataset.forget); return; }
  const edit = event.target.closest('[data-edit-inventory]'); if (edit) { inventory.openEditor(edit.dataset.editInventory, edit.dataset.host); return; }
  const head = event.target.closest('[data-device]'); if (head) toggleDevice(head.dataset.device);
}));
document.querySelectorAll('.device-grid').forEach((grid) => grid.addEventListener('keydown', (event) => {
  const head = event.target.closest('[data-device]');
  if (head && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggleDevice(head.dataset.device); }
}));
document.querySelectorAll('.language-select:not(.period-select)').forEach((select) => select.addEventListener('change', () => changeLanguage(select.value)));
$('#search').addEventListener('input', render);
$('#copyToken').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#token').textContent); $('#copyToken').textContent = t('pairing.copied'); setTimeout(() => ($('#copyToken').textContent = t('pairing.copy')), 1500); }
  catch { $('#copyToken').textContent = t('pairing.selectCode'); }
});
$('#mobileToggle').addEventListener('click', toggleMobileAccess);
$('#mobileRegenerate').addEventListener('click', regenerateMobileToken);
$('#copyMobileToken').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#mobileToken').textContent); $('#copyMobileToken').textContent = t('pairing.copied'); setTimeout(() => ($('#copyMobileToken').textContent = t('pairing.copy')), 1500); }
  catch { $('#copyMobileToken').textContent = t('pairing.selectCode'); }
});
$('#authForm').addEventListener('submit', submitAuth);
$('#lockButton').addEventListener('click', lockConsole);
$('#signOutButton').addEventListener('click', lockConsole);
$('#lockForm').addEventListener('submit', saveAutoLock);
$('#passwordForm').addEventListener('submit', changePassword);
$('#settingsForm').addEventListener('submit', saveNotificationSettings);
$('#testNotifications').addEventListener('click', testNotifications);
$('#refreshAudit').addEventListener('click', refreshAudit);
$('#refreshPerformance').addEventListener('click', refreshPerformance);
['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'].forEach((type) => document.addEventListener(type, reportActivity, { passive: true }));

async function start() {
  try { auth = await invoke('get_auth_status'); } catch { /* keep defaults */ }
  setLanguage(auth.language);
  fillLanguageSelects();
  if (auth.authenticated) await openConsole(); else showAuth();
}
setInterval(refreshLocal, 4000);
setInterval(refreshClients, 4000);
setInterval(() => {
  if (!auth.authenticated) return;
  if (currentView === 'audit') refreshAudit();
  if (currentView === 'performance') refreshPerformance();
  incidentsUi.refresh();
  // Detects the automatic lock even when no polled command is running.
  call('get_clients').catch(() => {});
}, 15000);
applyTranslations();
start();
