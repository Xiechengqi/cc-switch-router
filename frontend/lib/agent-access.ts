// Plan §8: how each CLI reaches the unified entry for its Agent layer.
//
// Every snippet is built from the Router's `apiBaseUrl` and uses placeholders
// for the API key and model, never the user's real key. The recommended form
// is the `/agent/<key>` path prefix; the `x-tokenswitch-agent` header form is
// offered only where the CLI can send custom headers on every request.
//
// The version segment is where these configs most often go wrong, so every
// snippet records it, and the ones that must NOT end in `/v1` say so.
import type { AgentKey } from "@/lib/types";
import type { ModelRoutingProtocol } from "@/lib/model-routing";

/**
 * agy's `openai` gateway wire protocol appends `/v1/chat/completions` itself
 * (binary analysis of `buildGatewayHTTPRequest`), so its base carries no
 * version segment. Adding `/v1` here would also break the `genai` mode.
 */
export const AGY_OPENAI_GATEWAY_BASE_SUFFIX = "" as "" | "/v1";
export const AGENT_DECLARATION_HEADER = "x-tokenswitch-agent";
/** Placeholders shown in snippets; the user substitutes their own values. */
export const AGENT_ACCESS_API_KEY_ENV = "TOKENSWITCH_API_KEY";
export const AGENT_ACCESS_API_KEY_PLACEHOLDER = "<YOUR_API_KEY>";
export const AGENT_ACCESS_MODEL_PLACEHOLDER = "<MODEL>";
export const AGENT_ACCESS_PROVIDER_ID = "tokenswitch";

export type AgentAccessForm = "path" | "header";
export type AgentAccessVersionSegment = "none" | "v1" | "v1beta";
export type AgentAccessLanguage = "shell" | "toml" | "json";
/** Notes the UI translates (`modelHub.agent.access.note.*`). */
export type AgentAccessNote = "noVersion" | "noVersionPi" | "v1beta" | "httpsOnly" | "agyGeminiSettings";

export type AgentAccessSnippet = {
  /** Stable across renders, e.g. `pi:path:anthropic-messages`. */
  id: string;
  agentKey: AgentKey;
  form: AgentAccessForm;
  protocol: ModelRoutingProtocol;
  /** Technical name of the variant (wire protocol, npm package, env mode). */
  variant: string;
  /** Where the snippet goes; null for shell environment variables. */
  file: string | null;
  language: AgentAccessLanguage;
  /** The base URL the CLI is given. */
  baseUrl: string;
  versionSegment: AgentAccessVersionSegment;
  notes: AgentAccessNote[];
  code: string;
};

/** `apiBaseUrl` without trailing slashes. */
export function agentEntryBase(apiBaseUrl: string): string {
  return apiBaseUrl.trim().replace(/\/+$/, "");
}

/** `<entry>/agent/<key>`: the prefix the Router strips before routing. */
export function agentPathBase(apiBaseUrl: string, agentKey: AgentKey): string {
  return `${agentEntryBase(apiBaseUrl)}/agent/${agentKey}`;
}

function withVersion(base: string, segment: AgentAccessVersionSegment) {
  return segment === "none" ? base : `${base}/${segment}`;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);
const tomlString = (value: string) => JSON.stringify(value);

type Spec = Omit<AgentAccessSnippet, "id" | "agentKey" | "baseUrl" | "code" | "notes"> & {
  notes?: AgentAccessNote[];
  render: (baseUrl: string) => string;
};

function claudeCodeSpecs(): Spec[] {
  const env = (baseUrl: string, header: boolean) => [
    `export ANTHROPIC_BASE_URL=${tomlString(baseUrl)}`,
    `export ANTHROPIC_AUTH_TOKEN=${tomlString(AGENT_ACCESS_API_KEY_PLACEHOLDER)}`,
    // A shell variable, not settings.json: routing headers from project or
    // managed settings need the user's confirmation in Claude Code.
    ...(header ? [`export ANTHROPIC_CUSTOM_HEADERS=${tomlString(`${AGENT_DECLARATION_HEADER}: claude-code`)}`] : []),
    "claude",
  ].join("\n");
  return [
    { form: "path", protocol: "claude", variant: "ANTHROPIC_BASE_URL", file: null, language: "shell",
      versionSegment: "none", notes: ["noVersion"], render: baseUrl => env(baseUrl, false) },
    { form: "header", protocol: "claude", variant: "ANTHROPIC_CUSTOM_HEADERS", file: null, language: "shell",
      versionSegment: "none", notes: ["noVersion"], render: baseUrl => env(baseUrl, true) },
  ];
}

