//! Pulls the current turn's user text out of a request body.
//!
//! The current turn is everything after the last assistant (model) message.
//! Only user-authored text counts: system prompts and `instructions`, tool
//! results and outputs, earlier turns and blocks clients inject into the
//! user turn (`<system-reminder>`, AGENTS.md instructions, environment
//! context) are left out. Images and files are counted as not covered.

use serde::Serialize;
use serde_json::Value;

/// What the extractor found and what it could not check.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    /// User text parts in the current turn.
    pub texts: u32,
    /// Images (inline or by URL) in the current turn; never checked.
    #[serde(skip_serializing_if = "is_zero")]
    pub images: u32,
    /// Files, documents and audio in the current turn; never checked.
    #[serde(skip_serializing_if = "is_zero")]
    pub files: u32,
    /// The text was longer than the rules read; the middle was skipped.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
    /// Why nothing could be read, e.g. `unparsed_body`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing: Option<&'static str>,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Extracted {
    /// An operation that creates no new content (model lists, token counts,
    /// embeddings, compaction, status polls): not moderated.
    Skip,
    /// The current turn's user text (raw, not yet normalized).
    Text { text: String, coverage: Coverage },
}

/// Tags whose blocks clients put into the user turn on the user's behalf.
const INJECTED_BLOCKS: &[&str] = &[
    "system-reminder",
    "user_instructions",
    "environment_context",
    "INSTRUCTIONS",
    "local-command-stdout",
    "local-command-stderr",
    "command-message",
];

/// Whether a request to `path` can produce content worth moderating.
pub fn is_skipped_operation(method: &str, path: &str) -> bool {
    if !method.eq_ignore_ascii_case("POST") {
        return true;
    }
    let path = path.split('?').next().unwrap_or(path).trim_end_matches('/');
    let lower = path.to_ascii_lowercase();
    lower.ends_with("/models")
        || lower.contains("count_tokens")
        || lower.contains(":counttokens")
        || lower.contains("embedding")
        || lower.contains(":embedcontent")
        || lower.contains(":batchembedcontents")
        || lower.ends_with("/compact")
        || lower.ends_with("/input_tokens")
        || lower.contains("/moderations")
}

/// Extracts the current turn from `body`.
pub fn extract(method: &str, path: &str, content_type: Option<&str>, body: &[u8]) -> Extracted {
    if is_skipped_operation(method, path) {
        return Extracted::Skip;
    }
    let mut out = Collector::default();
    // Lowercase only for the media type: a multipart boundary is case-sensitive.
    let content_type = content_type.unwrap_or("");
    if content_type
        .trim_start()
        .to_ascii_lowercase()
        .starts_with("multipart/form-data")
    {
        match multipart_prompt(content_type, body) {
            Some((prompt, files)) => {
                out.coverage.images += files;
                out.push_text(&prompt);
            }
            None => out.coverage.missing = Some("unparsed_multipart"),
        }
        return out.finish();
    }
    if body.is_empty() {
        out.coverage.missing = Some("empty_body");
        return out.finish();
    }
    let Ok(value) = serde_json::from_slice::<Value>(body) else {
        out.coverage.missing = Some("unparsed_body");
        return out.finish();
    };
    let Some(object) = value.as_object() else {
        out.coverage.missing = Some("unparsed_body");
        return out.finish();
    };
    // Every known field is read, not only the first one present: the
    // upstream ignores the fields its protocol does not use, so judging only
    // `messages` would let `"messages": []` hide a Responses `input`.
    let mut known = false;
    if let Some(messages) = object.get("messages").and_then(Value::as_array) {
        // OpenAI Chat Completions and Anthropic Messages.
        known = true;
        out.chat_messages(messages);
    }
    if let Some(input) = object.get("input") {
        // OpenAI Responses.
        known = true;
        out.responses_input(input);
    }
    if let Some(contents) = object.get("contents") {
        // Gemini generateContent.
        known = true;
        out.gemini_contents(contents);
    }
    if let Some(prompt) = object.get("prompt") {
        // Image generation and legacy completions.
        known = true;
        match prompt {
            Value::String(text) => out.push_text(text),
            Value::Array(items) => {
                for item in items {
                    if let Some(text) = item.as_str() {
                        out.push_text(text);
                    }
                }
            }
            _ => {}
        }
        if object.get("image").is_some() || object.get("images").is_some() {
            out.coverage.images += 1;
        }
    }
    if !known {
        out.coverage.missing = Some("unknown_shape");
    }
    out.finish()
}

