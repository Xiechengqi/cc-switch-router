import assert from "node:assert/strict";
import test from "node:test";

import { AGENT_DISPLAY_NAMES, AGENT_KEYS } from "./agent-detection";
import { agentLogo } from "./agent-logos";

test("every recognised Agent has a currentColor logo with its display name", () => {
  for (const key of AGENT_KEYS) {
    const logo = agentLogo(key);
    assert.ok(logo, `missing logo for ${key}`);
    assert.equal(logo.label, AGENT_DISPLAY_NAMES[key]);
    assert.match(logo.svg, /^<svg[\s>]/);
    assert.match(logo.svg, /currentColor/);
    // No fixed brand colours, sizes or embedded titles survive.
    assert.doesNotMatch(logo.svg, /fill="#/);
    assert.doesNotMatch(logo.svg, /\s(?:width|height|style)="/);
    assert.doesNotMatch(logo.svg, /<title>/);
  }
});

test("Claude Code keeps its catalog brand orange; the other Agents inherit the text colour", () => {
  assert.equal(agentLogo("claude-code")?.color, "#D4915D");
  for (const key of AGENT_KEYS.filter((key) => key !== "claude-code")) {
    assert.equal(agentLogo(key)?.color, undefined, key);
  }
});

test("unknown or missing Agent keys have no logo", () => {
  for (const value of [undefined, null, "", "claude", "CODEX", "cursor", 42]) {
    assert.equal(agentLogo(value), null);
  }
});