function codexSpecs(): Spec[] {
  const toml = (baseUrl: string, header: boolean) => [
    `model_provider = ${tomlString(AGENT_ACCESS_PROVIDER_ID)}`,
    `model = ${tomlString(AGENT_ACCESS_MODEL_PLACEHOLDER)}`,
    "",
    `[model_providers.${AGENT_ACCESS_PROVIDER_ID}]`,
    `name = "TokenSwitch Router"`,
    `base_url = ${tomlString(baseUrl)}`,
    `wire_api = "responses"`,
    `env_key = ${tomlString(AGENT_ACCESS_API_KEY_ENV)}`,
    ...(header ? [`http_headers = { ${tomlString(AGENT_DECLARATION_HEADER)} = "codex" }`] : []),
  ].join("\n");
  return [
    { form: "path", protocol: "codex", variant: "responses", file: "~/.codex/config.toml", language: "toml",
      versionSegment: "v1", render: baseUrl => toml(baseUrl, false) },
    { form: "header", protocol: "codex", variant: "http_headers", file: "~/.codex/config.toml", language: "toml",
      versionSegment: "v1", render: baseUrl => toml(baseUrl, true) },
  ];
}

function grokSpecs(): Spec[] {
  // Grok joins `messages` (not `v1/messages`) onto the base, so the Messages
  // backend keeps `/v1` like the OpenAI-compatible ones.
  const toml = (baseUrl: string, backend: "responses" | "messages", header: boolean) => [
    `[model_providers.${AGENT_ACCESS_PROVIDER_ID}]`,
    `base_url = ${tomlString(baseUrl)}`,
    `api_backend = ${tomlString(backend)}`,
    `env_key = ${tomlString(AGENT_ACCESS_API_KEY_ENV)}`,
    ...(header ? [`extra_headers = { ${tomlString(AGENT_DECLARATION_HEADER)} = "grok" }`] : []),
    "",
    `[model.${AGENT_ACCESS_PROVIDER_ID}]`,
    `model = ${tomlString(AGENT_ACCESS_MODEL_PLACEHOLDER)}`,
    `model_provider = ${tomlString(AGENT_ACCESS_PROVIDER_ID)}`,
  ].join("\n");
  return [
    { form: "path", protocol: "codex", variant: "responses", file: "~/.grok/config.toml", language: "toml",
      versionSegment: "v1", render: baseUrl => toml(baseUrl, "responses", false) },
    { form: "path", protocol: "claude", variant: "messages", file: "~/.grok/config.toml", language: "toml",
      versionSegment: "v1", render: baseUrl => toml(baseUrl, "messages", false) },
    { form: "header", protocol: "codex", variant: "extra_headers", file: "~/.grok/config.toml", language: "toml",
      versionSegment: "v1", render: baseUrl => toml(baseUrl, "responses", true) },
  ];
}

function agySpecs(): Spec[] {
  // Path prefix only: Gemini API key mode cannot send custom headers, and the
  // prefix works in both modes. agy adds its own version segment.
  return [
    { form: "path", protocol: "gemini", variant: "GEMINI_API_KEY", file: null, language: "shell",
      versionSegment: "none", notes: ["noVersion", "agyGeminiSettings"], render: baseUrl => [
        `export GEMINI_API_KEY=${tomlString(AGENT_ACCESS_API_KEY_PLACEHOLDER)}`,
        `export GOOGLE_GEMINI_BASE_URL=${tomlString(baseUrl)}`,
        "agy",
      ].join("\n") },
    { form: "path", protocol: "gemini", variant: "gateway genai", file: null, language: "shell",
      versionSegment: "none", notes: ["noVersion", "httpsOnly"], render: baseUrl => [
        `export AGY_LLM_GATEWAY_URL=${tomlString(baseUrl)}`,
        `export AGY_LLM_GATEWAY_WIRE_PROTOCOL="genai"`,
        `export AGY_LLM_GATEWAY_HEADERS=${tomlString(`Authorization: Bearer ${AGENT_ACCESS_API_KEY_PLACEHOLDER}`)}`,
        "agy",
      ].join("\n") },
    // The suffix is "" or "/v1"; `baseUrl` is `<entry>/agent/agy` plus it.
    { form: "path", protocol: "codex", variant: "gateway openai", file: null, language: "shell",
      versionSegment: AGY_OPENAI_GATEWAY_BASE_SUFFIX === "/v1" ? "v1" : "none",
      notes: AGY_OPENAI_GATEWAY_BASE_SUFFIX ? ["httpsOnly"] : ["noVersion", "httpsOnly"],
      render: baseUrl => [
        `export AGY_LLM_GATEWAY_URL=${tomlString(baseUrl)}`,
        `export AGY_LLM_GATEWAY_WIRE_PROTOCOL="openai"`,
        `export AGY_LLM_GATEWAY_HEADERS=${tomlString(`Authorization: Bearer ${AGENT_ACCESS_API_KEY_PLACEHOLDER}`)}`,
        "agy",
      ].join("\n") },
  ];
}