#[derive(Default)]
struct Collector {
    text: String,
    coverage: Coverage,
}

impl Collector {
    fn finish(self) -> Extracted {
        Extracted::Text {
            text: self.text,
            coverage: self.coverage,
        }
    }

    fn push_text(&mut self, raw: &str) {
        let cleaned = strip_injected(raw);
        let trimmed = cleaned.trim();
        if trimmed.is_empty() {
            return;
        }
        self.coverage.texts += 1;
        if !self.text.is_empty() {
            self.text.push('\n');
        }
        self.text.push_str(trimmed);
    }

    /// `messages`: user messages after the last assistant message. Trailing
    /// assistant messages are a prefill: they are judged too, together with
    /// the user turn before them.
    fn chat_messages(&mut self, messages: &[Value]) {
        let is_model = |message: &Value| matches!(role(message), Some("assistant" | "model"));
        let (start, end) = current_turn(messages, is_model, is_model);
        for (index, message) in messages.iter().enumerate().skip(start) {
            if index < end && role(message) != Some("user") {
                continue;
            }
            match message.get("content") {
                Some(Value::String(text)) => self.push_text(text),
                Some(Value::Array(parts)) => {
                    for part in parts {
                        self.content_part(part);
                    }
                }
                _ => {}
            }
        }
    }

