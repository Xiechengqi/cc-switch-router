import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_DECLARATION_HEADER,
  agentAccessSnippets,
  agentEntryBase,
  agentPathBase,
  AGY_OPENAI_GATEWAY_BASE_SUFFIX,
} from "./agent-access";
import { AGENT_KEYS } from "./model-routing";

const entry = "https://api.example.test";
const byId = (agent: Parameters<typeof agentAccessSnippets>[0]) =>
  new Map(agentAccessSnippets(agent, entry).map(snippet => [snippet.id, snippet]));

test("the entry base drops trailing slashes and an empty entry gives no snippets", () => {
  assert.equal(agentEntryBase(" https://api.example.test/// "), entry);
  assert.equal(agentPathBase(`${entry}/`, "pi"), `${entry}/agent/pi`);
  for (const agent of AGENT_KEYS) assert.deepEqual(agentAccessSnippets(agent, "  "), []);
  const trailing = agentAccessSnippets("codex", `${entry}/`);
  assert.equal(trailing[0].baseUrl, `${entry}/agent/codex/v1`);
});

test("every Agent has path snippets, ids are unique and the code carries its base URL", () => {
  for (const agent of AGENT_KEYS) {
    const snippets = agentAccessSnippets(agent, entry);
    assert.ok(snippets.some(snippet => snippet.form === "path"), agent);
    assert.equal(new Set(snippets.map(snippet => snippet.id)).size, snippets.length, agent);
    for (const snippet of snippets) {
      assert.ok(snippet.code.includes(snippet.baseUrl), snippet.id);
      if (snippet.form === "path") assert.ok(snippet.baseUrl.startsWith(`${entry}/agent/${agent}`), snippet.id);
      if (snippet.versionSegment === "none") assert.doesNotMatch(snippet.baseUrl, /\/v1(beta)?$/, snippet.id);
    }
  }
});

test("Claude Code, agy and pi's Anthropic API must not add /v1", () => {
  const claude = byId("claude-code");
  assert.equal(claude.get("claude-code:path:ANTHROPIC_BASE_URL")?.baseUrl, `${entry}/agent/claude-code`);
  assert.ok(claude.get("claude-code:path:ANTHROPIC_BASE_URL")?.notes.includes("noVersion"));

  const pi = byId("pi").get("pi:path:anthropic-messages");
  assert.equal(pi?.baseUrl, `${entry}/agent/pi`);
  assert.deepEqual(pi?.notes, ["noVersionPi"]);

  const agy = agentAccessSnippets("agy", entry);
  assert.ok(agy.every(snippet => snippet.form === "path"), "Gemini API key mode cannot send headers");
  assert.equal(agy.find(snippet => snippet.variant === "GEMINI_API_KEY")?.baseUrl, `${entry}/agent/agy`);
  assert.equal(agy.find(snippet => snippet.variant === "gateway genai")?.baseUrl, `${entry}/agent/agy`);
});

test("the agy OpenAI gateway base is the prefix plus the shared suffix", () => {
  assert.equal(AGY_OPENAI_GATEWAY_BASE_SUFFIX, "");
  const openai = agentAccessSnippets("agy", entry).find(snippet => snippet.variant === "gateway openai");
  assert.equal(openai?.baseUrl, `${entry}/agent/agy${AGY_OPENAI_GATEWAY_BASE_SUFFIX}`);
  assert.equal(openai?.baseUrl, `${entry}/agent/agy`);
  assert.match(openai?.code || "", /AGY_LLM_GATEWAY_WIRE_PROTOCOL="openai"/);
});

test("OpenAI-style clients keep /v1 and Google clients use /v1beta", () => {
  assert.equal(byId("codex").get("codex:path:responses")?.baseUrl, `${entry}/agent/codex/v1`);
  assert.equal(byId("grok").get("grok:path:responses")?.baseUrl, `${entry}/agent/grok/v1`);
  assert.equal(byId("grok").get("grok:path:messages")?.baseUrl, `${entry}/agent/grok/v1`);
  const opencode = byId("opencode");
  assert.equal(opencode.get("opencode:path:@ai-sdk/anthropic")?.baseUrl, `${entry}/agent/opencode/v1`);
  assert.equal(opencode.get("opencode:path:@ai-sdk/openai")?.baseUrl, `${entry}/agent/opencode/v1`);
  assert.equal(opencode.get("opencode:path:@ai-sdk/google")?.baseUrl, `${entry}/agent/opencode/v1beta`);
  const pi = byId("pi");
  assert.equal(pi.get("pi:path:openai-responses")?.baseUrl, `${entry}/agent/pi/v1`);
  assert.equal(pi.get("pi:path:openai-completions")?.baseUrl, `${entry}/agent/pi/v1`);
  assert.equal(pi.get("pi:path:google-generative-ai")?.baseUrl, `${entry}/agent/pi/v1beta`);
  assert.ok(pi.get("pi:path:google-generative-ai")?.notes.includes("v1beta"));
});

test("header forms use the plain entry and declare the Agent", () => {
  const headers = AGENT_KEYS.flatMap(agent => agentAccessSnippets(agent, entry).filter(snippet => snippet.form === "header"));
  assert.deepEqual(headers.map(snippet => snippet.agentKey).sort(), ["claude-code", "codex", "grok", "opencode", "pi"]);
  for (const snippet of headers) {
    assert.ok(snippet.code.includes(AGENT_DECLARATION_HEADER), snippet.id);
    assert.ok(snippet.code.includes(snippet.agentKey), snippet.id);
    assert.ok(!snippet.baseUrl.includes("/agent/"), snippet.id);
  }
  assert.match(byId("claude-code").get("claude-code:header:ANTHROPIC_CUSTOM_HEADERS")?.code || "",
    /export ANTHROPIC_CUSTOM_HEADERS="x-tokenswitch-agent: claude-code"/);
  assert.match(byId("codex").get("codex:header:http_headers")?.code || "", /http_headers = \{ "x-tokenswitch-agent" = "codex" \}/);
  assert.match(byId("grok").get("grok:header:extra_headers")?.code || "", /extra_headers = /);
  assert.equal(byId("claude-code").get("claude-code:header:ANTHROPIC_CUSTOM_HEADERS")?.baseUrl, entry);
});
