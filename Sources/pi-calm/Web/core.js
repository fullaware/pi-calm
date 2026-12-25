/* pi-calm core logic — pure functions, no DOM. Loaded by index.html and by
   tests/core.test.mjs. Anything here must stay side-effect free. */

// ---------------------------------------------------------------- markdown

// Small dependency-free markdown subset: headings, bold/italic, inline code,
// fenced code, links, lists, blockquotes, tables, hr. Enough for chat output.
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function inline(s) {
  return s
    .replace(/(`+)((?:[\s\S]*?)?)(?<!`)\1(?!`)/g,
      (_, d, c) => "<code>" + c.replace(/^ | $/g, "") + "</code>")
    // Highlighted .md/.html paths become clickable openers.
    .replace(/<code>(~?\/?[\w.@+-]*(?:\/[\w.@+-]+)*\.(md|markdown|html?))<\/code>/gi,
      (_, c) => '<code class="doc-path" data-path="' + c + '">' + c + "</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    // Local .md/.html links (also http(s)/file:// ones) open in the viewer.
    .replace(/\[([^\]]+)\]\(([^)\s]+\.(?:md|markdown|html?))\)/gi,
      '<a href="$2" class="doc-link" data-path="$2">$1</a>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
      '<a href="$2" target="_blank">$1</a>');
}

function markdown(src) {
  const out = [];
  const lines = esc(src).split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {                       // fenced code
      const info = (line.match(/^```(\w*)/) || [])[1] || "";
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      const first = buf.find((l) => l.trim()) || "";
      // Whole documents become chips: the asset renders in the side panel,
      // not as a wall of code in the chat.
      const kind = info
        ? (/^(html)$/i.test(info) ? "html"
           : /^(md|markdown)$/i.test(info) ? "md" : "")
        : (/^&lt;!(doctype )?html/i.test(first) ? "html"
           : /^#/.test(first) ? "md" : "");
      if (kind) {
        out.push('<button class="doc-chip" data-kind="' + kind
          + '" data-enc="' + encodeURIComponent(buf.join("\n"))
          + '">View ' + (kind === "html" ? "page" : "document")
          + ' in panel →</button>');
        continue;
      }
      out.push("<pre><code>" + buf.join("\n") + "</code></pre>");
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) { out.push(`<h${h[1].length}>` + inline(h[2]) + `</h${h[1].length}>`); i++; continue; }
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
    // Lines are already HTML-escaped, so a blockquote starts with &gt;.
    if (/^&gt;\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^&gt;\s?/.test(lines[i])) buf.push(lines[i++].replace(/^&gt;\s?/, ""));
      out.push("<blockquote>" + inline(buf.join(" ")) + "</blockquote>");
      continue;
    }
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const buf = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]))
        buf.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s+/, ""));
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>` + buf.map((b) => "<li>" + inline(b) + "</li>").join("") + `</${tag}>`);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      // table: header | separator | body rows
      const cells = (r) => r.replace(/^\s*\|/, "").replace(/\|\s*$/, "")
        .split(/(?<!\\)\|/)
        .map((c) => inline(c.trim().replace(/\\\|/g, "|")));
      const head = cells(line);
      i += 2;
      const body = [];
      while (i < lines.length && lines[i].includes("|")) body.push(cells(lines[i++]));
      out.push("<table><tr>" + head.map((c) => "<th>" + c + "</th>").join("") + "</tr>" +
        body.map((r) => "<tr>" + r.map((c) => "<td>" + c + "</td>").join("") + "</tr>").join("") +
        "</table>");
      continue;
    }
    if (line.trim() === "") { i++; continue; }
    out.push("<p>" + inline(line) + "</p>");
    i++;
  }
  return out.join("");
}

// Rough syntax highlighting for the Code view of the doc panel.
function highlight(code, lang) {
  let s = esc(code).replace(/"/g, "&quot;");
  if (lang === "html") {
    s = s.replace(/(&lt;!--[\s\S]*?--&gt;)/g, '<span class="hl-c">$1</span>');
    s = s.replace(/(&lt;\/?)([a-z][\w-]*)/gi, '$1<span class="hl-t">$2</span>');
    s = s.replace(/\s([a-z-]+)=(&quot;[^&]*?&quot;)/gi,
      ' <span class="hl-a">$1</span>=<span class="hl-s">$2</span>');
  } else if (lang === "md") {
    s = s.replace(/^(#{1,6} .*)$/gm, '<span class="hl-h">$1</span>');
    s = s.replace(/^(```.*)$/gm, '<span class="hl-c">$1</span>');
    s = s.replace(/(\*\*[^*]+\*\*)/g, '<span class="hl-k">$1</span>');
    s = s.replace(/^(\|.*\|)$/gm, '<span class="hl-a">$1</span>');
  }
  s = s.replace(/(&quot;[^&]*?&quot;|'[^'\n]*?')/g,
    '<span class="hl-s">$1</span>');
  s = s.replace(/\b(let|const|var|function|return|if|else|for|while|new)\b/g,
    '<span class="hl-k">$1</span>');
  return s;
}