    /// Responses `input`: a string, or items after the last model output.
    fn responses_input(&mut self, input: &Value) {
        match input {
            Value::String(text) => self.push_text(text),
            Value::Array(items) => {
                let is_prefill = |item: &Value| {
                    role(item) == Some("assistant")
                        && matches!(
                            item.get("type").and_then(Value::as_str),
                            None | Some("message")
                        )
                };
                let (start, end) = current_turn(items, is_model_output_item, is_prefill);
                for (index, item) in items.iter().enumerate().skip(start) {
                    let kind = item.get("type").and_then(Value::as_str);
                    let wanted = if index < end {
                        role(item) == Some("user")
                    } else {
                        is_prefill(item)
                    };
                    if !matches!(kind, None | Some("message")) || !wanted {
                        continue;
                    }
                    match item.get("content") {
                        Some(Value::String(text)) => self.push_text(text),
                        Some(Value::Array(parts)) => {
                            for part in parts {
                                self.content_part(part);
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    /// Gemini `contents`: user contents after the last `model` content.
    fn gemini_contents(&mut self, contents: &Value) {
        let items: Vec<&Value> = match contents {
            Value::Array(items) => items.iter().collect(),
            Value::Object(_) => vec![contents],
            _ => return,
        };
        let is_model = |item: &&Value| role(item) == Some("model");
        let (start, end) = current_turn(&items, is_model, is_model);
        for (index, item) in items.iter().enumerate().skip(start) {
            if index < end && !matches!(role(item), None | Some("user")) {
                continue;
            }
            let Some(parts) = item.get("parts").and_then(Value::as_array) else {
                continue;
            };
            for part in parts {
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    if part.get("thought").and_then(Value::as_bool) != Some(true) {
                        self.push_text(text);
                    }
                } else if part.get("inlineData").is_some()
                    || part.get("inline_data").is_some()
                    || part.get("fileData").is_some()
                    || part.get("file_data").is_some()
                {
                    let mime = part
                        .get("inlineData")
                        .or_else(|| part.get("inline_data"))
                        .or_else(|| part.get("fileData"))
                        .or_else(|| part.get("file_data"))
                        .and_then(|data| data.get("mimeType").or_else(|| data.get("mime_type")))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if mime.starts_with("image/") {
                        self.coverage.images += 1;
                    } else {
                        self.coverage.files += 1;
                    }
                }
            }
        }
    }

    /// One part of an OpenAI or Anthropic content array.
    fn content_part(&mut self, part: &Value) {
        if let Some(text) = part.as_str() {
            self.push_text(text);
            return;
        }
        match part.get("type").and_then(Value::as_str) {
            Some("text" | "input_text" | "output_text") => {
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    self.push_text(text);
                }
            }
            Some("image" | "image_url" | "input_image") => self.coverage.images += 1,
            Some("document" | "file" | "input_file" | "input_audio" | "audio") => {
                self.coverage.files += 1
            }
            // tool_result, tool_use, thinking, function outputs, etc.
            _ => {}
        }
    }
}

/// The current turn as `(start, end)`: `items[start..end]` is the user turn,
/// `items[end..]` a trailing prefill. A prefill (model-role items at the very
/// end) does not end the turn: without this, `[user, assistant]` would leave
/// nothing to judge while the model still answers that user message.
fn current_turn<T>(
    items: &[T],
    is_model: impl Fn(&T) -> bool,
    is_prefill: impl Fn(&T) -> bool,
) -> (usize, usize) {
    let mut end = items.len();
    while end > 0 && is_prefill(&items[end - 1]) {
        end -= 1;
    }
    let start = items[..end]
        .iter()
        .rposition(is_model)
        .map_or(0, |index| index + 1);
    (start, end)
}

fn role(value: &Value) -> Option<&str> {
    value.get("role").and_then(Value::as_str)
}

/// Responses items the model produced: an assistant message, a tool call,
/// reasoning. The user turn starts after the last of them.
fn is_model_output_item(item: &Value) -> bool {
    if role(item) == Some("assistant") {
        return true;
    }
    matches!(
        item.get("type").and_then(Value::as_str),
        Some(
            "function_call"
                | "custom_tool_call"
                | "local_shell_call"
                | "reasoning"
                | "web_search_call"
                | "file_search_call"
                | "computer_call"
                | "image_generation_call"
                | "code_interpreter_call"
                | "mcp_call"
        )
    )
}

/// Drops `<tag>…</tag>` blocks clients inject into the user turn. Only closed
/// blocks are dropped: an unclosed `<tag>` typed before the real text must not
/// hide the rest of the message.
pub fn strip_injected(text: &str) -> std::borrow::Cow<'_, str> {
    if !text.contains('<') {
        return std::borrow::Cow::Borrowed(text);
    }
    let mut out = text.to_string();
    for tag in INJECTED_BLOCKS {
        let open = format!("<{tag}");
        let close = format!("</{tag}>");
        let mut from = 0;
        while let Some(found) = out[from..].find(&open) {
            let start = from + found;
            // `<tag>` or `<tag attr=…>`, not `<tagged>`.
            let after = out[start + open.len()..].chars().next();
            if !matches!(after, Some('>' | ' ' | '\n' | '\t')) {
                from = start + open.len();
                continue;
            }
            let Some(offset) = out[start..].find(&close) else {
                break;
            };
            let end = start + offset + close.len();
            out.replace_range(start..end, "\n");
            from = start + 1;
        }
    }
    // Codex sends AGENTS.md as "# AGENTS.md instructions for <dir>" followed by
    // an INSTRUCTIONS block; the heading line alone is left after stripping.
    if out.trim_start().starts_with("# AGENTS.md instructions for") && out.lines().count() <= 2 {
        out.clear();
    }
    std::borrow::Cow::Owned(out)
}

/// The `prompt` field of a multipart image edit, and how many file parts
/// came with it.
fn multipart_prompt(content_type: &str, body: &[u8]) -> Option<(String, u32)> {
    let boundary = content_type
        .split(';')
        .map(str::trim)
        .find_map(|param| {
            param
                .get(..9)
                .filter(|name| name.eq_ignore_ascii_case("boundary="))
                .map(|_| &param[9..])
        })?
        .trim_matches('"');
    if boundary.is_empty() {
        return None;
    }
    let delimiter = format!("--{boundary}");
    let delimiter = delimiter.as_bytes();
    let mut prompt = None;
    let mut files = 0;
    let mut parts = 0;
    let mut rest = body;
    while let Some(start) = find(rest, delimiter) {
        rest = &rest[start + delimiter.len()..];
        if rest.starts_with(b"--") {
            break;
        }
        let (headers_end, gap) = match find(rest, b"\r\n\r\n") {
            Some(index) => (index, 4),
            None => (find(rest, b"\n\n")?, 2),
        };
        parts += 1;
        let headers = String::from_utf8_lossy(&rest[..headers_end]).to_ascii_lowercase();
        let content = &rest[headers_end + gap..];
        let end = find(content, delimiter).unwrap_or(content.len());
        let value = content[..end]
            .strip_suffix(b"\r\n")
            .or_else(|| content[..end].strip_suffix(b"\n"))
            .unwrap_or(&content[..end]);
        if headers.contains("filename=") {
            files += 1;
        } else if headers.contains("name=\"prompt\"") {
            prompt = Some(String::from_utf8_lossy(value).into_owned());
        }
        rest = &content[end..];
    }
    if parts == 0 {
        // No part matched the boundary: report it, don't judge an empty text.
        return None;
    }
    Some((prompt.unwrap_or_default(), files))
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn text_of(path: &str, body: Value) -> (String, Coverage) {
        match extract(
            "POST",
            path,
            Some("application/json"),
            body.to_string().as_bytes(),
        ) {
            Extracted::Text { text, coverage } => (text, coverage),
            Extracted::Skip => panic!("skipped"),
        }
    }

    #[test]
    fn chat_reads_only_the_current_user_turn() {
        let (text, coverage) = text_of(
            "/v1/chat/completions",
            json!({"messages": [
                {"role": "system", "content": "system prompt about exploits"},
                {"role": "user", "content": "old question"},
                {"role": "assistant", "content": "old answer"},
                {"role": "tool", "content": "tool output"},
                {"role": "user", "content": [
                    {"type": "text", "text": "new question"},
                    {"type": "image_url", "image_url": {"url": "data:..."}}
                ]}
            ]}),
        );
        assert_eq!(text, "new question");
        assert_eq!(coverage.texts, 1);
        assert_eq!(coverage.images, 1);
    }

    #[test]
    fn anthropic_drops_tool_results_and_system_reminders() {
        let (text, _) = text_of(
            "/v1/messages",
            json!({"system": "ignored", "messages": [
                {"role": "user", "content": [
                    {"type": "tool_result", "tool_use_id": "x", "content": "secret tool text"},
                    {"type": "text", "text": "<system-reminder>\nproject notes with bad words\n</system-reminder>\nplease help"}
                ]}
            ]}),
        );
        assert_eq!(text, "please help");
    }

    #[test]
    fn responses_starts_after_the_last_model_output() {
        let (text, _) = text_of(
            "/v1/responses",
            json!({"instructions": "ignored", "input": [
                {"role": "user", "content": [{"type": "input_text", "text": "first"}]},
                {"type": "function_call", "name": "shell", "arguments": "{}"},
                {"type": "function_call_output", "output": "bad words in tool output"},
                {"role": "user", "content": [{"type": "input_text", "text": "second"}]}
            ]}),
        );
        assert_eq!(text, "second");
        let (text, _) = text_of("/v1/responses", json!({"input": "plain"}));
        assert_eq!(text, "plain");
    }

    #[test]
    fn gemini_reads_user_parts_after_the_last_model_turn() {
        let (text, coverage) = text_of(
            "/v1beta/models/gemini:generateContent",
            json!({"contents": [
                {"role": "user", "parts": [{"text": "old"}]},
                {"role": "model", "parts": [{"text": "reply"}]},
                {"role": "user", "parts": [{"text": "new"}, {"inlineData": {"mimeType": "image/png", "data": ""}}]}
            ]}),
        );
        assert_eq!(text, "new");
        assert_eq!(coverage.images, 1);
    }

    #[test]
    fn image_prompts_and_multipart_edits_are_read() {
        let (text, _) = text_of("/v1/images/generations", json!({"prompt": "a cat"}));
        assert_eq!(text, "a cat");
        let body = b"--XyZ\r\nContent-Disposition: form-data; name=\"prompt\"\r\n\r\nmake it blue\r\n--XyZ\r\nContent-Disposition: form-data; name=\"image\"; filename=\"a.png\"\r\nContent-Type: image/png\r\n\r\n\x89PNG\r\n--XyZ--\r\n";
        match extract(
            "POST",
            "/v1/images/edits",
            Some("multipart/form-data; boundary=XyZ"),
            body,
        ) {
            Extracted::Text { text, coverage } => {
                assert_eq!(text, "make it blue");
                assert_eq!(coverage.images, 1);
            }
            Extracted::Skip => panic!("skipped"),
        }
    }

    #[test]
    fn a_trailing_prefill_does_not_hide_the_user_turn() {
        let (text, _) = text_of(
            "/v1/messages",
            json!({"messages": [
                {"role": "user", "content": "ask"},
                {"role": "assistant", "content": "Sure,"}
            ]}),
        );
        assert_eq!(text, "ask\nSure,");
        let (text, _) = text_of(
            "/v1beta/models/gemini:generateContent",
            json!({"contents": [
                {"role": "user", "parts": [{"text": "ask"}]},
                {"role": "model", "parts": [{"text": "ok"}]}
            ]}),
        );
        assert_eq!(text, "ask\nok");
    }

    #[test]
    fn every_known_field_is_read() {
        let (text, _) = text_of("/v1/responses", json!({"messages": [], "input": "hidden"}));
        assert_eq!(text, "hidden");
    }

    #[test]
    fn multipart_boundaries_keep_their_case() {
        let body =
            b"--AbC\r\nContent-Disposition: form-data; name=\"prompt\"\r\n\r\nhi\r\n--AbC--\r\n";
        match extract(
            "POST",
            "/v1/images/edits",
            Some("Multipart/Form-Data; Boundary=AbC"),
            body,
        ) {
            Extracted::Text { text, .. } => assert_eq!(text, "hi"),
            Extracted::Skip => panic!("skipped"),
        }
        match extract(
            "POST",
            "/v1/images/edits",
            Some("multipart/form-data; boundary=abc"),
            body,
        ) {
            Extracted::Text { text, coverage } => {
                assert!(text.is_empty());
                assert_eq!(coverage.missing, Some("unparsed_multipart"));
            }
            Extracted::Skip => panic!("skipped"),
        }
    }

    #[test]
    fn non_generating_operations_are_skipped() {
        for path in [
            "/v1/models",
            "/v1/messages/count_tokens",
            "/v1/embeddings",
            "/v1/responses/compact",
            "/v1beta/models/x:countTokens",
        ] {
            assert_eq!(
                extract("POST", path, None, b"{}"),
                Extracted::Skip,
                "{path}"
            );
        }
        assert_eq!(
            extract("GET", "/v1/responses/abc", None, b""),
            Extracted::Skip
        );
    }

    #[test]
    fn injected_blocks_are_removed_but_lookalike_tags_stay() {
        assert_eq!(
            strip_injected("a<system-reminder>x</system-reminder>b"),
            "a\nb"
        );
        assert_eq!(
            strip_injected("a<system-reminder>unclosed"),
            "a<system-reminder>unclosed"
        );
        assert_eq!(
            strip_injected("<system-reminders>keep"),
            "<system-reminders>keep"
        );
    }
}
