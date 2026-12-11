// Notification channels: one button per app (Discord, WhatsApp…) opens a guided
// setup dialog with the steps and only the fields that app needs.
import { t, translateMessage } from './i18n.js';

const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const EVENTS = ['security', 'offline', 'performance'];

/** Icon colour, glyph and required fields of each app. */
export const PROVIDERS = {
  discord:  { color: '#5865F2', glyph: 'D', fields: ['url'] },
  slack:    { color: '#4A154B', glyph: '#', fields: ['url'] },
  teams:    { color: '#5059C9', glyph: 'T', fields: ['url'] },
  telegram: { color: '#229ED9', glyph: '✈', fields: ['token', 'chatId'] },
  whatsapp: { color: '#25D366', glyph: '✆', fields: ['phone', 'apiKey'], notice: 'notice.whatsapp' },
  ntfy:     { color: '#338574', glyph: '🔔', fields: ['topic', 'server'], notice: 'notice.ntfy' },
  webhook:  { color: '#64748b', glyph: '{ }', fields: ['url'] },
};
const FIELD_TYPES = { url: 'url', token: 'password', apiKey: 'password', phone: 'tel' };
const PLACEHOLDERS = { url: 'https://…', token: '123456789:AA…', chatId: '123456789', phone: '+33612345678', apiKey: '123456', topic: 'veille-parc-…', server: 'https://ntfy.sh' };