function textOf(content) {
  if (typeof content === "string") return content;
  return (content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
}

function collectText(content) {
  if (typeof content === "string") return content;
  return (content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
}

function summarizeToolArgs(name, args) {
  if (!args) return "";
  const a = args;
  if (name === "bash") return (a.command || "").split("\n")[0].slice(0, 80);
  if (a.path) return String(a.path).slice(0, 80);
  if (a.url) return String(a.url).slice(0, 80);
  if (a.query) return String(a.query).slice(0, 80);
  return "";
}

// ---------------------------------------------------------------- streaming

// Theme slots are camelCase in Swift/JS; CSS custom properties are kebab-case
// and case-sensitive. One mapping so the two can't drift apart again.
function cssVarName(key) {
  return "--" + key.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

// Strip ANSI color codes (extensions emit them in status text).
function stripAnsi(s) {
  return String(s).replace(/\u001b\[[0-9;]*m/g, "");
}

// 1234 → "1.2k", 999 → "999".
function fmtTokens(n) {
  n = n || 0;
  return n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k" : String(n);
}

// ---------------------------------------------------------------- models

// Model ids contain "/" (e.g. accounts/fireworks/models/…), so the provider
// always comes from the model object — never parsed out of the id.

function groupModelsByProvider(models) {
  const byProvider = new Map();
  for (const m of models || []) {
    const key = m.provider || m.id;
    if (!byProvider.has(key)) byProvider.set(key, []);
    byProvider.get(key).push(m);
  }
  return byProvider;
}

function byModelName(a, b) {
  return (a.name || a.id).localeCompare(b.name || b.id);
}

// Option label; the active model is marked with ✓.
function modelOptionLabel(m, activeId) {
  return (m.name || m.id) + (m.id === activeId ? "  ✓" : "");
}

function modelNote(models, providerCount) {
  const n = (models || []).length;
  return n
    ? `${n} models across ${providerCount} providers. Pick one to switch; `
      + "Edit models.json to add or remove your own."
    : "No models configured.";
}

function activeModelLine(model) {
  if (!model) return "";
  return (model.name || model.id)
    + "  ·  " + (model.provider || "")
    + (model.contextWindow ? "  ·  " + Math.round(model.contextWindow / 1000) + "k ctx" : "");
}

// ---------------------------------------------------------------- sessions

// Parse one TSV line from SESSION_SCAN:
// path, cwd, title, message count, mtime epoch, model, provider.
function parseSessionLine(line) {
  const p = line.split("\t");
  if (p.length < 5 || !p[0]) return null;
  return { path: p[0], cwd: p[1] || "", title: p[2] || "(chat)",
    count: parseInt(p[3], 10) || 0, mtime: parseInt(p[4], 10) || 0,
    model: p[5] || "", provider: p[6] || "",
    tokens: parseInt(p[7], 10) || 0, name: p[8] || "" };
}

// Human folder for a chat: ~/projects/… for anything under the default
// working dir, otherwise the last path component.
function sessionFolder(cwd) {
  if (!cwd) return "";
  const parts = cwd.split("/").filter(Boolean);
  const i = parts.lastIndexOf("projects");
  if (i >= 0) return "~/" + parts.slice(i).join("/");
  return parts[parts.length - 1] || "";
}

// Relative time from an epoch-seconds mtime.
function sessionAgo(epochSec, nowSec) {
  const s = Math.max(1, (nowSec || Math.floor(Date.now() / 1000)) - epochSec);
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  if (s < 604800) return Math.floor(s / 86400) + "d ago";
  return new Date(epochSec * 1000).toISOString().slice(0, 10);
}

// Group session items by their folder, keeping newest-first order within
// each group; group order follows first appearance (newest chat's folder).
function groupByFolder(items) {
  const m = new Map();
  for (const it of items || []) {
    const k = sessionFolder(it.cwd) || it.cwd || "(unknown)";
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(it);
  }
  return [...m.entries()].map(([folder, list]) => ({ folder, items: list }));
}

// ---------------------------------------------------------------- node export

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    esc, inline, markdown, highlight, textOf, collectText, summarizeToolArgs,
    groupModelsByProvider, byModelName, modelOptionLabel, modelNote,
    activeModelLine, parseSessionLine, sessionFolder, sessionAgo,
    stripAnsi, fmtTokens, groupByFolder, cssVarName,
  };
}