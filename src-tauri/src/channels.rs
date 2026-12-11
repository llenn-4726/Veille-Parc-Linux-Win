//! Notification channels: Discord, Slack, Microsoft Teams, Telegram, WhatsApp
//! (CallMeBot), ntfy push notifications and generic webhooks.
//!
//! Each channel chooses which events it receives (security, offline, performance).
//! Credentials stay in `notifications.json`, readable only by the current user.

use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;

pub const EVENTS: [&str; 3] = ["security", "offline", "performance"];
pub const PROVIDERS: [&str; 7] = ["discord", "slack", "teams", "telegram", "whatsapp", "ntfy", "webhook"];
pub const MAX_CHANNELS: usize = 20;
const DEFAULT_NTFY_SERVER: &str = "https://ntfy.sh";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationChannel {
    pub id: String,
    pub provider: String,
    pub name: String,
    pub enabled: bool,
    /// Events delivered to this channel: any of `EVENTS`.
    pub events: Vec<String>,
    /// Discord, Slack, Teams and generic webhooks.
    pub url: String,
    /// Telegram bot token.
    pub token: String,
    /// Telegram chat ID (numeric, or @channel).
    pub chat_id: String,
    /// WhatsApp number with country code (CallMeBot).
    pub phone: String,
    /// CallMeBot API key.
    pub api_key: String,
    /// ntfy server (default https://ntfy.sh) and topic.
    pub server: String,
    pub topic: String,
}

impl NotificationChannel {
    pub fn wants(&self, event: &str) -> bool { self.enabled && self.events.iter().any(|item| item == event) }

    /// Display label used in the activity log.
    pub fn label(&self) -> String { if self.name.trim().is_empty() { self.provider.clone() } else { self.name.trim().to_owned() } }
}

fn https_url(value: &str, error: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(value.trim()).map_err(|_| error.to_string())?;
    if url.scheme() != "https" || url.host_str().is_none() || value.len() > 2_000 { return Err(error.into()); }
    Ok(url)
}

fn host_in(url: &reqwest::Url, hosts: &[&str]) -> bool { url.host_str().is_some_and(|host| hosts.contains(&host)) }

pub fn validate(channel: &NotificationChannel) -> Result<(), String> {
    if !PROVIDERS.contains(&channel.provider.as_str()) { return Err("error.channelProvider".into()); }
    if channel.name.chars().count() > 60 { return Err("error.channelName".into()); }
    if channel.events.is_empty() || channel.events.iter().any(|event| !EVENTS.contains(&event.as_str())) { return Err("error.channelEvents".into()); }
    match channel.provider.as_str() {
        "discord" => {
            let url = https_url(&channel.url, "error.discordUrl")?;
            if !host_in(&url, &["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"]) || !url.path().starts_with("/api/webhooks/") { return Err("error.discordUrl".into()); }
        }
        "slack" => {
            let url = https_url(&channel.url, "error.slackUrl")?;
            if !host_in(&url, &["hooks.slack.com"]) { return Err("error.slackUrl".into()); }
        }
        "teams" | "webhook" => { https_url(&channel.url, "error.webhookHttps")?; }
        "telegram" => {
            let token = channel.token.trim();
            let valid_token = token.split_once(':').is_some_and(|(id, secret)| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()) && secret.len() >= 30 && secret.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
            if !valid_token { return Err("error.telegramToken".into()); }
            let chat = channel.chat_id.trim();
            let valid_chat = chat.strip_prefix('-').unwrap_or(chat).chars().all(|c| c.is_ascii_digit()) && !chat.trim_start_matches('-').is_empty()
                || chat.strip_prefix('@').is_some_and(|name| (4..=64).contains(&name.len()) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
            if !valid_chat { return Err("error.telegramChat".into()); }
        }
        "whatsapp" => {
            let digits = channel.phone.trim().trim_start_matches('+');
            if !(6..=15).contains(&digits.len()) || !digits.chars().all(|c| c.is_ascii_digit()) { return Err("error.whatsappPhone".into()); }
            let key = channel.api_key.trim();
            if key.is_empty() || key.len() > 64 || !key.chars().all(|c| c.is_ascii_alphanumeric()) { return Err("error.whatsappKey".into()); }
        }
        "ntfy" => {
            if !channel.server.trim().is_empty() { https_url(&channel.server, "error.ntfyServer")?; }
            let topic = channel.topic.trim();
            if !(6..=64).contains(&topic.len()) || !topic.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') { return Err("error.ntfyTopic".into()); }
        }
        _ => unreachable!(),
    }
    Ok(())
}

fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder().timeout(Duration::from_secs(8)).build().map_err(|_| "error.webhookSend".to_string())
}

/// Error code for a request that got no HTTP answer.
fn network_error(error: &reqwest::Error) -> String {
    if error.is_timeout() { "error.netTimeout".into() }
    else if error.is_connect() { "error.netConnect".into() }
    else { "error.webhookSend".into() }
}