const icon = (provider) => `<span class="provider-icon" style="--brand:${PROVIDERS[provider]?.color || '#64748b'}">${escapeHtml(PROVIDERS[provider]?.glyph || '?')}</span>`;
const channelName = (channel) => channel.name?.trim() || t(`provider.${channel.provider}`);
const randomTopic = () => `veille-parc-${[...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;

/**
 * @param {object} deps
 * @param {(command: string, args?: object) => Promise<any>} deps.call  authenticated backend call
 * @param {() => object} deps.getSettings  last saved notification settings
 * @param {(settings: object) => Promise<void>} deps.saveSettings  saves and remembers the settings
 */
export function setupChannels({ call, getSettings, saveSettings }) {
  const dialog = $('#channelDialog');
  let editing = null; // channel being created or edited

  const setStatus = (selector, message, isError = false) => { const status = $(selector); status.textContent = message; status.className = `channel-status ${isError ? 'status-error' : 'status-ok'}`; };

  function renderList() {
    const channels = getSettings()?.channels || [];
    $('#channelList').innerHTML = channels.length ? channels.map((channel) => `
      <div class="channel-row ${channel.enabled ? '' : 'disabled'}" data-channel="${escapeHtml(channel.id)}">
        ${icon(channel.provider)}
        <div class="channel-main"><b>${escapeHtml(channelName(channel))}</b><small>${escapeHtml(t(`provider.${channel.provider}`))} · ${channel.events.map((event) => escapeHtml(t(`eventKind.${event}`))).join(' · ')}</small></div>
        <label class="channel-toggle"><input type="checkbox" data-action="toggle" ${channel.enabled ? 'checked' : ''} /> ${t('channel.enabled')}</label>
        <button class="secondary-button" type="button" data-action="test">${t('channel.test')}</button>
        <button class="secondary-button" type="button" data-action="edit">${t('channel.edit')}</button>
        <button class="secondary-button danger-button" type="button" data-action="delete">${t('channel.delete')}</button>
      </div>`).join('') : `<div class="empty-state">${t('channel.none')}</div>`;
    $('#providerGrid').innerHTML = Object.keys(PROVIDERS).map((provider) => `<button class="provider-button" type="button" data-provider="${provider}">${icon(provider)}<span>${escapeHtml(t(`provider.${provider}`))}</span></button>`).join('');
  }

  function fieldValue(name) { return $(`#channel-${name}`)?.value.trim() ?? ''; }
  function readDialog() {
    return {
      ...editing,
      name: $('#channelName').value.trim(),
      events: EVENTS.filter((event) => $(`#channelEvent-${event}`).checked),
      url: fieldValue('url'), token: fieldValue('token'), chatId: fieldValue('chatId'),
      phone: fieldValue('phone').replace(/[\s.-]/g, ''), apiKey: fieldValue('apiKey'), topic: fieldValue('topic'), server: fieldValue('server'),
    };
  }

  function openDialog(channel, isNew) {
    editing = { ...channel };
    const provider = PROVIDERS[channel.provider];
    const label = t(`provider.${channel.provider}`);
    $('#channelDialogIcon').innerHTML = icon(channel.provider);
    $('#channelDialogTitle').textContent = t(isNew ? 'channel.setupTitle' : 'channel.editTitle', { provider: label });
    $('#channelSteps').innerHTML = t(`steps.${channel.provider}`).split('\n').map((step) => `<li>${escapeHtml(step)}</li>`).join('');
    $('#channelNotice').hidden = !provider.notice;
    $('#channelNotice').textContent = provider.notice ? t(provider.notice) : '';
    $('#channelFields').innerHTML = provider.fields.map((field) => `
      <label class="setting-field"><span>${t(`field.${field}`)}</span>
        <span class="field-row"><input id="channel-${field}" type="${FIELD_TYPES[field] || 'text'}" autocomplete="off" spellcheck="false" placeholder="${escapeHtml(PLACEHOLDERS[field] || '')}" value="${escapeHtml(channel[field] || '')}" />${
          field === 'chatId' ? `<button class="secondary-button" type="button" id="detectChat">${t('channel.detect')}</button>` : ''}${
          field === 'topic' ? `<button class="secondary-button" type="button" id="copyTopic">${t('channel.copyTopic')}</button>` : ''}</span>
      </label>`).join('') + '<div id="chatChoices" class="chat-choices"></div>';
    $('#channelName').value = channel.name || '';
    $('#channelName').placeholder = t('channel.namePlaceholder');
    EVENTS.forEach((event) => { $(`#channelEvent-${event}`).checked = channel.events.includes(event); });
    setStatus('#channelDialogStatus', '');
    dialog.showModal();
    $(`#channel-${provider.fields[0]}`)?.focus();
  }

  function startNew(provider) {
    openDialog({ id: '', provider, name: '', enabled: true, events: [...EVENTS], url: '', token: '', chatId: '', phone: '', apiKey: '', server: '', topic: provider === 'ntfy' ? randomTopic() : '' }, true);
  }

  async function persist(channels, message) {
    await saveSettings({ ...getSettings(), channels });
    renderList();
    if (message) setStatus('#settingsStatus', message);
  }

  async function saveDialog(event) {
    event.preventDefault();
    const channel = readDialog();
    const channels = [...(getSettings()?.channels || [])];
    const index = channels.findIndex((item) => item.id && item.id === channel.id);
    if (index >= 0) channels[index] = channel; else channels.push(channel);
    try { await persist(channels, t('channel.saved')); dialog.close(); }
    catch (error) { setStatus('#channelDialogStatus', translateMessage(error), true); }
  }

  async function testDialog() {
    const button = $('#channelTest'); button.disabled = true;
    setStatus('#channelDialogStatus', t('channel.testing'));
    try { await call('test_channel', { channel: readDialog() }); setStatus('#channelDialogStatus', t('channel.testOk')); }
    catch (error) { setStatus('#channelDialogStatus', translateMessage(error), true); }
    finally { button.disabled = false; }
  }

  async function detectChat() {
    setStatus('#channelDialogStatus', t('channel.detecting'));
    $('#chatChoices').innerHTML = '';
    try {
      const chats = await call('telegram_detect_chats', { token: fieldValue('token') });
      const pick = (chat) => { $('#channel-chatId').value = chat.chatId; $('#chatChoices').innerHTML = ''; setStatus('#channelDialogStatus', t('channel.detected', { name: chat.title })); };
      if (chats.length === 1) { pick(chats[0]); return; }
      setStatus('#channelDialogStatus', t('channel.pickChat'));
      $('#chatChoices').innerHTML = chats.map((chat, index) => `<button class="secondary-button" type="button" data-chat="${index}">${escapeHtml(chat.title)}</button>`).join('');
      $('#chatChoices').onclick = (event) => { const button = event.target.closest('[data-chat]'); if (button) pick(chats[Number(button.dataset.chat)]); };
    } catch (error) { setStatus('#channelDialogStatus', translateMessage(error), true); }
  }

  async function onListAction(event) {
    const row = event.target.closest('[data-channel]'); const action = event.target.closest('[data-action]')?.dataset.action;
    if (!row || !action) return;
    const channels = [...(getSettings()?.channels || [])];
    const channel = channels.find((item) => item.id === row.dataset.channel);
    if (!channel) return;
    try {
      if (action === 'edit') openDialog(channel, false);
      if (action === 'toggle') await persist(channels.map((item) => (item.id === channel.id ? { ...item, enabled: event.target.checked } : item)), t('channel.saved'));
      if (action === 'delete' && window.confirm(t('channel.deleteConfirm', { name: channelName(channel) }))) await persist(channels.filter((item) => item.id !== channel.id), t('channel.deleted'));
      if (action === 'test') { setStatus('#settingsStatus', t('channel.testing')); await call('test_channel', { channel }); setStatus('#settingsStatus', t('channel.testOk')); }
    } catch (error) { setStatus('#settingsStatus', translateMessage(error), true); renderList(); }
  }

  $('#providerGrid').addEventListener('click', (event) => { const button = event.target.closest('[data-provider]'); if (button) startNew(button.dataset.provider); });
  $('#channelList').addEventListener('click', (event) => { if (event.target.closest('[data-action]')?.dataset.action !== 'toggle') onListAction(event); });
  $('#channelList').addEventListener('change', onListAction);
  $('#channelForm').addEventListener('submit', saveDialog);
  $('#channelTest').addEventListener('click', testDialog);
  $('#channelCancel').addEventListener('click', () => dialog.close());
  $('#channelFields').addEventListener('click', async (event) => {
    if (event.target.id === 'detectChat') detectChat();
    if (event.target.id === 'copyTopic') {
      try { await navigator.clipboard.writeText(fieldValue('topic')); event.target.textContent = t('channel.copied'); setTimeout(() => (event.target.textContent = t('channel.copyTopic')), 1500); } catch { $('#channel-topic').select(); }
    }
  });

  return { renderList };
}
