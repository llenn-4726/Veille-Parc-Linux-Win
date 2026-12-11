// Notification channels: one button per app (Discord, WhatsApp…) opens a guided
// setup dialog with the steps and only the fields that app needs.
import { t, translateMessage } from './i18n.js';

const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const EVENTS = ['security', 'offline', 'performance'];

/** Required fields of each app. Logos are bundled in /brands so they show offline. */
export const PROVIDERS = {
  discord:  { fields: ['url'] },
  slack:    { fields: ['url'] },
  teams:    { fields: ['url'] },
  telegram: { fields: ['token', 'chatId'] },
  whatsapp: { fields: ['phone', 'apiKey'], notice: 'notice.whatsapp' },
  ntfy:     { fields: ['topic', 'server'], notice: 'notice.ntfy' },
  webhook:  { fields: ['url'] },
};
const FIELD_TYPES = { url: 'url', token: 'password', apiKey: 'password', phone: 'tel' };
const PLACEHOLDERS = { url: 'https://…', token: '123456789:AA…', chatId: '123456789', phone: '+33612345678', apiKey: '123456', topic: 'veille-parc-…', server: 'https://ntfy.sh' };

const icon = (provider) => `<span class="provider-icon"><img src="/brands/${PROVIDERS[provider] ? provider : 'webhook'}.svg" alt="" /></span>`;
const channelName = (channel) => channel.name?.trim() || t(`provider.${channel.provider}`);
/**
 * Builds a readable result panel. Errors from the backend look like
 * "error.httpStatus|404|Unknown Webhook" (code, then parameters).
 */
export function describeError(error, provider) {
  const raw = String(error);
  const [code, status, reply] = raw.split('|');
  let hint = 'hint.generic';
  if (code === 'error.netConnect') hint = 'hint.netConnect';
  else if (code === 'error.netTimeout') hint = 'hint.netTimeout';
  else if (code === 'error.httpStatus') {
    const number = Number(status);
    if (provider === 'telegram' && (number === 400 || number === 404)) hint = `hint.telegram.${number}`;
    else if (number === 401 || number === 403) hint = 'hint.401';
    else if ([400, 404, 429].includes(number)) hint = `hint.${number}`;
    else if (number >= 500) hint = 'hint.5xx';
  } else if (code.startsWith('error.') && code !== 'error.webhookSend') hint = 'hint.validation';
  return { message: translateMessage(code === 'error.httpStatus' ? `${code}|${status}` : raw), reply: reply || '', hint: t(hint), code: raw.split('|').slice(0, 2).join(' ') };
}

/** Renders a success or error panel into `target`. */
export function showResult(target, result) {
  if (!result) { target.innerHTML = ''; target.className = 'result-slot'; return; }
  target.className = `result-slot result ${result.ok ? 'result-ok' : 'result-error'}`;
  target.setAttribute('role', result.ok ? 'status' : 'alert');
  target.innerHTML = `<strong>${escapeHtml(result.title)}</strong>${result.message ? `<p>${escapeHtml(result.message)}</p>` : ''}${
    result.reply ? `<p class="result-reply">${escapeHtml(t('result.serviceReply', { reply: result.reply }))}</p>` : ''}${
    result.hint ? `<p class="result-hint">${escapeHtml(result.hint)}</p>` : ''}${
    result.code ? `<p class="result-code">${escapeHtml(t('result.technical', { code: result.code }))}</p>` : ''}${
    result.items ? `<ul>${result.items.map((item) => `<li class="${item.ok ? 'ok' : 'failed'}">${escapeHtml(item.text)}</li>`).join('')}</ul>` : ''}`;
}
const failure = (title, error, provider) => ({ ok: false, title, ...describeError(error, provider) });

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
      </div>
      <div class="result-slot" data-result-for="${escapeHtml(channel.id)}"></div>`).join('') : `<div class="empty-state">${t('channel.none')}</div>`;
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
    showResult($('#channelResult'), null);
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
    catch (error) { setStatus('#channelDialogStatus', ''); showResult($('#channelResult'), failure(t('result.saveFailed'), error, channel.provider)); }
  }

  async function testDialog() {
    const button = $('#channelTest'); button.disabled = true;
    const channel = readDialog();
    showResult($('#channelResult'), null);
    setStatus('#channelDialogStatus', t('channel.testing'));
    try { await call('test_channel', { channel }); showResult($('#channelResult'), { ok: true, title: t('result.testOk'), message: t('result.testOkHint', { app: t(`provider.${channel.provider}`) }) }); }
    catch (error) { showResult($('#channelResult'), failure(t('result.testFailed'), error, channel.provider)); }
    finally { button.disabled = false; setStatus('#channelDialogStatus', ''); }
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
      if (action === 'test') {
        const slot = $(`[data-result-for="${CSS.escape(channel.id)}"]`);
        const button = event.target.closest('button'); button.disabled = true;
        showResult(slot, { ok: true, title: t('channel.testing') });
        try { await call('test_channel', { channel }); showResult(slot, { ok: true, title: t('result.testOk'), message: t('result.testOkHint', { app: t(`provider.${channel.provider}`) }) }); }
        catch (error) { showResult(slot, failure(`${t('result.testFailed')} · ${channelName(channel)}`, error, channel.provider)); }
        finally { button.disabled = false; }
      }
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

  /** "Test all channels": one line per channel, with the cause of each failure. */
  async function testAll(target) {
    showResult(target, { ok: true, title: t('channel.testing') });
    try {
      const results = await call('send_test_notification');
      const failed = results.filter((item) => item.error);
      const items = results.map((item) => ({ ok: !item.error, text: item.error
        ? `${item.name} — ${describeError(item.error, item.provider).message}${describeError(item.error, item.provider).reply ? ` (${describeError(item.error, item.provider).reply})` : ''}`
        : `${item.name} — ${t('result.testOk')}` }));
      showResult(target, failed.length
        ? { ok: false, title: t('result.someFailed', { failed: failed.length, count: results.length }), hint: describeError(failed[0].error, failed[0].provider).hint, items }
        : { ok: true, title: t('result.allOk', { count: results.length }), items });
    } catch (error) { showResult(target, failure(t('result.testFailed'), error)); }
  }

  return { renderList, testAll };
}