/// Short explanation returned by the service: Discord `message`, Telegram `description`,
/// Slack plain text such as `invalid_token`, otherwise the first line of the body.
fn service_detail(body: &str) -> String {
    let from_json = serde_json::from_str::<serde_json::Value>(body).ok().and_then(|value| {
        ["message", "description", "error", "detail"].iter().find_map(|key| value.get(*key).and_then(|item| item.as_str()).map(str::to_owned))
    });
    let text = from_json.unwrap_or_else(|| {
        let stripped: String = body.split('<').map(|part| part.split_once('>').map_or(part, |(_, rest)| rest)).collect();
        stripped.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or("").to_owned()
    });
    // '|' separates the parameters of an error code; keep the message short.
    text.replace('|', "/").chars().take(160).collect()
}

/// Turns a response into `Ok` or `error.httpStatus|<code>|<detail>`.
fn check(response: reqwest::Result<reqwest::blocking::Response>) -> Result<(), String> {
    let response = response.map_err(|error| network_error(&error))?;
    let status = response.status();
    if status.is_success() { return Ok(()); }
    let body = response.text().unwrap_or_default();
    Err(format!("error.httpStatus|{}|{}", status.as_u16(), service_detail(&body)))
}

/// Sends one message to one channel. `event` is "security", "offline", "performance" or "test".
pub fn send(channel: &NotificationChannel, event: &str, message: &str) -> Result<(), String> {
    validate(channel)?;
    let client = client()?;
    match channel.provider.as_str() {
        "discord" => check(client.post(channel.url.trim()).json(&json!({ "content": message })).send()),
        "slack" => check(client.post(channel.url.trim()).json(&json!({ "text": message })).send()),
        // Format expected by the Teams "Post to a channel when a webhook request is received" workflow.
        "teams" => check(client.post(channel.url.trim()).json(&json!({
            "type": "message",
            "attachments": [{ "contentType": "application/vnd.microsoft.card.adaptive", "content": {
                "$schema": "http://adaptivecards.io/schemas/adaptive-card.json", "type": "AdaptiveCard", "version": "1.2",
                "body": [{ "type": "TextBlock", "text": message, "wrap": true }]
            }}]
        })).send()),
        "telegram" => check(client.post(format!("https://api.telegram.org/bot{}/sendMessage", channel.token.trim()))
            .json(&json!({ "chat_id": channel.chat_id.trim(), "text": message })).send()),
        "whatsapp" => {
            let mut url = reqwest::Url::parse("https://api.callmebot.com/whatsapp.php").expect("static URL");
            url.query_pairs_mut().append_pair("phone", channel.phone.trim()).append_pair("text", message).append_pair("apikey", channel.api_key.trim());
            check(client.get(url).send())
        }
        "ntfy" => {
            let server = if channel.server.trim().is_empty() { DEFAULT_NTFY_SERVER } else { channel.server.trim().trim_end_matches('/') };
            let priority = match event { "security" => "high", "offline" | "performance" => "default", _ => "low" };
            check(client.post(format!("{server}/{}", channel.topic.trim())).header("Title", "Veille-Parc").header("Priority", priority)
                .header("Tags", "computer").body(message.to_owned()).send())
        }
        _ => check(client.post(channel.url.trim()).json(&json!({ "text": message, "content": message, "event": event, "source": "veille-parc" })).send()),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelegramChat { pub chat_id: String, pub title: String }

/// Lists the chats that recently wrote to the bot, so the user does not have to look up the chat ID.
pub fn telegram_recent_chats(token: &str) -> Result<Vec<TelegramChat>, String> {
    let probe = NotificationChannel { provider: "telegram".into(), token: token.into(), chat_id: "0".into(), events: vec!["security".into()], ..Default::default() };
    validate(&probe)?;
    let response = client()?.get(format!("https://api.telegram.org/bot{}/getUpdates", token.trim())).send().map_err(|error| network_error(&error))?;
    if matches!(response.status().as_u16(), 401 | 404) { return Err("error.telegramToken".into()); }
    if !response.status().is_success() { return check(Ok(response)).map(|_| Vec::new()); }
    let body: serde_json::Value = response.json().map_err(|_| "error.webhookSend".to_string())?;
    let mut chats: Vec<TelegramChat> = Vec::new();
    for update in body["result"].as_array().into_iter().flatten().rev() {
        let message = ["message", "channel_post", "my_chat_member", "edited_message"].iter().find_map(|key| update.get(*key));
        let Some(chat) = message.and_then(|message| message.get("chat")) else { continue; };
        let Some(id) = chat["id"].as_i64() else { continue; };
        if chats.iter().any(|item| item.chat_id == id.to_string()) { continue; }
        let title = chat["title"].as_str().map(str::to_owned)
            .or_else(|| chat["username"].as_str().map(|name| format!("@{name}")))
            .or_else(|| chat["first_name"].as_str().map(str::to_owned))
            .unwrap_or_else(|| id.to_string());
        chats.push(TelegramChat { chat_id: id.to_string(), title });
    }
    if chats.is_empty() { return Err("error.telegramNoChat".into()); }
    Ok(chats)
}

/// Converts the three webhook URLs of earlier versions into channels.
pub fn migrate_legacy(security: &str, offline: &str, performance: &str, new_id: impl Fn() -> String) -> Vec<NotificationChannel> {
    let mut channels: Vec<NotificationChannel> = Vec::new();
    for (url, event) in [(security, "security"), (offline, "offline"), (performance, "performance")] {
        let url = url.trim();
        if url.is_empty() { continue; }
        if let Some(existing) = channels.iter_mut().find(|channel| channel.url == url) { existing.events.push(event.into()); continue; }
        let provider = if url.contains("discord.com/api/webhooks") || url.contains("discordapp.com/api/webhooks") { "discord" }
            else if url.contains("hooks.slack.com") { "slack" } else { "webhook" };
        channels.push(NotificationChannel { id: new_id(), provider: provider.into(), name: String::new(), enabled: true, events: vec![event.into()], url: url.into(), ..Default::default() });
    }
    channels
}

#[cfg(test)]
mod tests {
    use super::*;

    fn channel(provider: &str) -> NotificationChannel {
        NotificationChannel { id: "1".into(), provider: provider.into(), enabled: true, events: vec!["offline".into()], ..Default::default() }
    }

    #[test]
    fn provider_specific_validation() {
        let mut discord = channel("discord");
        discord.url = "https://discord.com/api/webhooks/123/abc".into();
        assert!(validate(&discord).is_ok());
        discord.url = "https://evil.example/api/webhooks/123/abc".into();
        assert_eq!(validate(&discord), Err("error.discordUrl".into()));

        let mut telegram = channel("telegram");
        telegram.token = "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef123".into();
        telegram.chat_id = "-1001234567".into();
        assert!(validate(&telegram).is_ok());
        telegram.chat_id = "abc".into();
        assert_eq!(validate(&telegram), Err("error.telegramChat".into()));

        let mut whatsapp = channel("whatsapp");
        whatsapp.phone = "+33612345678".into(); whatsapp.api_key = "123456".into();
        assert!(validate(&whatsapp).is_ok());
        whatsapp.phone = "06 12".into();
        assert_eq!(validate(&whatsapp), Err("error.whatsappPhone".into()));

        let mut ntfy = channel("ntfy");
        ntfy.topic = "veille-parc-a1b2c3".into();
        assert!(validate(&ntfy).is_ok());
        ntfy.server = "http://insecure.example".into();
        assert_eq!(validate(&ntfy), Err("error.ntfyServer".into()));

        let mut no_events = channel("webhook");
        no_events.url = "https://example.com/hook".into(); no_events.events.clear();
        assert_eq!(validate(&no_events), Err("error.channelEvents".into()));
        assert_eq!(validate(&channel("pigeon")), Err("error.channelProvider".into()));
    }

    #[test]
    fn legacy_webhooks_become_channels() {
        let counter = std::cell::Cell::new(0);
        let channels = migrate_legacy("https://discord.com/api/webhooks/1/a", "https://discord.com/api/webhooks/1/a", "https://hooks.slack.com/services/x", || { counter.set(counter.get() + 1); counter.get().to_string() });
        assert_eq!(channels.len(), 2);
        assert_eq!((channels[0].provider.as_str(), channels[0].events.clone()), ("discord", vec!["security".to_string(), "offline".to_string()]));
        assert_eq!((channels[1].provider.as_str(), channels[1].events.clone()), ("slack", vec!["performance".to_string()]));
        assert!(channels.iter().all(|channel| validate(channel).is_ok()));
    }

    #[test]
    fn service_error_details_are_extracted() {
        assert_eq!(service_detail(r#"{"message": "Unknown Webhook", "code": 10015}"#), "Unknown Webhook");
        assert_eq!(service_detail(r#"{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}"#), "Bad Request: chat not found");
        assert_eq!(service_detail("invalid_token"), "invalid_token");
        assert_eq!(service_detail("<html><body><p>APIKey is invalid</p></body></html>"), "APIKey is invalid");
        assert_eq!(service_detail("a|b"), "a/b");
        assert_eq!(service_detail(&"x".repeat(500)).len(), 160);
    }

    #[test]
    fn unreachable_service_reports_a_network_error() {
        // Nothing listens on this local port: the request fails without reaching any service.
        let mut item = channel("webhook");
        item.url = "https://127.0.0.1:9/hook".into();
        let error = send(&item, "test", "hello").unwrap_err();
        assert!(error == "error.netConnect" || error == "error.webhookSend", "{error}");
    }

    #[test]
    fn disabled_channels_receive_nothing() {
        let mut item = channel("webhook");
        assert!(item.wants("offline") && !item.wants("security"));
        item.enabled = false;
        assert!(!item.wants("offline"));
    }
}
