//! Channel-agnostic notification composition.
//!
//! One [`ComposedNotice`] feeds every outbound channel and the in-app center:
//! Bark gets a scannable title + compact plain text, Telegram gets MarkdownV2,
//! email gets the shared HTML card. The header (Router identity) and footer
//! (region · domain · deep link) are built once here so every channel shows
//! the same, branded, minimal frame.

use crate::notification_kinds::{self, NoticeLevel};

pub const BRAND: &str = "TokenSwitch Router";

/// Everything a channel needs to render one notification. Facts are already
/// display-formatted strings; channels never re-interpret raw payloads.
/// Some renderers (Telegram Markdown, email) are wired in as user-facing
/// channels adopt the composer; until then they are exercised by unit tests.
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct ComposedNotice {
    pub level: NoticeLevel,
    /// Stable kind id, e.g. `llm_error_rate` or `market_voucher_dispute`.
    pub kind: String,
    /// Short state suffix for operator alerts: firing/resolved; empty for
    /// business events.
    pub state: String,
    pub title_zh: String,
    pub title_en: String,
    pub summary_zh: String,
    pub summary_en: String,
    pub action_zh: Option<String>,
    pub action_en: Option<String>,
    pub facts: Vec<(String, String)>,
    pub href: String,
    pub occurred_at: i64,
    pub region: String,
    pub domain: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertCopy {
    pub title_zh: String,
    pub title_en: String,
    pub summary_zh: String,
    pub summary_en: String,
}

fn decimal(value: f64) -> String {
    format!("{value:.2}")
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_string()
}

pub fn alert_copy(kind: &str, title: &str, state: &str, facts: &serde_json::Value) -> AlertCopy {
    let entry = notification_kinds::describe(kind);
    let mut copy = AlertCopy {
        title_zh: entry.map_or(title, |e| e.copy.title_zh).into(),
        title_en: entry.map_or(title, |e| e.copy.title_en).into(),
        summary_zh: String::new(),
        summary_en: String::new(),
    };
    let resolved = state == "resolved";
    if kind == "llm_error_rate" && facts["ruleVersion"] == 2 {
        copy.title_zh = "LLM 服务失败率偏高".into();
        copy.title_en = "Elevated LLM service failure rate".into();
        let w = &facts["service"];
        if let (Some(failed), Some(ok), Some(rate)) = (
            w["failed"].as_u64(),
            w["succeeded"].as_u64(),
            w["errorRate"].as_f64(),
        ) {
            let total = ok + failed;
            let percent = decimal(rate * 100.0);
            let when = if resolved { "恢复时的" } else { "最近" };
            let label = if resolved { "At recovery, " } else { "" };
            copy.summary_zh = format!(
                "{when} 5 分钟内，{total} 个可判定请求中有 {failed} 个服务失败（{percent}%）。"
            );
            copy.summary_en = format!(
                "{label}{failed} of {total} eligible requests failed in 5 minutes ({percent}%)."
            );
            if let Some(reasons) = w["reasons"].as_object() {
                for (key, n) in reasons {
                    let (zh, en) = match key.as_str() {
                        "timeout" => ("超时", "timeouts"),
                        "upstream_error" => ("上游错误", "upstream errors"),
                        "transport_error" => ("传输错误", "transport errors"),
                        "protocol_error" => ("协议错误", "protocol errors"),
                        "upstream_auth" => ("上游鉴权失败", "upstream authentication failures"),
                        "capacity" => ("服务容量不足", "capacity failures"),
                        "upstream_limit" => ("上游限流", "upstream rate limits"),
                        _ => ("服务错误", "service errors"),
                    };
                    if let Some(n) = n.as_u64() {
                        copy.summary_zh.push_str(&format!(" {zh} {n} 次。"));
                        copy.summary_en.push_str(&format!(" {en}: {n}."));
                    }
                }
            }
        }
    } else if kind == "ssh_emfile" {
        (copy.summary_zh, copy.summary_en) = ssh_fd_summary(facts, resolved);
    } else if kind == "llm_error_rate" {
        let trigger = facts.get("trigger").unwrap_or(facts);
        if let (Some(rate), Some(rpm)) = (trigger["errorRate"].as_f64(), trigger["rpm"].as_f64()) {
            let rate = decimal(rate * 100.0);
            let rpm = decimal(rpm);
            copy.summary_zh =
                format!("触发时按原口径计算的请求错误率为 {rate}%，每分钟 {rpm} 个请求。");
            copy.summary_en = format!(
                "At triggering, the original request error rate was {rate}% at {rpm} requests/min."
            );
        }
    } else if let Some(entry) = entry {
        let complete = entry
            .copy
            .summary_zh
            .split('{')
            .skip(1)
            .filter_map(|part| part.split_once('}'))
            .all(|(key, _)| facts.get(key).is_some_and(|v| !v.is_null()));
        if complete {
            copy.summary_zh = notification_kinds::fill(entry.copy.summary_zh, facts);
            copy.summary_en = notification_kinds::fill(entry.copy.summary_en, facts);
        }
    }
    if facts["reason"] == "rule_replaced" {
        copy.summary_zh.push_str("原规则已停用。");
        copy.summary_en
            .push_str(" The previous alert rule was retired.");
    } else if resolved && copy.summary_zh.is_empty() {
        copy.summary_zh = "告警触发条件已解除。".into();
        copy.summary_en = "The alert condition cleared.".into();
    }
    copy
}

fn ssh_fd_summary(facts: &serde_json::Value, resolved: bool) -> (String, String) {
    let (sample, window_zh, window_en) =
        if let Some(trigger) = facts.get("trigger").filter(|v| v.is_object()) {
            (trigger, "触发采样", "the triggering sample")
        } else if let Some(last) = facts.get("lastFailureSample").filter(|v| v.is_object()) {
            (last, "最后一次失败采样", "the last recorded failure sample")
        } else {
            (facts, "本次采样", "this sample")
        };
    let Some(count) = sample["newErrors"].as_u64() else {
        return if resolved {
            (
                "SSH 监听的文件描述符告警已恢复。".into(),
                "The SSH listener file descriptor alert cleared.".into(),
            )
        } else {
            (
                "SSH 监听因文件描述符不足而失败。".into(),
                "An SSH listener operation failed due to file descriptor exhaustion.".into(),
            )
        };
    };
    let mut zh = format!("{window_zh}中，SSH 监听因文件描述符不足失败 {count} 次。");
    let mut en = format!(
        "{count} SSH listener operations failed due to file descriptor exhaustion in {window_en}."
    );
    if let Ok(ops) =
        serde_json::from_value::<crate::fd::ListenerFdErrors>(sample["byOperation"].clone())
    {
        let mut zh_parts = Vec::new();
        let mut en_parts = Vec::new();
        for (errors, zh_label, en_label) in [
            (ops.ssh_accept, "SSH 主监听接入", "SSH listener accepts"),
            (
                ops.forward_accept,
                "转发监听接入",
                "forward listener accepts",
            ),
            (ops.forward_bind, "转发监听绑定", "forward listener binds"),
        ] {
            for (count, errno) in [(errors.emfile, "EMFILE"), (errors.enfile, "ENFILE")] {
                if count > 0 {
                    zh_parts.push(format!("{zh_label} {count} 次（{errno}）"));
                    en_parts.push(format!("{count} {en_label} ({errno})"));
                }
            }
        }
        if !zh_parts.is_empty() {
            zh.push_str(&format!("{}。", zh_parts.join("，")));
            en.push_str(&format!(" {}.", en_parts.join(", ")));
        }
    }
    if let Some(total) = sample["total"].as_u64() {
        zh.push_str(&format!("采样时该进程累计 {total} 次。"));
        en.push_str(&format!(" Process total at sampling: {total}."));
    }
    (zh, en)
}

impl ComposedNotice {
    /// Compose an operator alert / Owner signal from its registered kind.
    /// Unregistered kinds fall back to the raw title so a legacy incident
    /// still renders, just without translation.
    pub fn for_alert(
        kind: &str,
        raw_title: &str,
        state: &str,
        facts: &serde_json::Value,
        href: String,
        occurred_at: i64,
        region: String,
        domain: String,
    ) -> Self {
        let registered = notification_kinds::describe(kind);
        let level = registered
            .map(|entry| entry.level)
            .unwrap_or(NoticeLevel::Record);
        let AlertCopy {
            title_zh,
            title_en,
            summary_zh,
            summary_en,
        } = alert_copy(kind, raw_title, state, facts);
        let action_zh = registered
            .filter(|_| state != "resolved" || !matches!(kind, "llm_error_rate" | "ssh_emfile"))
            .and_then(|entry| entry.copy.action_zh)
            .map(str::to_string);
        let action_en = registered
            .filter(|_| state != "resolved" || !matches!(kind, "llm_error_rate" | "ssh_emfile"))
            .and_then(|entry| entry.copy.action_en)
            .map(str::to_string);
        Self {
            level,
            kind: kind.to_string(),
            state: state.to_string(),
            title_zh,
            title_en,
            summary_zh,
            summary_en,
            action_zh,
            action_en,
            facts: if kind == "llm_error_rate" && facts["ruleVersion"] == 2 {
                let service = &facts["service"];
                let mut rows = Vec::new();
                if let Some(rpm) = facts["rpm"].as_f64() {
                    rows.push(("每分钟到达请求".into(), decimal(rpm)));
                }
                for (key, label) in [
                    ("cancelled", "下游取消"),
                    ("rejected", "请求拒绝"),
                    ("pending", "处理中"),
                    ("unknown", "原因未知"),
                ] {
                    if let Some(n) = service[key].as_u64().filter(|n| *n > 0) {
                        rows.push((label.into(), n.to_string()));
                    }
                }
                rows
            } else {
                display_facts(facts)
            },
            href,
            occurred_at,
            region,
            domain,
        }
    }

    fn level_icon(&self) -> &'static str {
        match self.level {
            NoticeLevel::Action => "🔴",
            NoticeLevel::Attention => "🟠",
            NoticeLevel::Record => "ℹ️",
        }
    }

    /// Bark list title: icon + concrete subject, never a generic "alert push".
    pub fn bark_title(&self) -> String {
        let state = match self.state.as_str() {
            "resolved" => "（已恢复）",
            "escalated" => "（已升级）",
            _ => "",
        };
        format!(
            "{} {}{} · {}",
            self.level_icon(),
            self.title_zh,
            state,
            BRAND
        )
    }

    /// Compact plain text for Bark. Kept short: lock-screen real estate.
    pub fn bark_body(&self) -> String {
        let mut lines = vec![self.summary_zh.clone()];
        if let Some(action) = &self.action_zh {
            lines.push(format!("建议：{action}"));
        }
        for (key, value) in self.facts.iter().take(3) {
            lines.push(format!("{key}: {value}"));
        }
        lines.push(self.frame_line());
        lines.join("\n")
    }

    /// Plain-text payload for operator alert deliveries (Telegram plain mode
    /// and Bark share this): bilingual title + summary + facts + frame.
    pub fn bark_body_with_header(&self) -> String {
        let state = match self.state.as_str() {
            "resolved" => "（已恢复）",
            "escalated" => "（已升级）",
            _ => "",
        };
        let mut lines = vec![format!("{} {}{}", self.level_icon(), self.title_zh, state)];
        if !self.title_en.is_empty() && self.title_en != self.title_zh {
            lines.push(self.title_en.clone());
        }
        if !self.summary_zh.is_empty() {
            lines.push(self.summary_zh.clone());
        }
        if let Some(action) = &self.action_zh {
            lines.push(format!("建议：{action}"));
        }
        for (key, value) in &self.facts {
            lines.push(format!("{key}: {value}"));
        }
        if !self.href.is_empty() {
            lines.push(self.href.clone());
        }
        lines.push(self.frame_line());
        lines.join("\n")
    }

    /// Telegram MarkdownV2 body. All dynamic content is escaped.
    pub fn telegram_markdown(&self) -> String {
        let state = match self.state.as_str() {
            "resolved" => " · 已恢复",
            "escalated" => " · 已升级",
            _ => "",
        };
        let mut out = format!(
            "{} *{}*{}\n",
            self.level_icon(),
            escape_markdown(&self.title_zh),
            escape_markdown(state),
        );
        if !self.summary_zh.is_empty() {
            out.push_str(&escape_markdown(&self.summary_zh));
            out.push('\n');
        }
        for (key, value) in &self.facts {
            out.push_str(&format!(
                "▸ {}: `{}`\n",
                escape_markdown(key),
                escape_markdown(value)
            ));
        }
        if let Some(action) = &self.action_zh {
            out.push_str(&format!("💡 {}\n", escape_markdown(action)));
        }
        out.push_str(&escape_markdown(&self.frame_line()));
        if !self.href.is_empty() {
            out.push_str(&format!(
                "\n[查看详情]({})",
                escape_markdown_url(&self.href)
            ));
        }
        out
    }

    /// HTML email body, dropped into the shared email card layout.
    pub fn email_body_html(&self) -> String {
        let level_color = match self.level {
            NoticeLevel::Action => "#dc2626",
            NoticeLevel::Attention => "#d97706",
            NoticeLevel::Record => "#2563eb",
        };
        let level_label = match self.level {
            NoticeLevel::Action => "需要处理",
            NoticeLevel::Attention => "值得关注",
            NoticeLevel::Record => "记录",
        };
        let state = match self.state.as_str() {
            "resolved" => " · 已恢复",
            "escalated" => " · 已升级",
            _ => "",
        };
        let facts = self
            .facts
            .iter()
            .map(|(key, value)| {
                format!(
                    "<tr><th align=\"left\" valign=\"top\" style=\"padding:8px 16px 8px 0;color:#475569;font-size:13px;font-weight:400\">{}</th><td align=\"right\" style=\"padding:8px 0;color:#0f172a;font-size:14px;word-break:break-all\">{}</td></tr>",
                    escape_html(key),
                    escape_html(value)
                )
            })
            .collect::<String>();
        let action_html = self
            .action_zh
            .as_ref()
            .map(|action| {
                format!(
                    "<p style=\"margin:16px 0 0;padding:10px 14px;border-left:3px solid #0052FF;background:#f8fafc;color:#334155;font-size:13px;line-height:1.6\">建议：{}</p>",
                    escape_html(action)
                )
            })
            .unwrap_or_default();
        let link_html = if self.href.is_empty() {
            String::new()
        } else {
            format!(
                "<a href=\"{}\" style=\"display:inline-block;margin-top:24px;padding:12px 20px;border-radius:8px;background:#2563eb;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;white-space:nowrap\">查看详情</a>",
                escape_html(&self.href)
            )
        };
        format!(
            "<p style=\"margin:0 0 4px;font-size:12px;font-weight:600;letter-spacing:.06em;color:{level_color}\">{level_label}{}</p>\
             <p style=\"margin:0 0 24px;color:#475569;font-size:15px;line-height:1.6\">{}</p>\
             <table role=\"presentation\" width=\"100%\" cellspacing=\"0\" cellpadding=\"0\">{facts}</table>\
             {action_html}{link_html}",
            escape_html(state),
            escape_html(&self.summary_zh),
        )
    }

    pub fn email_subject(&self) -> String {
        let state = match self.state.as_str() {
            "resolved" => "（已恢复）",
            _ => "",
        };
        format!("TokenSwitch: {}{state}", self.title_zh)
    }

    pub fn email_footer(&self) -> String {
        format!(
            "{} · {} · {}",
            BRAND,
            if self.region.is_empty() {
                "default region"
            } else {
                self.region.as_str()
            },
            self.domain
        )
    }

    /// Plain-text fallback for email clients without HTML.
    pub fn email_text(&self) -> String {
        let mut lines = vec![
            BRAND.to_string(),
            String::new(),
            self.title_zh.clone(),
            self.summary_zh.clone(),
        ];
        for (key, value) in &self.facts {
            lines.push(format!("{key}: {value}"));
        }
        if let Some(action) = &self.action_zh {
            lines.push(format!("建议：{action}"));
        }
        if !self.href.is_empty() {
            lines.push(format!("查看详情: {}", self.href));
        }
        lines.push(String::new());
        lines.push(self.email_footer());
        lines.join("\n")
    }

    fn frame_line(&self) -> String {
        let when = chrono::DateTime::from_timestamp(self.occurred_at, 0)
            .map(|value| {
                value
                    .with_timezone(&chrono::FixedOffset::east_opt(8 * 3600).unwrap())
                    .format("%m-%d %H:%M")
                    .to_string()
            })
            .unwrap_or_else(|| self.occurred_at.to_string());
        let region = if self.region.is_empty() {
            "default"
        } else {
            self.region.as_str()
        };
        format!("{BRAND} · {region} · {when} (UTC+8)")
    }
}

