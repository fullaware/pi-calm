// node:test suite for Web/core.js — the pure UI logic.
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const core = require("../Sources/pi-calm/Web/core.js");
// Fixtures key off the "projects" segment, never the user name.
const H = process.env.HOME;

// ---------------------------------------------------------------- markdown

test("markdown: headings, bold, code, links", () => {
  assert.equal(core.markdown("# Title"), "<h1>Title</h1>");
  assert.equal(core.markdown("**bold**"), "<p><strong>bold</strong></p>");
  assert.equal(core.markdown("`code`"), "<p><code>code</code></p>");
  assert.equal(
    core.markdown("[x](https://a.b)"),
    '<p><a href="https://a.b" target="_blank">x</a></p>');
});

test("markdown: escapes html in source", () => {
  assert.equal(core.markdown("<script>alert(1)</script>"),
    "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
});

test("markdown: fenced code keeps contents verbatim", () => {
  const out = core.markdown("```\nlet x = 1 < 2;\n```");
  assert.equal(out, "<pre><code>let x = 1 &lt; 2;</code></pre>");
});

test("markdown: lists and blockquotes", () => {
  assert.equal(core.markdown("- a\n- b"), "<ul><li>a</li><li>b</li></ul>");
  assert.equal(core.markdown("1. a"), "<ol><li>a</li></ol>");
  assert.equal(core.markdown("> quoted"), "<blockquote>quoted</blockquote>");
});

test("markdown: table", () => {
  const out = core.markdown("| a | b |\n|---|---|\n| 1 | 2 |");
  assert.ok(out.startsWith("<table><tr><th>a</th><th>b</th></tr>"));
  assert.ok(out.includes("<tr><td>1</td><td>2</td></tr>"));
});

test("markdown: hr", () => {
  assert.equal(core.markdown("---"), "<hr>");
});

test("textOf and collectText", () => {
  assert.equal(core.textOf("plain"), "plain");
  assert.equal(core.collectText([{ type: "text", text: "a" },
    { type: "toolCall", name: "x" }, { type: "text", text: "b" }]), "a\nb");
  assert.equal(core.collectText(null), "");
  assert.equal(core.collectText("plain string content"), "plain string content");
});

test("summarizeToolArgs", () => {
  assert.equal(core.summarizeToolArgs("bash", { command: "ls\nsecond" }), "ls");
  assert.equal(core.summarizeToolArgs("read", { path: "/a/b" }), "/a/b");
  assert.equal(core.summarizeToolArgs("read", null), "");
  assert.equal(core.summarizeToolArgs("search", { query: "q" }), "q");
  assert.equal(core.summarizeToolArgs("x", { other: 1 }), "");
});

// ---------------------------------------------------------------- models

const SAMPLE = [
  { id: "accounts/fireworks/models/deepseek-v4p1-flash", provider: "fireworks" },
  { id: "pensive", provider: "pensive", name: "Qwen4 + Pensive memory", contextWindow: 512000 },
  { id: "qwen4", provider: "studio96" },
];

test("groupModelsByProvider keeps slash-bearing ids intact", () => {
  const g = core.groupModelsByProvider(SAMPLE);
  assert.equal(g.size, 3);
  assert.deepEqual(g.get("fireworks").map((m) => m.id),
    ["accounts/fireworks/models/deepseek-v4p1-flash"]);
  // The old bug: splitting the id on "/" produced provider "accounts".
  assert.ok(!g.has("accounts"));
});

test("groupModelsByProvider handles empty and missing provider", () => {
  assert.equal(core.groupModelsByProvider([]).size, 0);
  assert.equal(core.groupModelsByProvider(null).size, 0);
  const g = core.groupModelsByProvider([{ id: "solo" }]);
  assert.ok(g.has("solo"));   // falls back to id as the group key
});

test("modelOptionLabel marks only the active model", () => {
  assert.equal(core.modelOptionLabel({ id: "a", name: "A" }, "b"), "A");
  assert.equal(core.modelOptionLabel({ id: "a" }, "a"), "a  ✓");
  assert.equal(core.modelOptionLabel({ id: "a" }, null), "a");
});

test("modelNote", () => {
  assert.ok(core.modelNote(SAMPLE, 3).startsWith("3 models across 3 providers"));
  assert.equal(core.modelNote([], 0), "No models configured.");
});

test("activeModelLine formats name, provider, context", () => {
  assert.equal(
    core.activeModelLine(SAMPLE[1]),
    "Qwen4 + Pensive memory  ·  pensive  ·  512k ctx");
  assert.equal(core.activeModelLine({ id: "x" }), "x  ·  ");
  assert.equal(core.activeModelLine(null), "");
});

// ---------------------------------------------------------------- streaming

test("cssVarName: camelCase slots map to kebab-case custom properties", () => {
  assert.equal(core.cssVarName("inputBg"), "--input-bg");
  assert.equal(core.cssVarName("userBubble"), "--user-bubble");
  assert.equal(core.cssVarName("bg"), "--bg");
  assert.equal(core.cssVarName("codeBg"), "--code-bg");
});

test("stripAnsi removes color codes", () => {
  assert.equal(core.stripAnsi("\u001b[38;2;126;136;142m⚡ TPS:\u001b[39m 42"), "⚡ TPS: 42");
  assert.equal(core.stripAnsi("plain"), "plain");
});

test("fmtTokens", () => {
  assert.equal(core.fmtTokens(0), "0");
  assert.equal(core.fmtTokens(999), "999");
  assert.equal(core.fmtTokens(1234), "1.2k");
  assert.equal(core.fmtTokens(2000), "2k");
  assert.equal(core.fmtTokens(null), "0");
});

test("groupByFolder: groups by folder, keeps newest-first order", () => {
  const items = [
    { cwd: H + "/projects/pi-calm", path: "a" },
    { cwd: H + "/projects/okf", path: "b" },
    { cwd: H + "/projects/pi-calm", path: "c" },
    { cwd: "", path: "d" },
  ];
  const groups = core.groupByFolder(items);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].folder, "~/projects/pi-calm");
  assert.deepEqual(groups[0].items.map((i) => i.path), ["a", "c"]);
  assert.equal(groups[1].folder, "~/projects/okf");
  assert.equal(groups[2].folder, "(unknown)");
  assert.deepEqual(core.groupByFolder([]), []);
});

