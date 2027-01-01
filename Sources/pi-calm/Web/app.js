/* pi-calm front-end. Talks to Swift via window.picalmSend(obj) and receives
   pi RPC lines through window.picalm.pi(line). All protocol handling lives
   here: correlation by id, streaming reconstruction, agent_settled. */

const $ = (id) => document.getElementById(id);
const messagesEl = $("messages");

let reqSeq = 0;
const pending = new Map();          // id -> {resolve}
let currentAssistant = null;        // {el, text, thinking}
let busy = false;
let promptStart = 0;                // for tok/s on the reply meta line
let turnStats = null;               // {output, total, reasoning, ms} for the turn
let msgDeltaStart = 0, msgDeltaEnd = 0;   // first/last delta of the current message
let lastTps = 0;                 // token-speed extension's latest readout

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
    // postToWeb evaluates the payload as a JS expression, so lines usually
    // arrive already-parsed; accept a string too.
    let rec;
    try { rec = typeof line === "string" ? JSON.parse(line) : line; } catch { return; }
    try { handle(rec); }
    catch (e) { window.picalmSend({ type: "js_error", message: "pi: " + (e.stack || e) }); }
  },
  theme(t) {
    const r = document.documentElement.style;
    for (const k in t) { if (k !== "name") r.setProperty(cssVarName(k), t[k]); }
    if (t.name) currentThemeName = t.name;
    refreshThemeIcon();
    document.querySelectorAll(".theme-btn").forEach((b) =>
      b.classList.toggle("active", b.dataset.theme === currentThemeName));
  },
  models(json) {
    // postToWeb evaluates the payload as a JS expression, so this usually
    // arrives as an already-parsed array; accept a string too.
    try {
      const list = typeof json === "string" ? JSON.parse(json) : json;
      fillModelSelect(list);
      // A fresh machine has no provider, and pi answers nothing until one
      // exists. Say so here instead of letting the composer look broken.
      if ((!list || !list.length) && !window.picalmNoModelsWarned) {
        window.picalmNoModelsWarned = true;
        statusLine("No AI models yet — pi has no provider. Run `pi` + /login in a Terminal, edit models.json, or relaunch with ANTHROPIC_API_KEY / OPENAI_API_KEY set.");
      }
    }
    catch (e) { window.picalmSend({ type: "js_error", message: "models: " + (e.stack || e) }); }
  },
  extensions(json) {
    try {
      extInfo = typeof json === "string" ? JSON.parse(json) : json;
      renderExtensions();
    } catch (e) {
      window.picalmSend({ type: "js_error", message: "extensions: " + (e.stack || e) });
    }
  },
  version(v) { appVersion = v; },
  notice(t) { statusLine(typeof t === "string" ? t : String(t)); },
  bashProgress(o) {
    // Live tail of a running shell command (setup, gws installs). The card
    // replaces the old silent wait: every line the installer prints shows
    // up here while it runs. URLs in the tail become clickable — the app's
    // navigation delegate opens them in the default browser — so a machine
    // where auto-open fails still has a one-click path.
    const card = bashCards.get(o.id);
    if (!card) return;
    const lines = (o.tail || "").split("\n").filter((l) => l.trim());
    card.tail.innerHTML = lines.slice(-10).map(tailLine).join("\n");
    card.tail.scrollTop = card.tail.scrollHeight;
  },
  update(json) {
    try {
      updateInfo = typeof json === "string" ? JSON.parse(json) : json;
      renderUpdate();
    } catch (e) {
      window.picalmSend({ type: "js_error", message: "update: " + (e.stack || e) });
    }
  },
  skills(json) {
    try {
      skillsInfo = typeof json === "string" ? JSON.parse(json) : json;
      renderSkills();
      // Self-heal: gws present but zero skills means the copy step never
      // ran on this machine (setup skipped or failed) — run it once.
      if (!(skillsInfo.skills || []).length && gwsInfo.gws && !gwsAutoHeal) {
        gwsAutoHeal = true;
        gwsCommand(gwsInstallCmd(), "Google skills (auto)");
      }
    } catch (e) {
      window.picalmSend({ type: "js_error", message: "skills: " + (e.stack || e) });
    }
  },
  skill_content(json) {
    try {
      const d = typeof json === "string" ? JSON.parse(json) : json;
      editingContent = d.content || "";
      renderSkills();
    } catch (e) {
      window.picalmSend({ type: "js_error", message: "skill_content: " + (e.stack || e) });
    }
  },
  status(msg) { statusLine(String(msg)); },
  sessions(json) {
    let items = [];
    try { items = typeof json === "string" ? JSON.parse(json) : json; }
    catch { return; }
    renderSessionItems(items);
    if (pendingResume) {
      const p = pendingResume;
      pendingResume = "";
      const cur = items.find((i) => i.path === p);
      if (cur) switchTo(cur);
    }
  },
  doc(json) {
    try {
      const d = typeof json === "string" ? JSON.parse(json) : json;
      const kind = /\.html?$/i.test(d.path || "") ? "html" : "md";
      setDoc({ kind, content: d.content, url: d.url || "",
        path: d.path || "",
        name: docLabel(d.path || null, d.content, kind) });
    } catch (e) {
      window.picalmSend({ type: "js_error", message: "doc: " + (e.stack || e) });
    }
  },
  gws(json) {
    try {
      const o = typeof json === "string" ? JSON.parse(json) : json;
      gwsInfo = o;
      if (o.services) {
        gwsSvcSet = new Set(String(o.services).split(",").filter(Boolean));
      }
      renderGoogle();
      renderPi();
      // First launch without pi: offer the whole setup in one modal.
      if (!gwsInfo.pi && !setupShown) { setupShown = true; openSetup(); }
    } catch (e) {
      window.picalmSend({ type: "js_error", message: "gws: " + (e.stack || e) });
    }
  },
  fontsize(pct) {
    const n = Math.max(80, Math.min(150, Number(pct) || 100));
    // Expose the factor to CSS: zoom multiplies vh/vw and % lengths, so
    // layout-critical sizes divide it back out (see style.css --fs).
    document.documentElement.style.setProperty("--fs", String(n / 100));
    document.body.style.zoom = String(n / 100);
    // The composer's height was measured at the old scale; re-grow it or the
    // line overflows the stale box (clipped text + a scrollbar bar).
    if (typeof autoGrow === "function") autoGrow();
    const s = $("font-scale");
    if (s) s.value = String(n);
    const v = $("font-scale-val");
    if (v) v.textContent = n + "%";
  },
  folder(path) {
    // pi relaunched in a new working folder: reset the view and label it,
    // then continue that folder's last session (--continue already did the
    // server side; the UI has to catch up).
    const cl = $("cwd-label");
    if (cl) cl.textContent = path.split("/").filter(Boolean).pop() || path;
    messagesEl.innerHTML = "";    currentAssistant = null;
    busy = false;
    setComposer();
    setStatus("");
    continuePrevious();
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
        touchDelta();
        queueRender();          // coalesce to one render per frame
      } else if (e.type === "thinking_delta") {
        ensureAssistant();
        currentAssistant.thinking = (currentAssistant.thinking || "") + e.delta;
        touchDelta();
        queueRender();
      }
      break;
    }
    case "message_end": {
      const m = rec.message;
      if (m.role === "assistant") {
        ensureAssistant();
        currentAssistant.text = collectText(m.content);
        currentAssistant.thinking = (m.content || [])
          .filter((b) => b.type === "thinking").map((b) => b.thinking).join("\n");
        renderAssistant();
        if (m.usage) accumulateTurnStats(m);
        if (m.usage) {
          // Context used = the prompt side of the last turn.
          ctxUsedTokens = (m.usage.input || 0) + (m.usage.cacheRead || 0)
            + (m.usage.cacheWrite || 0);
          renderCtxPie();
        }
        if (m.stopReason === "error" && m.errorMessage) {          statusLine("Error: " + m.errorMessage);
        }
      }
      // User messages are rendered by submit(); pi echoes them back here —
      // rendering that echo too produced duplicate bubbles.
      break;
    }
    case "extension_ui_request": {
      // The token-speed extension pushes a live TPS readout here. Remember it:
      // its 1s sliding window is the number the user sees in pi's own status
      // bar, and the meta line quotes it so the two agree.
      if (rec.method === "setStatus" && rec.statusKey === "tokenSpeed") {
        const txt = stripAnsi(rec.statusText || "").trim();
        const m = txt.match(/([\d.]+)\s*tok\/s/);
        // The 1s window decays at the stream tail; keep the turn's peak so the
        // meta line matches the live burst rate the user sees in pi.
        if (m) lastTps = Math.max(lastTps, parseFloat(m[1]) || 0);
        if (txt && busy) setStatus(txt);
      }
      break;
    }
    case "tool_execution_start":
      ensureAssistant();
      addToolLine(rec.toolName, summarizeToolArgs(rec.toolName, rec.args), false);
      lastTool = { name: rec.toolName, args: rec.args };
      break;
    case "tool_execution_end":
      markLastToolLine(rec.isError);
      // A .md / .html asset written or edited shows in the side panel.
      if (lastTool && (lastTool.name === "write" || lastTool.name === "edit")
          && /\.(md|markdown|html)$/i.test(lastTool.args?.path || "")) {
        window.picalmSend({ type: "open_doc", path: lastTool.args.path });
        turnPaths.push(lastTool.args.path);
      }
      // Shell edits of a .md/.html file also earn the View-in-panel button.
      if (lastTool && lastTool.name === "bash") {
        const cmd = lastTool.args?.command || "";
        const m = cmd.match(/[\w./~-]+\.(md|markdown|html)\b/i);
        if (m) {
          let p = m[0];
          // A relative path is relative to where the command ran, not
          // the session folder — honor a `cd <dir> &&` prefix, or the
          // button resolves against the wrong base and "Couldn't open".
          if (!/^[~/]/.test(p)) {
            const cd = cmd.match(
              /(?:^|&&|;)\s*cd\s+(['"]?)([^\s&;]+)\1\s*(?:&&|;)/);
            if (cd) p = cd[2].replace(/\/$/, "") + "/" + p;
          }
          turnPaths.push(p);
        }
      }
      break;
    case "agent_settled":
      busy = false;
      setStatus("");
      setComposer();
      finishTurnMeta();
      // Anything touched this turn that the panel isn't already showing
      // gets a View in panel button.
      for (const p of [...new Set(turnPaths)]) {
        if (docState && docState.path === p) continue;
        const asst = [...messagesEl.querySelectorAll(".msg.assistant")].pop();
        if (!asst) continue;
        const b = document.createElement("button");
        b.className = "doc-chip";
        b.dataset.path = p;
        b.textContent = "View in panel →";
        asst.appendChild(b);
      }
      turnPaths = [];
      break;
    case "pi_exit":
      statusLine("Pi exited. Restart the app to reconnect.");
      break;
    case "pi_error":
      statusLine((rec.error || "pi error") + ". Restart the app to reconnect.");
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
  currentAssistant = { el: div, text: "", thinking: "", meta: "" };
}

function renderAssistant(pinThinking) {
  const a = currentAssistant;
  if (!a) return;
  const src = a.text;
  // Full HTML documents become chips: the asset renders in the side panel.
  if (/^\s*(<!doctype html|<html)/i.test(src)) {
    a.el.innerHTML = docChip("html", src);
    scrollDown();
    return;
  }
  const think = a.thinking
    ? '<div class="reasoning">' + markdown(a.thinking) + '</div>' : "";
  // Meta is rendered, not appended: a queued rAF render after message_end
  // would otherwise wipe an appended node.
  const meta = a.meta ? '<div class="msg-meta">' + esc(a.meta) + '</div>' : "";
  a.el.innerHTML = think + markdown(src) + meta;
  // The reasoning box caps at 220px and scrolls internally, and replacing
  // innerHTML resets it to the top every frame — so live thinking would
  // stream invisibly below the fold. Pin it to the newest text while
  // streaming; the final render leaves it at the top to re-read from start.
  if (pinThinking) {
    const r = a.el.querySelector(".reasoning");
    if (r) r.scrollTop = r.scrollHeight;
  }
  scrollDown();
}

// Skills: full-width management page (rail § icon). Manual = invoked with
// /skill:name; Auto-load = Pi invokes when a task matches. Edits and deletes
// restart Pi so the new skill set takes effect.
let skillsInfo = { skills: [] };
let gwsAutoHeal = false;
let editingPath = null;
let editingContent = "";

// Install (or repair) gws + its skills, git- and brew-free. Reused by the
// Google page row, the skills-page button, and the auto-heal on load.
function gwsInstallCmd() {
  return ENSURE_NODE + "; ensure_node || echo NODE_SETUP_FAILED; "
    + "command -v gwscli >/dev/null"
    + " || npm install -g @googleworkspace/gwscli"
    + " || echo 'gwscli install failed: npm not available'"
    // The official CLI embeds its agent skills; one command installs them
    // into the shared folder (no git, no tarball).
    + ' && gwscli skills install --dir "$HOME/.agents/skills"'
    + ' && echo "gws skills copied"';
}

function renderSkills() {
  const box = $("skills-items");
  if (!box) return;
  box.innerHTML = "";
  const list = skillsInfo.skills || [];
  // The count + legend scrolls with the list, as its first entry.
  const note = document.createElement("p");
  note.className = "hint";
  const listed = list.reduce((n, s) => n + (s.manual ? 0 : (s.front || 0)), 0);
  note.innerHTML = list.length
    ? list.length + " skills — <b class=\"skill-tok\">≈" + listed + " tok</b>"
      + " of every system prompt for the listings (manual skills are not"
      + " listed); a skill's full text loads only when invoked. Manual ="
      + " /skill:name, Auto-load = Pi invokes on a matching task."
    : "No skills discovered yet.";
  box.appendChild(note);
  // Nothing discovered: offer the one-click repair (Google page has the
  // same chain); auto-heal on load covers machines that never saw setup.
  if (!list.length) {
    const btns = document.createElement("div");
    btns.className = "skill-btns";
    mkBtn(btns, gwsInfo.gws ? "Install Google skills"
      : "Install gwscli", "",
      () => gwsCommand(gwsInstallCmd(), "Google skills install"));
    box.appendChild(btns);
  }
  // Built-in editor: one skill's SKILL.md in a textarea with Save/Cancel.
  if (editingPath) {
    const row = document.createElement("div");
    row.className = "skill-editor";
    const nm = document.createElement("div");
    nm.className = "ext-name";
    nm.textContent = editingPath.split("/").slice(-2, -1)[0] || editingPath;
    const ta = document.createElement("textarea");
    ta.className = "skill-ta";
    ta.value = editingContent;
    ta.spellcheck = false;
    // Highlighted <pre> behind a transparent textarea: same font metrics,
    // synced on input and scroll.
    const wrap = document.createElement("div");
    wrap.className = "skill-editwrap";
    const pre = document.createElement("pre");
    pre.className = "skill-hl";
    pre.setAttribute("aria-hidden", "true");
    const sync = () => {
      pre.innerHTML = highlight(ta.value, "md") + "\n";
      pre.scrollTop = ta.scrollTop;
      pre.scrollLeft = ta.scrollLeft;
    };
    ta.addEventListener("input", sync);
    ta.addEventListener("scroll", sync);
    wrap.appendChild(pre);
    wrap.appendChild(ta);
    const bar = document.createElement("div");
    bar.className = "skill-bar";
    mkBtn(bar, "Save", "", () => {
      window.picalmSend({ type: "set_skill_content",
        path: editingPath, content: ta.value });
      editingPath = null;
    });
    mkBtn(bar, "Cancel", "", () => { editingPath = null; renderSkills(); });
    row.appendChild(nm);
    row.appendChild(wrap);
    row.appendChild(bar);
    box.appendChild(row);
    sync();
    return;
  }
  for (const s of list) {
    const row = document.createElement("div");
    row.className = "gws-item";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    cb.className = "skill-cb";
    cb.dataset.path = s.path;
    row.appendChild(cb);
    const text = document.createElement("div");
    text.className = "skill-text";
    const name = document.createElement("div");
    name.className = "ext-name skill-name";
    name.textContent = s.name;
    if (s.tokens) {
      const tv = document.createElement("span");
      tv.className = "gws-ver";
      // Only the two numbers carry the bold amber; the words stay dim.
      tv.innerHTML = s.manual
        ? "  <b class=\"skill-tok\">" + s.tokens + "</b> tok when loaded"
          + " — not in the prompt"
        : "  ≈ <b class=\"skill-tok\">" + (s.front || 0)
          + "</b> tok listed · <b class=\"skill-tok\">" + s.tokens
          + "</b> tok when loaded";
      name.appendChild(tv);
    }
    const why = document.createElement("div");
    why.className = "ext-desc";
    why.textContent = s.desc || "—";
    text.appendChild(name);
    text.appendChild(why);
    row.appendChild(text);
    const btns = document.createElement("div");
    btns.className = "skill-btns";
    mkBtn(btns, s.manual ? "Manual" : "Auto-load", "", () => {
      // Flip to the other mode: currently auto → make manual, and vice
      // versa. (Sending !s.manual wrote an explicit auto over a default
      // auto — a visible no-op.)
      window.picalmSend({ type: "set_skill_mode",
        path: s.path, auto: s.manual });
    });
    mkBtn(btns, "Edit", "", () => {
      editingPath = s.path;
      editingContent = "";
      renderSkills();
      window.picalmSend({ type: "read_skill", path: s.path });
    });
    const del = document.createElement("button");
    del.className = "del-icon";
    del.title = "Delete this skill";
    del.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13"'
      + ' aria-hidden="true"><path fill="currentColor"'
      + ' d="M6 1h4v2h5v2H1V3h5V1zM3.2 6h9.6l-.9 9H4.1l-.9-9z"/></svg>';
    del.addEventListener("click", () => {
      if (confirm("Delete skill " + s.name + "?")) {
        window.picalmSend({ type: "delete_skill", path: s.path });
      }
    });
    btns.appendChild(del);
    row.appendChild(btns);
    box.appendChild(row);
  }
}

$("skills-open").addEventListener("click", () => {
  // Toggle: clicking the rail icon again collapses the page.
  if (document.body.classList.contains("skills-open")) {
    closeSkills();
    return;
  }
  closeSessions();
  closeExt();
  document.body.classList.add("skills-open");
  $("skills-page").classList.remove("hidden");
  $("skills-open").classList.add("active");
  window.picalmSend({ type: "request_skills" });
});
function closeSkills() {
  document.body.classList.remove("skills-open");
  $("skills-page").classList.add("hidden");
  $("skills-open").classList.remove("active");
}
$("skills-close").addEventListener("click", closeSkills);
$("skills-reload").addEventListener("click", () =>
  window.picalmSend({ type: "restart_pi" }));

// Bulk mode: select-all gate + Set Manual / Set Auto-load over the checked
// rows; Swift edits every frontmatter and reloads pi once.
$("skills-all").addEventListener("change", () => {
  const on = $("skills-all").checked;
  document.querySelectorAll("#skills-items .skill-cb")
    .forEach((c) => { c.checked = on; });
});
const bulkModes = (auto) => {
  const list = [...document.querySelectorAll("#skills-items .skill-cb")]
    .filter((c) => c.checked)
    .map((c) => ({ path: c.dataset.path, auto }));
  if (list.length) window.picalmSend({ type: "set_skill_modes", list });
};
$("skills-manual").addEventListener("click", () => bulkModes(false));
$("skills-auto").addEventListener("click", () => bulkModes(true));

// ---------------------------------------------------------------- doc panel
// .md / .html assets render on the right with the chat compressed; chips in
// the chat open them. Rendered view or syntax-highlighted Code view.
let docState = null;    // {kind: "html"|"md", content, url, path, name}
let lastTool = null;
let turnPaths = [];   // .md/.html paths touched this turn

function docChip(kind, content) {
  return '<button class="doc-chip" data-kind="' + kind
    + '" data-enc="' + encodeURIComponent(content)
    + '">View ' + (kind === "html" ? "page" : "document")
    + ' in panel →</button>';
}

function setDoc(state) {
  docState = state;
  $("doc-name").textContent = state.name || state.path || "document";
  $("doc").classList.remove("hidden");
  renderDoc();
}

function renderDoc() {
  const body = $("doc-body");
  if (!docState) { body.innerHTML = ""; return; }
  if (docState.kind === "html") {
    body.innerHTML = '<div class="doc-frame"><iframe sandbox="'
      + 'allow-scripts allow-same-origin"></iframe></div>';
    const fr = body.querySelector("iframe");
    // srcdoc keeps the sandbox; a <base> tag lets relative images and
    // links resolve next to the file (the frame can't read outside the
    // main frame's file-access scope).
    fr.srcdoc = docState.url
      ? '<base href="' + docState.url.replace(/[^/]*$/, "") + '">'
        + docState.content
      : docState.content;
  } else {
    body.innerHTML = '<div class="msg assistant doc-md">'
      + markdown(docState.content) + "</div>";
  }
}

$("doc-close").addEventListener("click", () => {
  docState = null; $("doc").classList.add("hidden");
});

// Chips inside chat messages open their asset in the panel. The name comes
// from a file path in the message, else the page's <title>.
function docLabel(path, content, kind) {
  // ~/path/to/file, never the full absolute path.
  if (path) return path.replace(/^\/(Users|home)\/[^/]+\//, "~/");
  if (kind === "html") {
    const t = (content || "").match(/<title>([^<]*)<\/title>/i);
    if (t && t[1].trim()) return t[1].trim();
  }
  return kind === "html" ? "untitled.html" : "untitled.md";
}

document.addEventListener("click", (e) => {
  const al = e.target.closest("a.doc-link");
  if (al) {
    e.preventDefault();
    window.picalmSend({ type: "open_doc", path: al.dataset.path });
    return;
  }
  const cp = e.target.closest("code.doc-path");
  if (cp) {
    window.picalmSend({ type: "open_doc", path: cp.dataset.path });
    return;
  }
  const chip = e.target.closest(".doc-chip");
  if (!chip) return;
  if (chip.dataset.path) {
    window.picalmSend({ type: "open_doc", path: chip.dataset.path });
    return;
  }
  const content = decodeURIComponent(chip.dataset.enc);
  const kind = chip.dataset.kind;
  const msg = chip.closest(".msg");
  const m = (msg ? msg.textContent : "")
    .match(/[^\s"']+[~\w.-]*\.(md|markdown|html?)\b/i);
  setDoc({ kind, content, name: docLabel(m ? m[0] : null, content, kind) });
});

function touchDelta() {
  const now = Date.now();
  if (!msgDeltaStart) msgDeltaStart = now;
  msgDeltaEnd = now;
}

// Turn-level token stats: a turn can span several model calls (tool calls +
// the final answer). One meta line per turn, attached when it settles.
// tok/s uses the streaming window (first→last delta), not the whole request
// duration — durationMs includes time-to-first-token and provider overhead,
// which read far slower than the model actually generates.
function accumulateTurnStats(msg) {
  if (!turnStats) turnStats = { output: 0, total: 0, reasoning: 0, ms: 0 };
  const u = msg.usage || {};
  turnStats.output += u.output || 0;
  turnStats.total += u.totalTokens || u.output || 0;
  turnStats.reasoning += u.reasoning || 0;
  if (msgDeltaStart && msgDeltaEnd > msgDeltaStart) {
    turnStats.ms += msgDeltaEnd - msgDeltaStart;
  }
  if (lastTps > 0) turnStats.peak = lastTps;
  msgDeltaStart = 0;
  msgDeltaEnd = 0;
}

function finishTurnMeta() {
  const s = turnStats;
  turnStats = null;
  if (!s || !currentAssistant || s.output <= 0) return;
  const secs = Math.max(0.1, (s.ms || (Date.now() - promptStart)) / 1000);
  // Prefer the extension's sliding-window readout (what pi shows live);
  // fall back to our own delta-window average when it isn't installed.
  const tps = Math.round(s.peak || s.output / secs);
  debugLog2("meta: output=" + s.output + " ms=" + s.ms
    + " wall=" + (Date.now() - promptStart) + " secs=" + secs.toFixed(1)
    + " tps=" + tps);
  const parts = [fmtTokens(s.total) + " tokens", tps + " tok/s"];
  if (s.reasoning) parts.push("incl. reasoning");
  currentAssistant.meta = parts.join(" · ");
  renderAssistant();
}

// Streaming fires hundreds of deltas a second; re-rendering the whole
// assistant block per delta saturated the main thread ("Not responding").
// One render per animation frame is plenty.
let renderQueued = false;
function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderAssistant(true); });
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
  // No px cap here — CSS max-height (40vh) caps it and only then scrolls.
  input.style.height = input.scrollHeight + "px";
}

// Shell-style input history: ArrowUp walks back, ArrowDown forward.
let inputHistory = [];
let historyIdx = -1;
let inputDraft = "";
function histMove(dir) {
  if (!inputHistory.length) return;
  if (historyIdx === -1) {
    if (dir === "down") return;
    inputDraft = input.value;
    historyIdx = inputHistory.length - 1;
  } else if (dir === "up") {
    if (historyIdx === 0) return;
    historyIdx--;
  } else {
    historyIdx++;
    if (historyIdx >= inputHistory.length) {
      historyIdx = -1;
      input.value = inputDraft;
      autoGrow();
      return;
    }
  }
  input.value = inputHistory[historyIdx];
  autoGrow();
  input.setSelectionRange(input.value.length, input.value.length);
}

async function submit(preset) {
  // The click listener may hand us a MouseEvent; only a string is a preset.
  const text = (typeof preset === "string" ? preset : input.value).trim();
  if (!text || busy) return;
  turnPaths = [];
  inputHistory.push(text);
  historyIdx = -1;
  inputDraft = "";
  input.value = "";
  autoGrow();
  addUserMessage(text);
  currentAssistant = null;
  busy = true;
  promptStart = Date.now();
  turnStats = null;
  msgDeltaStart = 0;
  msgDeltaEnd = 0;
  lastTps = 0;
  setComposer();
  setStatus("Pi is thinking…");
  const rec = await send({ type: "prompt", message: text, streamingBehavior: "followUp" });
  if (rec && rec.success === false) statusLine(rec.error || "Prompt rejected.");
}

$("send").addEventListener("click", () => submit());
$("stop").addEventListener("click", async () => {
  await send({ type: "abort" });
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
  if (e.key === "ArrowUp") { e.preventDefault(); histMove("up"); }
  if (e.key === "ArrowDown") { e.preventDefault(); histMove("down"); }
});
input.addEventListener("input", autoGrow);

// ---------------------------------------------------------------- markdown

// PICALM_DEBUG telemetry from the page (see Swift side, case "dbg").
function debugLog2(msg) {
  if (window.picalmSend) window.picalmSend({ type: "dbg", msg: String(msg) });
}
// (esc/inline/markdown/textOf/collectText/summarizeToolArgs live in core.js,
//  which index.html loads before this file and the tests require directly.)

// ---------------------------------------------------------------- settings

let currentThemeName = "dark";
const EXTENSIONS = [
  { src: "npm:pi-web-access", name: "pi-web-access", desc: "Lets Pi fetch webpages and search the internet on its own." },
  { src: "npm:pi-subagents", name: "pi-subagents", desc: "Pi can hand big jobs to helper agents and run them in parallel." },
  { src: "npm:pi-token-speed", name: "pi-token-speed", desc: "Shows how fast Pi is answering and what each reply costs." },
  { src: "npm:@dietrichgebert/ponytail", name: "@dietrichgebert/ponytail", desc: "Keeps Pi's answers lean — the simplest solution that works." },
];

// Reusable shell function: make npm available on a machine that has none —
// the official standalone node tarball into ~/.pi/agent/node, no sudo, no
// tty, no package manager. Any step that needs npm calls this instead of
// assuming it.
const ENSURE_NODE =
  "ensure_node() {"
  + " command -v npm >/dev/null 2>&1 && return 0;"
  + " F=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/"
  + " | grep -o 'node-v[0-9.]*-darwin-arm64.tar.gz' | head -1);"
  + " [ -n \"$F\" ] || return 1;"
  + " mkdir -p $HOME/.pi/agent/node"
  + " && curl -fsSL https://nodejs.org/dist/latest-v22.x/$F"
  + " | tar -xz -C $HOME/.pi/agent/node --strip-components=1"
  + " && export PATH=$HOME/.pi/agent/node/bin:$PATH; }";


function openSettings() {
  $("settings").classList.remove("hidden");
  renderColorGrid();
  renderGoogle();
  renderPi();
  window.picalmSend({ type: "request_gws" });   // fresh versions/updates
}

// The harness itself: version + ✓ when installed, official installer when not.
function renderPi() {
  const box = $("pi-items");
  if (!box) return;
  box.innerHTML = "";
  const row = document.createElement("div");
  row.className = "gws-item";
  const text = document.createElement("div");
  const name = document.createElement("div");
  name.className = "ext-name";
  name.textContent = "pi";
  if (gwsInfo.piVersion) {
    const sv = document.createElement("span");
    sv.className = "gws-ver";
    sv.textContent = "  " + gwsInfo.piVersion;
    name.appendChild(sv);
  }
  const why = document.createElement("div");
  why.className = "ext-desc";
  why.textContent = "The agent harness pi-calm drives (pi.dev, macOS/Linux).";
  text.appendChild(name);
  text.appendChild(why);
  row.appendChild(text);
  if (gwsInfo.pi) {
    const ok = document.createElement("span");
    ok.className = "gws-ok";
    ok.textContent = "✓";
    row.appendChild(ok);
  } else {
    mkBtn(row, "Install", "", async () => {
      await gwsCommand("curl -fsSL https://pi.dev/install.sh | sh",
        "Installing pi");
      window.picalmSend({ type: "restart_pi" });
    });
  }
  box.appendChild(row);
}

// Live log cards for long-running shell commands. Keyed by request id; the
// card shows an elapsed timer and the last lines of output, so a long
// install never looks like a hang.
const bashCards = new Map();
// Render one line of a live card's tail: escape it, then turn any URL into a
// clickable link — the navigation delegate opens http(s) link-activated URLs
// in the default browser, so a machine where auto-open fails still has a
// one-click path to the consent page.
function tailLine(line) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return esc(line).replace(/https?:\/\/[^\s<>"']+/g, (m) =>
    `<a href="${m}" target="_blank" rel="noreferrer">${m}</a>`);
}

function bashCard(id, label) {
  const el = document.createElement("div");
  el.className = "bash-card";
  const head = document.createElement("div");
  head.className = "bash-head";
  const spin = document.createElement("span");
  spin.className = "bash-spin";
  const elapsed = document.createElement("span");
  elapsed.className = "bash-elapsed";
  const t0 = Date.now();
  const tick = setInterval(() => {
    const s = Math.floor((Date.now() - t0) / 1000);
    elapsed.textContent = Math.floor(s / 60) + ":"
      + String(s % 60).padStart(2, "0");
  }, 1000);
  head.append(spin, document.createTextNode(" " + label + " "), elapsed);
  const labelNode = spin.nextSibling;
  const tail = document.createElement("pre");
  tail.className = "bash-tail";
  tail.textContent = "starting…";
  el.append(head, tail);
  el.title = "Click to dismiss";
  el.addEventListener("click", () => dismiss(id));
  document.body.appendChild(el);
  const rec = { el, head, tail, tick, spin, labelNode, label };
  bashCards.set(id, rec);
  return rec;
}
function dismiss(id) {
  const c = bashCards.get(id);
  if (!c) return;
  clearInterval(c.tick);
  c.el.remove();
  bashCards.delete(id);
}
function bashDone(id, ok) {
  const c = bashCards.get(id);
  if (!c) return;
  clearInterval(c.tick);
  c.spin.classList.add(ok ? "done" : "fail");
  c.labelNode.textContent = " " + c.label
    + (ok ? " — done" : " — failed") + " ";
  if (ok) setTimeout(() => dismiss(id), 6000);
}

// First-launch setup: every piece individually uncheckable.
const SETUP_ITEMS = [
  ["pi", "pi — the agent harness (pi.dev installer)."],
  ...EXTENSIONS.map((e) => ["ext:" + e.src, e.name + " — " + e.desc]),
  ["gws", "gwscli — the official Google Workspace CLI pi uses for Google."],
];
let setupShown = false;

// Two detail cards: the pi group and its extensions, and Google.
const SETUP_GROUPS = [
  ["pi & its extensions", (k) => k === "pi" || k.startsWith("ext:")],
  ["Google & its skills", (k) => k === "gws"],
];

function openSetup() {
  const box = $("setup-cards");
  box.innerHTML = "";
  for (const [title, match] of SETUP_GROUPS) {
    const card = document.createElement("div");
    card.className = "setup-card";
    const h = document.createElement("div");
    h.className = "ext-name";
    h.textContent = title;
    card.appendChild(h);
    for (const [key, why] of SETUP_ITEMS) {
      if (!match(key)) continue;
      const row = document.createElement("label");
      row.className = "gws-item setup-item";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = true;
      cb.dataset.key = key;
      const span = document.createElement("span");
      span.className = "ext-desc";
      span.textContent = why;
      row.appendChild(cb);
      row.appendChild(span);
      card.appendChild(row);
    }
    box.appendChild(card);
  }
  $("setup-why").textContent =
    "pi-calm couldn't find pi. Install it now, with the recommended extras?";
  $("setup").classList.remove("hidden");
}
function closeSetup() { $("setup").classList.add("hidden"); }

$("setup-close").addEventListener("click", closeSetup);
$("setup-skip").addEventListener("click", closeSetup);
$("setup-all").addEventListener("change", () => {
  const all = $("setup-all").checked;
  document.querySelectorAll("#setup-cards input")
    .forEach((c) => { c.checked = all; });
});
$("setup-install").addEventListener("click", async () => {
  const on = new Set([...document.querySelectorAll("#setup-cards input")]
    .filter((c) => c.checked).map((c) => c.dataset.key));
  const parts = [];
  // The chain is git-free by design: a fresh Mac has no Command Line Tools,
  // and /usr/bin/git is a stub that pops an unanswerable GUI dialog when
  // called. Nothing here may call git — skills are fetched as a codeload
  // tarball (curl | tar); everything else is npm or the pi installer.
  // node bootstrap as a reusable shell function: the pi installer and the
  // gws install both need npm, and a fresh machine has no node — so any
  // step that needs npm calls ensure_node first instead of assuming an
  // earlier step supplied it.
  parts.push(ENSURE_NODE);
  if (on.has("pi")) parts.push("ensure_node || echo NODE_SETUP_FAILED");
  if (on.has("pi")) parts.push(
    "curl -fsSL https://pi.dev/install.sh | sh || echo PI_SETUP_FAILED");
  // The installer's pi lives in ~/.pi/agent/bin, which this shell only
  // learns about on its next login — put it on PATH for the steps below.
  if (on.has("pi")) parts.push("export PATH=\"$HOME/.pi/agent/bin:$PATH\"");
  for (const e of EXTENSIONS) {
    if (on.has("ext:" + e.src)) {
      parts.push("pi install " + e.src
        + " || echo 'extension " + e.name + " failed'");
    }
  }
  if (on.has("gws")) parts.push(
    "ensure_node || echo NODE_SETUP_FAILED"
    + "; (command -v gws >/dev/null"
    // npm is the path: the standalone node owns its own prefix, no sudo.
    + " || npm install -g @googleworkspace/cli"
    + " || echo 'gws install failed')"
    // Skills without git or npx: the repo's skills/ tree copied straight
    // into ~/.agents/skills, where pi (and the autoload step) reads them.
    + ' && mkdir -p "$HOME/.agents/skills"'
    + ' && T=$(mktemp -d)'
    + ' && curl -fsSL https://codeload.github.com/googleworkspace/cli/tar.gz/refs/heads/main'
    + ' | tar xz -C "$T"'
    + ' && cp -R "$T"/cli-main/skills/* "$HOME/.agents/skills/"'
    + ' && echo "gws skills copied"'
  );
  closeSetup();
  if (!parts.length) return;
  const rid = "setup" + (++reqSeq);
  bashCard(rid, "Setting up pi-calm — this can take a while");
  statusLine("Setting up pi-calm… (output streams in the card)");
  const rec = await send({ type: "bash", id: rid,
                           command: parts.join(" ; ") });
  const out = (rec && rec.data && rec.data.output) || "";
  // Exit status alone can't judge a `;` chain: the sentinels say which step
  // actually broke.
  const ok = rec && rec.success !== false
    && !/PI_SETUP_FAILED|NODE_SETUP_FAILED/.test(out);
  bashDone(rid, ok);
  if (ok) {
    statusLine("Setup done.");
    // Same as the Google page: the skills CLI marks everything manual;
    // the locked set wants auto-load.
    if (on.has("gws")) {
      window.picalmSend({ type: "gws_skills_autoload" });
    }
  } else {
    // Surface the last line of real output — exit codes alone don't say why.
    const out = ((rec && rec.data && rec.data.output) || "")
      .trim().split("\n").filter(Boolean).slice(-1)[0] || "";
    statusLine("Setup failed: " + ((rec && rec.error) || "unknown error")
      + (out ? " — " + out.slice(0, 120) : ""));
  }
  if (on.has("pi") && !gwsInfo.pi) {
    window.picalmSend({ type: "restart_pi" });
  }
  window.picalmSend({ type: "request_gws" });
});

// Google section: sign-in state + the two gws flows. Credentials stay in
// gwscli keeps its own store; sign-in is `gwscli auth login`.
let gwsInfo = { exists: false, gws: true };
let gwsAutoAuthed = false;

// Every service gws speaks; the ticks decide the OAuth scope list.
const GWS_SERVICES = ["gmail", "calendar", "drive", "docs", "sheets",
  "slides", "tasks", "people", "chat", "classroom", "forms", "keep",
  "admin-reports"];
let gwsSvcSet = new Set(["gmail", "calendar", "drive", "docs", "sheets"]);

// Google Integration rows: why each piece exists, its version, and a green
// check when ready or an Install / Upgrade / Config button when not.
// Shared row-button helper (extensions + Google Integration rows).
const mkBtn = (row, text, cls, fn) => {
  const btn = document.createElement("button");
  btn.textContent = text;
  if (cls) btn.className = cls;
  if (fn) btn.addEventListener("click", fn);
  row.appendChild(btn);
  return btn;
};

const GWS_WHY = {
  "gwscli":
    "The official Google Workspace CLI (gwscli) pi uses for email, calendar,"
    + " drive, docs and sheets. Installing it also drops the CLI's packaged"
    + " agent skills into ~/.agents/skills.",
};

function renderGoogle() {
  const el = $("gws-status");
  if (!el) return;
  // gws exposes no expiry, so the remaining window comes from the last
  // proof-of-life stamp pi-calm takes on each successful probe (daily).
  const tokLeft = () => {
    const at = gwsInfo.okAt || 0;
    if (!at) return "";
    let left = 86400 - (Date.now() / 1000 - at);
    if (left < 0) left = 0;
    const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60);
    return " — " + (h > 0 ? h + "h " : "") + m + "m left on the token";
  };
  el.textContent = (gwsInfo.token || {}).state === "ok"
    ? "Authenticated as " + (gwsInfo.token.email || "your account")
      + tokLeft()
    : (gwsInfo.token || {}).state === "expired"
      ? "Token expired or revoked — re-authorise with the button below."
      : gwsInfo.exists
        ? "gwscli installed — sign in below."
        : "gwscli not installed — run setup below.";
  // The bundled OAuth client is scoped to its Workspace org; without this
  // line a sign-in with an outside account just looks like a dead end.
  if ((gwsInfo.token || {}).state !== "ok") {
    el.textContent += " The bundled Google client is org-scoped — in the "
      + "browser, pick a member account; others get \"Access blocked\".";
  }
  const v = gwsInfo.versions || {};
  const updates = gwsInfo.updates || [];
  const outdated = (t) => updates.some((u) => u.startsWith(t));
  const rows = [
    ["gwscli", v["gwscli"],
      !gwsInfo.gws ? { label: "Install", cmd: gwsInstallCmd() }
      : outdated("gwscli")
        ? { label: "Upgrade",
            cmd: ENSURE_NODE + "; ensure_node || echo NODE_SETUP_FAILED; "
              + "npm install -g @googleworkspace/gwscli@latest"
              + " || echo 'upgrade failed: npm not available'" }
        : "ok"],
  ];
  const box = $("gws-items");
  box.innerHTML = "";
  renderGwsServices();
  for (const [token, ver, side] of rows) {
    const row = document.createElement("div");
    row.className = "gws-item";
    const text = document.createElement("div");
    const name = document.createElement("div");
    name.className = "ext-name";
    name.textContent = token;
    if (ver) {
      const sv = document.createElement("span");
      sv.className = "gws-ver";
      sv.textContent = "  " + ver;
      name.appendChild(sv);
    }
    const why = document.createElement("div");
    why.className = "ext-desc";
    why.textContent = GWS_WHY[token];
    text.appendChild(name);
    text.appendChild(why);
    row.appendChild(text);
    if (side === "ok") {
      const ok = document.createElement("span");
      ok.className = "gws-ok";
      ok.textContent = "✓";
      row.appendChild(ok);
    } else {
      mkBtn(row, side.label, "", () => gwsCommand(side.cmd, side.label));
    }
    box.appendChild(row);
  }
  // Daily re-auth: the stored refresh token dies roughly daily, so kick the
  // sign-in flow once per launch and let the browser approval finish it.
  if ((gwsInfo.token || {}).state === "expired" && !gwsAutoAuthed) {
    gwsAutoAuthed = true;
    $("gws-login").click();
  }
}

function renderGwsServices() {
  const box = $("gws-services");
  box.innerHTML = "";
  for (const s of GWS_SERVICES) {
    const lab = document.createElement("label");
    lab.className = "gws-svc";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = gwsSvcSet.has(s);
    cb.addEventListener("change", () => {
      if (cb.checked) gwsSvcSet.add(s); else gwsSvcSet.delete(s);
      window.picalmSend({
        type: "set_gws_services", services: [...gwsSvcSet].join(","),
      });
    });
    lab.appendChild(cb);
    lab.appendChild(document.createTextNode(" " + s));
    box.appendChild(lab);
  }
}

async function gwsCommand(command, label) {
  statusLine(label + "… (browser consent may open)");
  const rid = "gws" + (++reqSeq);
  bashCard(rid, label);
  const rec = await send({ type: "bash", id: rid, command });
  const ok = rec && rec.success !== false;
  bashDone(rid, ok);
  window.picalmSend({ type: "request_gws" });
  // npx skills add marks everything manual; the locked set wants auto-load.
  if (ok && (command.includes("gws skills copied") || command.includes("skills add"))) {
    window.picalmSend({ type: "gws_skills_autoload" });
  }
  statusLine(ok ? label + " done."
    : label + " failed: " + ((rec && rec.error) || "unknown error"));
}

// Sign-in is one click plus Google's own guided page. gwscli ships without
// an OAuth client, so when none is configured pi-calm opens the official
// personal-mode setup page (no verification, works for any account), waits
// for the client JSON the page downloads into ~/Downloads, registers it with
// `auth setup`, then runs `auth login` — whose authorization URL Swift
// opens in the default browser and whose localhost callback completes here.
function gwsSignInCmd() {
  // One click, then Google's own consent screen. pi-calm asks gw for a
  // device record and opens gw's /oauth/start, which 302s straight to
  // Google with prompt=consent — the user sees the familiar "pi-calm wants
  // access" page and approves once, like every consumer app ever made. gw
  // keeps the refresh token keyed by account email (pensive uses it per
  // account); the same record seeds gwscli's local token store, so pi
  // refreshes natively forever. Tokens travel on stdin into node and never
  // appear on the card.
  const scopes = '["gmail","calendar","drive","docs","sheets","tasks","people"]';
  return [
    ENSURE_NODE,
    'command -v gwscli >/dev/null || ' + gwsInstallCmd(),
    'GW="https://gw.fullaware.io"',
    `R=$(curl -sS -m 15 -X POST "$GW/device" -H 'content-type: application/json' -d '{"scopes":${scopes}}')`,
    String.raw`U=$(printf '%s' "$R" | sed -E 's/.*"user_code":"([^"]+)".*/\1/')`,
    String.raw`D=$(printf '%s' "$R" | sed -E 's/.*"device_code":"([^"]+)".*/\1/')`,
    'URL="$GW/oauth/start?code=$U"',
    'echo "GOOGLE_SIGNIN_URL=$URL"',
    'command -v open >/dev/null && open "$URL" || true',
    'echo "Google opens next: approve pi-calm once and you are done."',
    'T=$(mktemp -d)',
    'for i in $(seq 1 100); do',
    String.raw`  curl -sS -m 10 -X POST "$GW/device/poll" -H 'content-type: application/json' -d "{\"device_code\":\"$D\"}" -o "$T/p.json"`,
    String.raw`  S=$(grep -oE '"status":"[^"]+"' "$T/p.json" | sed -E 's/"status":"([^"]+)"/\1/')`,
    '  [ "$S" = approved ] && break',
    '  [ "$S" = denied ] && { echo "GW_DENIED"; exit 1; }',
    '  sleep 3',
    'done',
    String.raw`C=$(grep -oE '"credentials":"[^"]+"' "$T/p.json" | sed -E 's/"credentials":"([^"]+)"/\1/')`,
    String.raw`E=$(grep -oE '"email":"[^"]+"' "$T/p.json" | sed -E 's/"email":"([^"]+)"/\1/')`,
    'if [ -z "$C" ]; then echo "GW_TIMEOUT — no approval within 5 minutes."; exit 1; fi',
    // stdin → node → gwscli token.json; the refresh token lives in the
    // store, so pi keeps working after the access token expires.
    String.raw`printf '%s' "$C" | node -e 'let s="";process.stdin.on("data",function(d){s+=d}).on("end",function(){var c=JSON.parse(Buffer.from(s,"base64").toString()),os=require("os"),path=require("path"),f=path.join(os.homedir(),"Library","Application Support","gwscli","token.json");require("fs").mkdirSync(path.dirname(f),{recursive:true});require("fs").writeFileSync(f,JSON.stringify({access_token:c.access_token||"",token_type:c.token_type||"Bearer",refresh_token:c.refresh_token||"",expiry:c.expiry_date?new Date(c.expiry_date).toISOString():"2027-01-01T00:00:00Z",scope:c.scope||""}),{mode:384});});'`,
    'echo "GWSCLI_SIGNED_IN as ${E:-your account}"',
  ].join("\n");
}
$("gws-login").addEventListener("click", () => {
  gwsCommand(gwsSignInCmd(), "Google sign-in");
});

function closeSettings() { $("settings").classList.add("hidden"); }

// ---------------------------------------------------------------- context pie

// The composer pie shows prompt tokens of the latest turn against the active
// model's context window; hover reads the numbers, click offers compaction.
let ctxUsedTokens = 0;
function ctxWindow() {
  const m = (allModels || []).find((x) => x.id === activeModelId);
  return (m && m.contextWindow) || 0;
}
function renderCtxPie() {
  const w = ctxWindow();
  const pct = w ? Math.min(100, Math.round((ctxUsedTokens / w) * 100)) : 0;
  document.querySelector(".ctx-fg")
    .setAttribute("stroke-dasharray", pct + " " + (100 - pct));
  document.querySelector(".ctx-pct").textContent = w ? pct + "%" : "";
  $("ctx-pie").title = w
    ? ctxUsedTokens.toLocaleString() + " / " + w.toLocaleString()
      + " tok (" + pct + "%)"
    : "No context window known for the active model";
}
function closeCompact() { $("compact-q").classList.add("hidden"); }
$("ctx-pie").addEventListener("click", () => {
  $("compact-q").classList.remove("hidden");
});
$("compact-no").addEventListener("click", closeCompact);
$("compact-yes").addEventListener("click", async () => {
  closeCompact();
  statusLine("Compacting…");
  const rec = await send({ type: "compact" });
  const after = rec && rec.data && rec.data.estimatedTokensAfter;
  statusLine(after
    ? "Compacted — ~" + after.toLocaleString() + " tok after."
    : "Compacted.");
  window.picalmSend({ type: "request_models" });
});

// Help: starter questions (click to ask Pi) + a small FAQ + version.
const HELP_QUESTIONS = [
  "What can you do in pi-calm?",
  "What is a session in pi-calm?",
  "What is a session folder in pi-calm?",
];
const HELP_FAQ = [
  ["What is a session in pi-calm?",
    "One conversation with Pi. Everything you and Pi say is saved as a "
    + "session; ☰ reopens any of them later."],
  ["What is a session folder in pi-calm?",
    "The working directory Pi runs in. The ☰ panel groups chats by folder; "
    + "“Choose folder…” starts a new chat in another one."],
  ["How do I change the look, model or extensions in pi-calm?",
    "Settings (⚙): theme, the 12 colour slots, text size, extensions "
    + "and the model switcher all live there."],
];
let appVersion = "";

function openHelp() {
  const q = $("help-questions");
  q.innerHTML = "";
  for (const text of HELP_QUESTIONS) {
    const b = document.createElement("button");
    b.className = "q-chip";
    b.textContent = text;
    b.addEventListener("click", () => { closeHelp(); submit(text); });
    q.appendChild(b);
  }
  const f = $("help-faq");
  f.innerHTML = "";
  for (const [question, answer] of HELP_FAQ) {
    const h = document.createElement("div");
    h.className = "faq-q";
    h.textContent = question;
    const a = document.createElement("div");
    a.className = "faq-a";
    a.textContent = answer;
    f.appendChild(h);
    f.appendChild(a);
  }
  $("help-version").textContent = appVersion
    ? "pi-calm " + appVersion : "";
  window.picalmSend({ type: "request_update" });
  renderUpdate();
  $("help").classList.remove("hidden");
}

// Self-update row: the GitHub release check answers asynchronously.
let updateInfo = { available: false };
function renderUpdate() {
  const note = $("help-update-note");
  const btn = $("help-update-btn");
  if (!note) return;
  // Calm signal outside the modal: a dot on the Help rail icon.
  $("help-open").classList.toggle("update-dot", updateInfo.available);
  if (updateInfo.available) {
    note.textContent = "pi-calm " + updateInfo.version + " on GitHub — "
      + "this install is older.";
    btn.classList.remove("hidden");
  } else {
    note.textContent = "Up to date.";
    btn.classList.add("hidden");
  }
}
$("help-update-btn").addEventListener("click", () => {
  if (updateInfo.url) {
    $("help-update-note").textContent = "Updating… the app relaunches.";
    window.picalmSend({ type: "update_app", url: updateInfo.url });
  }
});
// Calm cadence: Swift checks on startup; re-check daily while running.
// The daily tick also refreshes the gws token state, which drives the
// automatic re-auth above.
setInterval(() => {
  window.picalmSend({ type: "request_update" });
  window.picalmSend({ type: "request_gws" });
}, 24 * 60 * 60 * 1000);
window.picalmSend({ type: "request_gws" });   // token state at startup
function closeHelp() { $("help").classList.add("hidden"); }

// Clicking the dimmed backdrop (not the card) closes the modal.
for (const [overlay, close] of [["settings", closeSettings],
                                ["help", closeHelp],
                                ["setup", closeSetup],
                                ["compact-q", closeCompact]]) {
  $(overlay).addEventListener("click", (e) => {
    if (e.target === $(overlay)) close();
  });
}

$("help-open").addEventListener("click", openHelp);
$("help-close").addEventListener("click", closeHelp);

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
      .getPropertyValue(cssVarName(key)).trim() || "#000000";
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
    refreshThemeIcon();
  });
});