/// Pick the operator-meaningful facts for display. Internal bookkeeping keys
/// (ids, cursors, event keys) never reach a phone screen.
fn display_facts(facts: &serde_json::Value) -> Vec<(String, String)> {
    const SKIP: &[&str] = &[
        "clientEventId",
        "notificationEventKey",
        "reviewCaseId",
        "summary",
    ];
    let Some(object) = facts.as_object() else {
        return Vec::new();
    };
    object
        .iter()
        .filter(|(key, _)| !SKIP.contains(&key.as_str()))
        .filter(|(_, value)| value.is_string() || value.is_number() || value.is_boolean())
        .take(6)
        .map(|(key, value)| {
            let rendered = notification_kinds::fill("{v}", &serde_json::json!({ "v": value }));
            (fact_label(key), rendered)
        })
        .collect()
}

fn fact_label(key: &str) -> String {
    match key {
        "errorRate" => "错误率".into(),
        "rpm" => "每分钟请求".into(),
        "rateLimitPerMinute" => "每分钟限流".into(),
        "fdUsagePercent" => "FD 使用率".into(),
        "cpuPercent" => "CPU 使用率".into(),
        "memoryUsagePercent" => "内存使用率".into(),
        "diskUsagePercent" => "磁盘使用率".into(),
        "newErrors" => "新增错误".into(),
        "newTimeouts" => "新增超时".into(),
        "newStalls" => "新增停滞".into(),
        "newReleases" => "新增释放".into(),
        "newRejections" => "新增拒绝".into(),
        "total" => "累计".into(),
        "activeBridges" => "活跃桥接".into(),
        "pendingChannelOpens" => "待开通道".into(),
        "activeRequests" => "活跃请求".into(),
        "mismatches" => "不一致数".into(),
        "clockOffsetMs" => "时钟偏移(ms)".into(),
        "offsetSeconds" => "偏移(秒)".into(),
        "direction" => "方向".into(),
        "validSources" => "可用时间源".into(),
        "totalSources" => "时间源总数".into(),
        "clientLabel" => "Client".into(),
        other => other.to_string(),
    }
}

