/* Pi Calm front-end. Talks to Swift via window.picalmSend(obj) and receives
   pi RPC lines through window.picalm.pi(line). All protocol handling lives
   here: correlation by id, streaming reconstruction, agent_settled. */

const $ = (id) => document.getElementById(id);
const messagesEl = $("messages");

let reqSeq = 0;
const pending = new Map();          // id -> {resolve}
let currentAssistant = null;        // {el, text, toolEls}
let busy = false;

// ---------------------------------------------------------------- transport

function send(obj) {
  obj.id = obj.id || "r" + (++reqSeq);
  return new Promise((resolve) => {
    pending.set(obj.id, { resolve });
    window.picalmSend(obj);
  });
}

window.picalm = {
  pi(line) {
    let rec;
    try { rec = JSON.parse(line); } catch { return; }
    handle(rec);
  },
  theme(t) {
    const r = document.documentElement.style;
    for (const k in t) { if (k !== "name") r.setProperty("--" + k, t[k]); }
    if (t.name) currentThemeName = t.name;
    document.querySelectorAll(".theme-btn").forEach((b) =>
      b.classList.toggle("active", b.dataset.theme === currentThemeName));
  },
  models(json) {
    fillModelSelect(JSON.parse(json));
  },
  models_file(obj) {
    // Swift sends a JSON object; stringify it for the textarea.
    $("models-json").value = typeof obj === "string" ? obj : JSON.stringify(obj, null, 2);
  },
  models_msg(text) {
    $("model-note").textContent = text;
  },
};

function handle(rec) {
  if (rec.type === "response") {
    const p = pending.get(rec.id);
    if (p) { pending.delete(rec.id); p.resolve(rec); }
    return;
  }
  switch (rec.type) {
    case "message_update": {
      const e = rec.assistantMessageEvent;
      if (e.type === "text_delta") {
        ensureAssistant();
        currentAssistant.text += e.delta;
        renderAssistant();
      }
      break;
    }
    case "message_end": {
      const m = rec.message;
      if (m.role === "assistant") {
        ensureAssistant();
        currentAssistant.text = collectText(m.content);
        renderAssistant();
        if (m.stopReason === "error" && m.errorMessage) {
          statusLine("Error: " + m.errorMessage);
        }
      } else if (m.role === "user") {
        addUserMessage(textOf(m.content));
      }
      break;
    }
    case "tool_execution_start":
      ensureAssistant();
      addToolLine(rec.toolName, summarizeToolArgs(rec.toolName, rec.args), false);
      break;
    case "tool_execution_end":
      markLastToolLine(rec.isError);
      break;
    case "agent_settled":
      busy = false;
      setStatus("");
      setComposer();
      break;
    case "pi_exit":
      statusLine("Pi exited. Restart the app to reconnect.");
      break;
    case "models_ready":
      // Swift re-cached the list; ask it to push again.
      window.picalmSend({ type: "request_models" });
      break;
  }
}

// ---------------------------------------------------------------- rendering

function scrollDown() { messagesEl.scrollTop = messagesEl.scrollHeight; }

function addUserMessage(text) {
  const div = document.createElement("div");
  div.className = "msg user";
  div.textContent = text;
  messagesEl.appendChild(div);
  scrollDown();
}

function ensureAssistant() {
  if (currentAssistant) return;
  const div = document.createElement("div");
  div.className = "msg assistant";
  messagesEl.appendChild(div);
  currentAssistant = { el: div, text: "" };
}

function renderAssistant() {
  const a = currentAssistant;
  if (!a) return;
  const src = a.text;
  // Full HTML documents render as a live webpage instead of markdown.
  if (/^\s*(<!doctype html|<html)/i.test(src)) {
    a.el.innerHTML = '<div class="html-doc"><iframe sandbox="allow-scripts"></iframe></div>';
    a.el.querySelector("iframe").srcdoc = src;
    fitIframe(a.el.querySelector("iframe"));
  } else {
    a.el.innerHTML = markdown(src);
  }
  scrollDown();
}

function fitIframe(frame) {
  const grow = () => {
    try { frame.style.height = frame.contentDocument.body.scrollHeight + 24 + "px"; } catch {}
  };
  frame.addEventListener("load", () => { grow(); setTimeout(grow, 300); });
}