// ---------------------------------------------------------------- sessions

test("parseSessionLine: full TSV row", () => {
  const it = core.parseSessionLine(
    "/s/--p--/2026-01-01T10_00.jsonl\t" + H + "/projects\thello world\t42\t1767225600\tpensive");
  assert.equal(it.path, "/s/--p--/2026-01-01T10_00.jsonl");
  assert.equal(it.title, "hello world");
  assert.equal(it.count, 42);
  assert.equal(it.mtime, 1767225600);
  assert.equal(it.model, "pensive");
});

test("parseSessionLine: short/garbage rows are dropped", () => {
  assert.equal(core.parseSessionLine(""), null);
  assert.equal(core.parseSessionLine("only\tone"), null);
});

test("sessionFolder: projects paths shorten, others use last component", () => {
  assert.equal(core.sessionFolder(H + "/projects"), "~/projects");
  assert.equal(core.sessionFolder(H + "/projects/pi-calm"), "~/projects/pi-calm");
  assert.equal(core.sessionFolder("/tmp/scratch"), "scratch");
  assert.equal(core.sessionFolder(""), "");
});

test("sessionAgo: relative time buckets", () => {
  const now = 1767225600;
  assert.equal(core.sessionAgo(now - 30, now), "just now");
  assert.equal(core.sessionAgo(now - 120, now), "2m ago");
  assert.equal(core.sessionAgo(now - 7200, now), "2h ago");
  assert.equal(core.sessionAgo(now - 172800, now), "2d ago");
  assert.equal(core.sessionAgo(now - 30 * 86400, now),
    new Date((now - 30 * 86400) * 1000).toISOString().slice(0, 10));
});
test("highlight: md headings/tables and html tags get tokens", () => {
  const h = core.highlight("# H\n\n| a | b |\n", "md");
  assert.ok(h.includes("hl-h"), "heading token");
  assert.ok(h.includes("hl-a"), "table token");
  const t = core.highlight('<button id="x">Go</button>', "html");
  assert.ok(t.includes("hl-t"), "tag token");
  assert.ok(t.includes("hl-s"), "attr string token");
});

test("markdown: escaped pipes, backtick code spans, annotated fences", () => {
  const html = core.markdown([
    "| a | b |",
    "|---|---|",
    "| x | `\\| y \\|` |",
    "| z | ` ``` ` |",
    "",
    "```bash",
    "# comment first",
    "echo hi",
    "```",
  ].join("\n"));
  assert.match(html, /<td>x<\/td><td><code>\| y \|<\/code><\/td>/);
  assert.match(html, /<td><code>```<\/code><\/td>/);
  assert.match(html, /<pre><code># comment first/);
  assert.doesNotMatch(html, /doc-chip/);
});

test("markdown: local .md/.html links carry data-path for the viewer", () => {
  const html = core.markdown("[the guide](docs/guide.md) and [page](a.html)");
  assert.match(html, /<a href="docs\/guide\.md" class="doc-link" data-path="docs\/guide\.md">the guide<\/a>/);
  assert.match(html, /<a href="a\.html" class="doc-link" data-path="a\.html">page<\/a>/);
});