// Topbar theme toggle: the glyph shows the mode you'd switch TO.
function refreshThemeIcon() {
  $("theme-toggle").textContent =
    currentThemeName === "dark" ? "☀︎" : "☾︎";
}
$("theme-toggle").addEventListener("click", () => {
  window.picalmSend({
    type: "set_theme",
    theme: currentThemeName === "dark" ? "light" : "dark",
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
  const byProvider = groupModelsByProvider(allModels);
  for (const provider of [...byProvider.keys()].sort()) {
    const group = document.createElement("optgroup");
    group.label = provider;
    for (const m of byProvider.get(provider).sort(byModelName)) {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = modelOptionLabel(m, activeModelId);
      group.appendChild(opt);
    }
    sel.appendChild(group);
  }
  if (prev && byProvider.has(prevProviderOf(prev))) sel.value = prev;
  $("model-note").textContent = modelNote(allModels, byProvider.size);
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
  const ml = $("model-label");
  if (ml) ml.textContent = model.name || model.id;
  // Keep the Settings select on the active model too.
  const sel = $("model-select");
  if (sel) {
    for (const o of sel.options) if (o.value === model.id) sel.value = model.id;
  }
  const am = $("active-model");
  if (am) am.textContent = activeModelLine(model);
}

// models.json opens in the system default editor; Reload re-queries pi.
$("edit-models").addEventListener("click", () => {
  window.picalmSend({ type: "open_models_file" });
});

$("models-reload").addEventListener("click", () => {
  $("model-note").textContent = "Reloading…";
  window.picalmSend({ type: "get_available_models" });
});

// Installed-extension state from ~/.pi/agent (settings.json + extensions/).
let extInfo = { packages: [], versions: {}, dirs: [] };
let extUpdates = {};   // src -> newer version available

function renderExtensions() {
  const box = $("ext-items");
  if (!box) return;          // markup without the panel
  box.innerHTML = "";
  const installedPkg = new Set(extInfo.packages);
  const mkRow = (name, desc) => {
    const div = document.createElement("div");
    div.className = "ext-item";
    const left = document.createElement("div");
    const n = document.createElement("div");
    n.className = "ext-name";
    n.textContent = name;
    left.appendChild(n);
    if (desc) {
      const d = document.createElement("div");
      d.className = "ext-desc";
      d.textContent = desc;
      left.appendChild(d);
    }
    div.appendChild(left);
    box.appendChild(div);
    return div;
  };
  for (const ext of EXTENSIONS) {
    const row = mkRow(ext.name, ext.desc);
    if (installedPkg.has(ext.src)) {
      const v = extInfo.versions[ext.src];
      mkBtn(row, v ? "Installed v" + v : "Installed", "done");
      if (extUpdates[ext.src]) {
        mkBtn(row, "↑ v" + extUpdates[ext.src], "", () => installExtension(ext, true));
      }
      mkBtn(row, "Remove", "", () => removeExtension(ext.src, false));
    } else {
      mkBtn(row, "Install", "", () => installExtension(ext, false));
    }
  }
  const check = mkBtn(box, "Check for updates", "check", checkExtensionUpdates);
  check.id = "ext-check";
  // Whatever else the user has installed, ours or not.
  const others = extInfo.packages.filter((p) => !EXTENSIONS.some((e) => e.src === p));
  if (others.length || extInfo.dirs.length) {
    const head = document.createElement("div");
    head.className = "session-folder";
    head.textContent = "Your other extensions";
    box.appendChild(head);
    for (const p of others) {
      const v = extInfo.versions[p];
      const row = mkRow(p, null);
      mkBtn(row, v ? "Installed v" + v : "Installed", "done");
      mkBtn(row, "Remove", "", () => removeExtension(p, false));
    }
    for (const d of extInfo.dirs) {
      const row = mkRow(d, "loaded from ~/.pi/agent/extensions");
      mkBtn(row, "Installed", "done");
      mkBtn(row, "Remove", "", () => removeExtension(d, true));
    }
  }
}

// npm view each default package; flag rows whose installed version is older.
async function checkExtensionUpdates() {
  const btn = $("ext-check");
  if (btn) { btn.textContent = "Checking…"; btn.disabled = true; }
  const pkgs = EXTENSIONS.filter((e) => e.src.startsWith("npm:")).map((e) => e.src.slice(4));
  const rec = await send({
    type: "bash",
    command: pkgs.map((p) => `echo "${p} $(npm view ${p} version 2>/dev/null)"`).join("; "),
    excludeFromContext: true,
  });
  const out = (rec && rec.data && rec.data.output) || "";
  extUpdates = {};
  for (const line of out.split("\n")) {
    const parts = line.trim().split(/\s+/);
    const pkg = parts[0], ver = parts[1];
    if (!pkg || !ver) continue;
    const src = "npm:" + pkg;
    const have = extInfo.versions[src];
    if (have && ver !== have) extUpdates[src] = ver;
  }
  renderExtensions();
}

async function installExtension(ext, isUpdate) {
  statusLine((isUpdate ? "Updating " : "Installing ") + ext.name
    + "… (npm can take a minute)");
  const rec = await send({
    type: "bash",
    command: (isUpdate ? "pi update " : "pi install ") + ext.src,
  });
  if (rec && rec.success !== false) {
    extUpdates = {};
    window.picalmSend({ type: "request_extensions" });
    // pi loads extensions at startup: reload so the change takes effect.
    window.picalmSend({ type: "restart_pi" });
    statusLine((isUpdate ? "Updated " : "Installed ") + ext.name + ".");
  } else {
    statusLine((isUpdate ? "Update " : "Install ") + "failed: "
      + ((rec && rec.error) || "unknown error"));
  }
}

// Packages go through `pi remove`; directory extensions are deleted on disk.
async function removeExtension(src, isDir) {
  if (!confirm("Remove " + src + "?")) return;
  const cmd = isDir
    ? "rm -rf \"$HOME/.pi/agent/extensions/" + src + "\""
    : "pi remove " + src;
  statusLine("Removing " + src + "…");
  const rec = await send({ type: "bash", command: cmd });
  if (rec && rec.success !== false) {
    extUpdates = {};
    window.picalmSend({ type: "request_extensions" });
    window.picalmSend({ type: "restart_pi" });
    statusLine("Removed " + src + ".");
  } else {
    statusLine("Remove failed: " + ((rec && rec.error) || "unknown error"));
  }
}


// ---------------------------------------------------------------- sessions

// Recent chats, read from pi's own session directory (~/.pi/agent/sessions).
// Each entry is a .jsonl file; the first user message is the label.

// ---------------------------------------------------------------- sessions

// Swift scans the session store and answers a "sessions" request with the
// item list; no shell involved.

let currentSessionPath = "";
let pendingResume = "";

// Sessions live on a full-width page like Skills and Extensions; the rail
// icon toggles it.
function openSessionsPage() {
  // One full-width page at a time — opening a page closes the others.
  closeExt();
  closeSkills();
  document.body.classList.add("sessions-open");
  $("sessions-page").classList.remove("hidden");
  $("sessions-open").classList.add("active");
  loadSessionList();
}
function closeSessions() {
  document.body.classList.remove("sessions-open");
  $("sessions-page").classList.add("hidden");
  $("sessions-open").classList.remove("active");
}

// Used by the autotest hook (PICALM_OPEN=sessions).
function openSessions() {
  if (document.body.classList.contains("sessions-open")) loadSessionList();
  else openSessionsPage();
}

// On launch, resume the most recent chat: same scan as the ☰ panel, newest
// entry wins; switchTo replays its history into the chat.
async function continuePrevious() {
  // pi's --continue already resumed the newest session for the selected
  // folder; get_state tells us which file that is — replay it so the UI
  // shows the same conversation.
  const st = await send({ type: "get_state" });
  const path = (st && st.data && st.data.sessionFile) || "";
  currentSessionPath = path;
  if (!path) return;
  pendingResume = path;
  window.picalmSend({ type: "sessions" });
}

async function loadSessionList() {
  $("session-list").innerHTML = '<p class="hint">Loading…</p>';
  window.picalmSend({ type: "sessions" });
}

// The "sessions" handler answers with the item list Swift scanned.
async function renderSessionItems(items) {
  const box = $("session-list");
  // Which chat is live can change behind our back (/new, --continue);
  // ask pi before painting so the "current" marker is honest.
  try {
    const st = await send({ type: "get_state" });
    const p = st && st.data && st.data.sessionFile;
    if (p) currentSessionPath = p;
  } catch {}
  box.innerHTML = "";
  if (!items.length) {
    box.innerHTML = '<p class="hint">No past chats yet.</p>';
    return;
  }
  for (const group of groupByFolder(items)) {
    const head = document.createElement("div");
    head.className = "session-folder";
    head.textContent = group.folder
      + "  ·  " + group.items.length
      + (group.items.length === 1 ? " chat" : " chats");
    box.appendChild(head);
    for (const it of group.items) {
      const div = document.createElement("div");
      div.className = "session-item";
      const t = document.createElement("div");
      t.className = "session-title";
      // A real name beats the first-message fallback.
      t.textContent = it.name || it.title;
      const meta = document.createElement("div");
      meta.className = "session-meta";
      meta.textContent = [it.count + (it.count === 1 ? " message" : " messages"),
        it.tokens ? "≈" + (it.tokens >= 1000
          ? Math.round(it.tokens / 1000) + "k" : it.tokens) + " tok" : "",
        sessionAgo(it.mtime), it.model].filter(Boolean).join("  ·  ");
      div.appendChild(t);
      div.appendChild(meta);
      if (it.path === currentSessionPath) {
        // The chat the composer is talking into right now.
        div.classList.add("current");
        const cur = document.createElement("span");
        cur.className = "session-current";
        cur.textContent = "current";
        meta.insertBefore(cur, meta.firstChild);
        // Rename only works on the live session (pi writes the entry
        // itself); open another chat first to rename that one.
        const ren = document.createElement("button");
        ren.className = "session-ren";
        ren.title = "Rename this chat";
        ren.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15"' +
          ' aria-hidden="true"><path fill="none" stroke="currentColor"' +
          ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round"' +
          ' d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
        ren.addEventListener("click", async (e) => {
          e.stopPropagation();
          const name = prompt("Chat name", it.name || it.title);
          if (!name || !name.trim()) return;
          await send({ type: "set_session_name", name: name.trim() });
          loadSessionList();
        });
        div.appendChild(ren);
      }
      div.title = it.cwd || it.path;
      const del = document.createElement("button");
      del.className = "session-del";
      del.title = "Delete this chat";
      del.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13"'
        + ' aria-hidden="true"><path fill="currentColor"'
        + ' d="M6 1h4v2h5v2H1V3h5V1zM3.2 6h9.6l-.9 9H4.1l-.9-9z"/></svg>';
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        deleteSession(it);
      });
      div.appendChild(del);
      div.addEventListener("click", () => {
        // The point is to read the chat: drop the panel as we switch.
        closeSessions();
        switchTo(it);
      });
      box.appendChild(div);
    }
  }
}

// Delete a chat file after confirmation; refresh the list either way.
async function deleteSession(it) {
  if (!confirm("Delete this chat?")) return;
  const rec = await send({ type: "bash", command: "rm -f \"" + it.path + "\"" });
  if (rec && rec.success !== false) {
    // Deleting the live session would resurrect its file: pi keeps
    // appending to it, so move to a fresh one first.
    if (it.path === currentSessionPath) {
      messagesEl.innerHTML = "";
      await send({ type: "new_session" });
    }
    loadSessionList();
    statusLine("Deleted chat.");
  } else {
    statusLine("Delete failed: " + ((rec && rec.error) || "unknown error"));
  }
}

// Details of the chosen session, shown in the expanded panel.
function renderSessionDetail(it) {
  const d = $("session-detail");
  d.classList.remove("hidden");
  d.innerHTML = "";
  const title = document.createElement("div");
  title.className = "detail-title";
  title.textContent = it.name || it.title;
  title.title = it.title;
  d.appendChild(title);
  const rows = [["folder", sessionFolder(it.cwd) || it.cwd || "—"],
    ["messages", String(it.count)],
    ["last active", sessionAgo(it.mtime)],
    ["model", it.model || "—"]];
  for (const [k, v] of rows) {
    const row = document.createElement("div");
    row.className = "detail-row";
    const l = document.createElement("span");
    l.textContent = k;
    const r = document.createElement("span");
    r.textContent = v;
    r.title = v;
    row.appendChild(l);
    row.appendChild(r);
    d.appendChild(row);
  }
}

// Latest switch wins: a slow replay must not paint over a newer one.
let switchSeq = 0;
async function switchTo(it) {
  currentSessionPath = it.path || "";
  const seq = ++switchSeq;
  const path = it.path;
  renderSessionDetail(it);
  messagesEl.innerHTML = "";
  currentAssistant = null;
  busy = true;
  setComposer();
  setStatus("Opening chat…");
  let rec = await send({ type: "switch_session", sessionPath: path });
  // The session's folder may be gone (e.g. a wiped /tmp workspace). Recreate
  // it and retry once rather than stranding the chat behind an error.
  if (rec && rec.success === false
      && /working directory does not exist/.test(rec.error || "")) {
    const m = (rec.error || "").match(/does not exist: ([^\n]+)/);
    if (m) {
      await send({ type: "bash",
        command: "mkdir -p " + JSON.stringify(m[1].trim()),
        excludeFromContext: true });
      rec = await send({ type: "switch_session", sessionPath: path });
    }
  }
  if (seq !== switchSeq) return;   // a newer switch took over
  // Follow the session's own model when we still offer it; otherwise the
  // current (default) model stays.
  if (it.model) {
    const m = allModels.find((x) => x.provider === it.provider
      && x.id === it.model)
      || allModels.find((x) => x.id === it.model);
    if (m) {
      const rec2 = await send({ type: "set_model",
        provider: m.provider, modelId: m.id });
      if (rec2 && rec2.success) {
        setModelLabel(rec2.data || m);
        fillModelSelect(allModels);
      }
    }
  }
  if (!rec || rec.success === false) {
    statusLine((rec && rec.error) || "Could not open that chat.");
    busy = false;
    setComposer();
    return;
  }
  // Replay the conversation so the user sees the history.
  const msgs = await send({ type: "get_messages" });
  if (seq !== switchSeq) return;   // a newer switch took over
  // The topbar folder follows the session: pi's cwd changes with it.
  const cl = $("cwd-label");
  if (cl && it.cwd) {
    cl.textContent = it.cwd.split("/").filter(Boolean).pop() || it.cwd;
  }
  const list = (msgs && msgs.data && msgs.data.messages) || [];
  let ctxLastUsage = null;
  for (const m of list) {
    // One bad entry must not kill the rest of the replay.
    try {
      if (m.usage) ctxLastUsage = m.usage;
      if (m.role === "user") addUserMessage(textOf(m.content));
      else if (m.role === "assistant") {
        const t = collectText(m.content);
        if (t) addUserlessAssistant(t);
      }
    } catch (e) { debugLog2("replay: " + (e && e.message)); }
  }
  // A resumed session carries its context size: show it in the pie right
  // away instead of waiting for the next prompt.
  ctxUsedTokens = ctxLastUsage
    ? (ctxLastUsage.input || 0) + (ctxLastUsage.cacheRead || 0)
      + (ctxLastUsage.cacheWrite || 0)
    : 0;
  renderCtxPie();
  scrollDown();
  busy = false;
  setComposer();
  setStatus("");
}

function addUserlessAssistant(text) {
  // One block per assistant message: reusing the current one would collapse
  // a replayed conversation into a single overwritten bubble.
  currentAssistant = null;
  ensureAssistant();
  currentAssistant.text = text;
  renderAssistant();
}

$("sessions-open").addEventListener("click", () => {
  if (document.body.classList.contains("sessions-open")) closeSessions();
  else openSessionsPage();
});
$("sessions-close").addEventListener("click", closeSessions);

// Extensions live on a full-width page like Skills; the rail icon toggles it.
$("ext-open").addEventListener("click", () => {
  if (document.body.classList.contains("ext-open")) { closeExt(); return; }
  closeSessions();
  closeSkills();
  document.body.classList.add("ext-open");
  $("ext-page").classList.remove("hidden");
  $("ext-open").classList.add("active");
  window.picalmSend({ type: "request_extensions" });
});
function closeExt() {
  document.body.classList.remove("ext-open");
  $("ext-page").classList.add("hidden");
  $("ext-open").classList.remove("active");
}
$("ext-close").addEventListener("click", closeExt);
$("pick-folder").addEventListener("click", () => {
  window.picalmSend({ type: "pick_folder" });
});
$("cwd-wrap").addEventListener("click", () => {
  window.picalmSend({ type: "pick_folder" });
});
$("model-label").addEventListener("click", openSettings);
$("font-scale").addEventListener("input", () => {
  const pct = Number($("font-scale").value);
  $("font-scale-val").textContent = pct + "%";
  window.picalmSend({ type: "set_font_scale", pct });
});
$("new-chat").addEventListener("click", async () => {
  messagesEl.innerHTML = "";
  ctxUsedTokens = 0;
  renderCtxPie();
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

// Ask Swift for the session state (working folder, model) once pi is up,
// and make sure the model list gets pushed even if pi answered before the
// page finished loading.
(async () => {
  window.picalmSend({ type: "request_models" });
  autoGrow();
  const rec = await send({ type: "get_state" });
  if (rec && rec.success && rec.data) {
    setModelLabel(rec.data.model);
    const cl = $("cwd-label");
    if (cl && rec.data.cwd) {
      cl.textContent = rec.data.cwd.split("/").filter(Boolean).pop();
    }
  }
})();

input.focus();
// Always-visible version chip: every screenshot becomes self-describing.
(function () {
  const el = document.getElementById("ver-chip");
  if (el) el.textContent = window.PICALM_VERSION || "";
})();