const OPENCODE_PACKAGES: Record<ModelRoutingProtocol, { npm: string; segment: AgentAccessVersionSegment }> = {
  claude: { npm: "@ai-sdk/anthropic", segment: "v1" },
  codex: { npm: "@ai-sdk/openai", segment: "v1" },
  gemini: { npm: "@ai-sdk/google", segment: "v1beta" },
};

function openCodeSpecs(): Spec[] {
  const config = (baseUrl: string, npm: string, header: boolean) => json({
    $schema: "https://opencode.ai/config.json",
    provider: {
      [AGENT_ACCESS_PROVIDER_ID]: {
        npm,
        name: "TokenSwitch Router",
        options: {
          baseURL: baseUrl,
          apiKey: `{env:${AGENT_ACCESS_API_KEY_ENV}}`,
          ...(header ? { headers: { [AGENT_DECLARATION_HEADER]: "opencode" } } : {}),
        },
        models: { [AGENT_ACCESS_MODEL_PLACEHOLDER]: {} },
      },
    },
  });
  const specs: Spec[] = (["claude", "codex", "gemini"] as const).map(protocol => {
    const { npm, segment } = OPENCODE_PACKAGES[protocol];
    return { form: "path", protocol, variant: npm, file: "opencode.json", language: "json", versionSegment: segment,
      notes: segment === "v1beta" ? ["v1beta"] : [], render: (baseUrl: string) => config(baseUrl, npm, false) } satisfies Spec;
  });
  specs.push({ form: "header", protocol: "claude", variant: "headers", file: "opencode.json", language: "json",
    versionSegment: "v1", render: baseUrl => config(baseUrl, OPENCODE_PACKAGES.claude.npm, true) });
  return specs;
}

const PI_APIS: Array<{ api: string; protocol: ModelRoutingProtocol; segment: AgentAccessVersionSegment }> = [
  { api: "anthropic-messages", protocol: "claude", segment: "none" },
  { api: "openai-responses", protocol: "codex", segment: "v1" },
  { api: "openai-completions", protocol: "codex", segment: "v1" },
  { api: "google-generative-ai", protocol: "gemini", segment: "v1beta" },
];

function piSpecs(): Spec[] {
  const config = (baseUrl: string, api: string, header: boolean) => json({
    providers: {
      [AGENT_ACCESS_PROVIDER_ID]: {
        baseUrl,
        api,
        apiKey: `$${AGENT_ACCESS_API_KEY_ENV}`,
        ...(header ? { headers: { [AGENT_DECLARATION_HEADER]: "pi" } } : {}),
        models: [{ id: AGENT_ACCESS_MODEL_PLACEHOLDER }],
      },
    },
  });
  const specs: Spec[] = PI_APIS.map(({ api, protocol, segment }) => ({
    form: "path", protocol, variant: api, file: "~/.pi/agent/models.json", language: "json", versionSegment: segment,
    // pi's own Anthropic example ends in `/v1`, which would build `/v1/v1/messages`.
    notes: segment === "none" ? ["noVersionPi"] : segment === "v1beta" ? ["v1beta"] : [],
    render: (baseUrl: string) => config(baseUrl, api, false),
  }) satisfies Spec);
  specs.push({ form: "header", protocol: "codex", variant: "headers", file: "~/.pi/agent/models.json", language: "json",
    versionSegment: "v1", render: baseUrl => config(baseUrl, "openai-responses", true) });
  return specs;
}

const SPECS: Record<AgentKey, () => Spec[]> = {
  "claude-code": claudeCodeSpecs,
  codex: codexSpecs,
  grok: grokSpecs,
  agy: agySpecs,
  opencode: openCodeSpecs,
  pi: piSpecs,
};

/** Path-prefix snippets first, then the header form where the CLI supports it. */
export function agentAccessSnippets(agentKey: AgentKey, apiBaseUrl: string): AgentAccessSnippet[] {
  const entry = agentEntryBase(apiBaseUrl);
  if (!entry) return [];
  const prefix = agentPathBase(entry, agentKey);
  return SPECS[agentKey]().map(({ render, notes, ...spec }) => {
    const root = spec.form === "path" ? prefix : entry;
    const baseUrl = withVersion(root, spec.versionSegment);
    return {
      ...spec,
      id: `${agentKey}:${spec.form}:${spec.variant}`,
      agentKey,
      baseUrl,
      notes: notes || [],
      code: render(baseUrl),
    };
  });
}