function addToolLine(name, detail, isErr) {
  const div = document.createElement("div");
  div.className = "tool-line" + (isErr ? " err" : "");
  div.textContent = name + (detail ? "  " + detail : "");
  // Tool lines go after the current assistant text block.
  messagesEl.appendChild(div);
  scrollDown();
  // Next text deltas should open a NEW assistant block after the tool line.
  currentAssistant = null;
}

function markLastToolLine(isErr) {
  const lines = messagesEl.querySelectorAll(".tool-line:not(.err):not(.done)");
  const last = lines[lines.length - 1];
  if (last) {
    last.classList.add("done");
    if (isErr) last.classList.add("err");
  }
}

function statusLine(text) { setStatus(text); }

function setStatus(text) {
  const el = $("status");
  el.textContent = text;
  el.classList.toggle("hidden", !text);
}

function setComposer() {
  $("send").classList.toggle("hidden", busy);
  $("stop").classList.toggle("hidden", !busy);
}

// ---------------------------------------------------------------- composer

const input = $("input");

function autoGrow() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 180) + "px";
}

async function submit() {
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = "";
  autoGrow();
  addUserMessage(text);
  currentAssistant = null;
  busy = true;
  setComposer();
  setStatus("Pi is thinking…");
  const rec = await send({ type: "prompt", message: text, streamingBehavior: "followUp" });
  if (rec && rec.success === false) statusLine(rec.error || "Prompt rejected.");
}

$("send").addEventListener("click", submit);
$("stop").addEventListener("click", async () => {
  await send({ type: "abort" });
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
});
input.addEventListener("input", autoGrow);

// ---------------------------------------------------------------- markdown