#[allow(dead_code)]
pub fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// Telegram MarkdownV2 escaping: every reserved byte outside an ASCII letter
/// or digit must be backslash-escaped.
#[allow(dead_code)]
pub fn escape_markdown(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 8);
    for ch in value.chars() {
        if matches!(
            ch,
            '_' | '*'
                | '['
                | ']'
                | '('
                | ')'
                | '~'
                | '`'
                | '>'
                | '#'
                | '+'
                | '-'
                | '='
                | '|'
                | '{'
                | '}'
                | '.'
                | '!'
        ) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn escape_markdown_url(value: &str) -> String {
    value.replace('\\', "\\\\").replace(')', "\\)")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn notice() -> ComposedNotice {
        ComposedNotice::for_alert(
            "llm_error_rate",
            "LLM request error rate",
            "firing",
            &json!({"errorRate": 0.32, "rpm": 18.0}),
            "https://router.example.com/metrics/?tab=alerts".into(),
            1_762_204_260,
            "japan".into(),
            "router.example.com".into(),
        )
    }

    #[test]
    fn legacy_recovery_uses_trigger_facts_and_handles_expired_history() {
        let old = alert_copy(
            "llm_error_rate",
            "",
            "resolved",
            &json!({"reason":"condition_cleared","trigger":{"errorRate":0.125,"rpm":3.2}}),
        );
        assert!(old.summary_zh.contains("12.5%"));
        assert!(old.summary_en.contains("3.2"));
        let expired = alert_copy(
            "llm_error_rate",
            "",
            "resolved",
            &json!({"reason":"condition_cleared"}),
        );
        assert_eq!(expired.summary_zh, "告警触发条件已解除。");
    }

    #[test]
    fn bark_title_names_the_alert() {
        let title = notice().bark_title();
        assert!(title.contains("LLM 请求错误率偏高"), "{title}");
        assert!(title.contains(BRAND));
        assert!(!title.contains("alert push"));
    }

    #[test]
    fn telegram_body_is_escaped_and_structured() {
        let body = notice().telegram_markdown();
        assert!(body.contains("*LLM 请求错误率偏高*"), "{body}");
        assert!(body.contains("错误率"), "{body}");
        assert!(body.contains("32%"), "{body}");
        assert!(body.contains("查看详情"), "{body}");
    }

    #[test]
    fn ssh_fd_copy_preserves_window_source_errno_and_process_total_after_recovery() {
        let trigger = json!({
            "newErrors":3,"total":41,"byOperation":{
                "sshAccept":{"emfile":1,"enfile":0},"forwardBind":{"emfile":0,"enfile":2},
                "forwardAccept":{"emfile":0,"enfile":0},"httpAccept":{"emfile":5,"enfile":0}
            }
        });
        let copy = alert_copy(
            "ssh_emfile",
            "",
            "resolved",
            &json!({"trigger":trigger, "reason":"condition_cleared"}),
        );
        assert!(copy.summary_zh.contains("SSH 主监听接入 1 次（EMFILE）"));
        assert!(copy.summary_zh.contains("转发监听绑定 2 次（ENFILE）"));
        assert!(copy.summary_zh.contains("累计 41 次"));
        assert!(copy.summary_en.contains("triggering sample"));
        let unknown = alert_copy(
            "ssh_emfile",
            "",
            "resolved",
            &json!({"reason":"condition_cleared"}),
        );
        assert!(!unknown.summary_zh.contains("次"));
    }

    #[test]
    fn resolved_state_marks_title() {
        let mut resolved = notice();
        resolved.state = "resolved".into();
        assert!(resolved.bark_title().contains("已恢复"));
        assert!(resolved.email_subject().contains("已恢复"));
    }

    #[test]
    fn unregistered_kind_falls_back_to_raw_title_quietly() {
        let legacy = ComposedNotice::for_alert(
            "legacy_unknown",
            "Legacy thing",
            "firing",
            &json!({}),
            String::new(),
            0,
            String::new(),
            "router.example.com".into(),
        );
        assert_eq!(legacy.level, NoticeLevel::Record);
        assert_eq!(legacy.title_zh, "Legacy thing");
    }

    #[test]
    fn internal_keys_never_render() {
        let with_ids = ComposedNotice::for_alert(
            "market_voucher_dispute",
            "Voucher",
            "firing",
            &json!({"clientEventId": "evt-1", "orderId": "ord-9", "summary": "x"}),
            String::new(),
            0,
            String::new(),
            "router.example.com".into(),
        );
        let keys: Vec<&str> = with_ids.facts.iter().map(|(key, _)| key.as_str()).collect();
        assert!(!keys.contains(&"clientEventId"));
        assert!(keys.contains(&"orderId"));
    }

    #[test]
    fn markdown_escapes_reserved_bytes() {
        assert_eq!(escape_markdown("a.b_c(d)"), "a\\.b\\_c\\(d\\)");
    }
}