// Small dependency-free markdown subset: headings, bold/italic, inline code,
// fenced code, links, lists, blockquotes, tables, hr. Enough for chat output.
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function inline(s) {
  return s
    .replace(/`([^`]+)`/g, (_, c) => "<code>" + c + "</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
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
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push("<pre><code>" + buf.join("\n") + "</code></pre>");
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) { out.push(`<h${h[1].length}>` + inline(h[2]) + `</h${h[1].length}>`); i++; continue; }
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
    if (/^>\s?/.test(line)) {                      // blockquote
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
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
      const cells = (r) => r.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((c) => inline(c.trim()));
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

function textOf(content) {
  if (typeof content === "string") return content;
  return (content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
}

function collectText(content) {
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

// ---------------------------------------------------------------- settings

let currentThemeName = "dark";
const EXTENSIONS = [
  { src: "npm:pi-web-access", name: "pi-web-access", desc: "Lets Pi fetch webpages and search the internet on its own." },
  { src: "npm:pi-subagents", name: "pi-subagents", desc: "Pi can hand big jobs to helper agents and run them in parallel." },
  { src: "npm:pi-token-speed", name: "pi-token-speed", desc: "Shows how fast Pi is answering and what each reply costs." },
  { src: "npm:@dietrichgebert/ponytail", name: "@dietrichgebert/ponytail", desc: "Keeps Pi's answers lean — the simplest solution that works." },
];

const installed = new Set();

function openSettings() {
  $("settings").classList.remove("hidden");
  renderExtensions();
  renderColorGrid();
}
function closeSettings() { $("settings").classList.add("hidden"); }

$("settings-open").addEventListener("click", openSettings);
$("settings-close").addEventListener("click", closeSettings);
$("reset-colors").addEventListener("click", () => {
  window.picalmSend({ type: "reset_colors" });
});

// Fine-grained color controls: one native color picker per tunable slot.
const COLOR_SLOTS = [
  ["bg", "Background"], ["panel", "Panels"], ["text", "Text"],
  ["textDim", "Dim text"], ["accent", "Accent"],
  ["userBubble", "Your messages"], ["assistantBg", "Pi's messages"],
  ["inputBg", "Input box"], ["inputText", "Input text"],
  ["inputBorder", "Input border"], ["toolLine", "Tool lines"],
  ["codeBg", "Code blocks"],
];

function renderColorGrid() {
  const grid = $("color-grid");
  grid.innerHTML = "";
  for (const [key, label] of COLOR_SLOTS) {
    const row = document.createElement("div");
    row.className = "color-row";
    const lab = document.createElement("label");
    lab.textContent = label;
    const picker = document.createElement("input");
    picker.type = "color";
    picker.value = getComputedStyle(document.documentElement)
      .getPropertyValue("--" + key).trim() || "#000000";
    picker.addEventListener("input", () => {
      window.picalmSend({ type: "set_color", key, value: picker.value });
    });
    row.appendChild(lab);
    row.appendChild(picker);
    grid.appendChild(row);
  }
}

document.querySelectorAll(".theme-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentThemeName = btn.dataset.theme;
    window.picalmSend({ type: "set_theme", theme: currentThemeName });
    document.querySelectorAll(".theme-btn").forEach((b) =>
      b.classList.toggle("active", b === btn));
  });
});

// 77 models arrive across many providers, so the select is grouped by
// provider and the active model is marked. Model ids contain "/", so the
// provider is read off the model object — never parsed out of the id.
let activeModelId = null;
let allModels = [];

function fillModelSelect(models) {
  allModels = models || [];
  const sel = $("model-select");
  const prev = activeModelId;
  sel.innerHTML = "";
  const byProvider = new Map();
  for (const m of allModels) {
    const key = m.provider || m.id;
    if (!byProvider.has(key)) byProvider.set(key, []);
    byProvider.get(key).push(m);
  }
  for (const provider of [...byProvider.keys()].sort()) {
    const group = document.createElement("optgroup");
    group.label = provider;
    for (const m of byProvider.get(provider).sort(byName)) {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = (m.name || m.id) +
        (m.id === activeModelId ? "  ✓" : "");
      group.appendChild(opt);
    }
    sel.appendChild(group);
  }
  if (prev && byProvider.has(prevProviderOf(prev))) sel.value = prev;
  const own = byProvider.size;
  $("model-note").textContent = allModels.length
    ? `${allModels.length} models across ${own} providers. Pick one to switch; `
      + "Edit models.json to add or remove your own."
    : "No models configured.";
}

function byName(a, b) {
  return (a.name || a.id).localeCompare(b.name || b.id);
}
function prevProviderOf(id) {
  const m = allModels.find((x) => x.id === id);
  return m ? (m.provider || m.id) : null;
}

$( "model-select").addEventListener("change", async () => {
  const m = allModels.find((x) => x.id === $("model-select").value);
  if (!m) return;
  const rec = await send({ type: "set_model", provider: m.provider, modelId: m.id });
  if (rec && rec.success) {
    setModelLabel(rec.data || m);
    fillModelSelect(allModels);          // redraw with the new ✓
  } else {
    $("model-note").textContent = (rec && rec.error) || "Could not switch model.";
  }
});

function setModelLabel(model) {
  if (!model) return;
  activeModelId = model.id;
  $("model-label").textContent = model.name || model.id;
  const am = $("active-model");
  if (am) {
    am.textContent = (model.name || model.id)
      + "  ·  " + (model.provider || "")
      + (model.contextWindow ? "  ·  " + Math.round(model.contextWindow / 1000) + "k ctx" : "");
  }
}

// models.json editor: read the file, edit as JSON, validate, save.
$("edit-models").addEventListener("click", () => {
  const ta = $("models-json");
  const hidden = ta.classList.contains("hidden");
  ta.classList.toggle("hidden");
  $("models-save").classList.toggle("hidden", hidden);
  $("models-reload").classList.toggle("hidden", hidden);
  $("edit-models").textContent = hidden ? "Close editor" : "Edit models.json";
  if (hidden) window.picalmSend({ type: "read_models_file" });
});

$("models-reload").addEventListener("click", () => {
  window.picalmSend({ type: "read_models_file" });
  $("model-note").textContent = "Reverted to the saved file.";
});

$("models-save").addEventListener("click", () => {
  window.picalmSend({ type: "write_models_file", text: $("models-json").value });
});

function renderExtensions() {
  const box = $("extensions");
  box.innerHTML = "";
  for (const ext of EXTENSIONS) {
    const div = document.createElement("div");
    div.className = "ext-item";
    div.innerHTML = `<div><div class="ext-name">${ext.name}</div>
      <div class="ext-desc">${ext.desc}</div></div>`;
    const btn = document.createElement("button");
    if (installed.has(ext.name)) {
      btn.textContent = "Installed";
      btn.className = "done";
    } else {
      btn.textContent = "Install";
      btn.addEventListener("click", () => installExtension(ext, btn));
    }
    div.appendChild(btn);
    box.appendChild(div);
  }
}

async function installExtension(ext, btn) {
  btn.textContent = "Installing…";
  btn.disabled = true;
  const rec = await send({ type: "bash", command: "pi install " + ext.src });
  if (rec && rec.success !== false) {
    installed.add(ext.name);
    renderExtensions();
    statusLine("Installed " + ext.name + ".");
  } else {
    btn.textContent = "Retry";
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------- sessions

// Recent chats, read from pi's own session directory (~/.pi/agent/sessions).
// Each entry is a .jsonl file; the first user message is the label.

async function openSessions() {
  $("sessions").classList.remove("hidden");
  const box = $("session-list");
  box.innerHTML = '<p class="hint">Loading…</p>';
  const rec = await send({ type: "bash", command:
    "find \"$HOME/.pi/agent/sessions\" -name '*.jsonl' -print0 2>/dev/null"
    + " | xargs -0 stat -f '%m %N' | sort -rn | head -20 | cut -d' ' -f2-",
    excludeFromContext: true });
  const files = (rec && rec.data && rec.data.output ? rec.data.output : "")
    .split("\n").map((s) => s.trim()).filter(Boolean);
  box.innerHTML = "";
  if (!files.length) {
    box.innerHTML = '<p class="hint">No past chats yet.</p>';
    return;
  }
  for (const f of files) {
    const label = await sessionLabel(f);
    const div = document.createElement("div");
    div.className = "session-item";
    div.textContent = label;
    div.title = f;
    div.addEventListener("click", () => switchTo(f));
    box.appendChild(div);
  }
}

// First user message of a session file = its label; fall back to the date.
async function sessionLabel(path) {
  const rec = await send({ type: "bash", command:
    "grep -m1 '\"role\":\"user\"' " + JSON.stringify(path) + " | head -c 400",
    excludeFromContext: true });
  const line = (rec && rec.data && rec.data.output) || "";
  const m = line.match(/"role":"user","content":"((?:[^"\\]|\\.)*)"/);
  let text = m ? m[1].replace(/\\n/g, " ").slice(0, 70) : "";
  if (!text) {
    const base = path.split("/").pop();
    text = base.replace(/\.jsonl$/, "").slice(0, 19).replace("T", " ");
  }
  return text || "(chat)";
}

async function switchTo(path) {
  $("sessions").classList.add("hidden");
  messagesEl.innerHTML = "";
  currentAssistant = null;
  busy = true;
  setComposer();
  setStatus("Opening chat…");
  const rec = await send({ type: "switch_session", sessionPath: path });
  if (!rec || rec.success === false) {
    statusLine((rec && rec.error) || "Could not open that chat.");
    busy = false;
    setComposer();
    return;
  }
  // Replay the conversation so the user sees the history.
  const msgs = await send({ type: "get_messages" });
  const list = (msgs && msgs.data && msgs.data.messages) || [];
  for (const m of list) {
    if (m.role === "user") addUserMessage(textOf(m.content));
    else if (m.role === "assistant") {
      const t = collectText(m.content);
      if (t) { addUserlessAssistant(t); }
    }
  }
  scrollDown();
  busy = false;
  setComposer();
  setStatus("");
}

function addUserlessAssistant(text) {
  ensureAssistant();
  currentAssistant.text = text;
  renderAssistant();
}

$("sessions-open").addEventListener("click", openSessions);
$("sessions-close").addEventListener("click", () => $("sessions").classList.add("hidden"));
$("new-chat").addEventListener("click", async () => {
  messagesEl.innerHTML = "";
  currentAssistant = null;
  busy = true;
  setComposer();
  const rec = await send({ type: "new_session" });
  if (rec && rec.success && rec.data && rec.data.cancelled) {
    statusLine("An extension cancelled the new chat.");
  }
  busy = false;
  setComposer();
  setStatus("");
  input.focus();
});

// ---------------------------------------------------------------- init

// Ask Swift for the session state (working folder, model) once pi is up.
(async () => {
  const rec = await send({ type: "get_state" });
  if (rec && rec.success && rec.data) {
    setModelLabel(rec.data.model);
    $("folder-path").textContent = rec.data.cwd || "";
  }
})();

input.focus();