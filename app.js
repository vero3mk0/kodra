// Kodra 3: a browser-only agent workspace. No server, no accounts, no payments.
// Every piece of text is written with textContent, never innerHTML, so model
// output cannot inject markup.

const VERSION = "3.2.0";

// Provider endpoints. Anthropic has its own request shape. The others use the
// OpenAI chat shape (POST {base}/chat/completions, Bearer key, reply at
// choices[0].message.content). The model list comes from each provider's own
// models endpoint, called with the user's key. A typed model id is always allowed.
//
// corsNote: browsers only allow a page to call a provider if the provider sends
// CORS headers. Anthropic does, for requests that carry its browser header.
// The others are not verified here, and some are reported to block browser
// calls. The Android app sends requests from the phone's native network layer
// (see capacitor.config.json), which avoids this limit.
const PROVIDERS = {
  anthropic: {
    label: "Anthropic",
    kind: "anthropic",
    url: "https://api.anthropic.com/v1/messages",
    modelsUrl: "https://api.anthropic.com/v1/models",
    keyUrl: "https://platform.claude.com/docs/get-api-key",
    defaultModel: "claude-sonnet-5",
    corsNote: "",
  },
  openai: {
    label: "OpenAI",
    kind: "openai",
    base: "https://api.openai.com/v1",
    keyUrl: "https://developers.openai.com/api/docs/quickstart",
    defaultModel: "",
    corsNote: "In a browser, OpenAI may block this call (CORS). If the reply fails with a network error, use the Android app.",
  },
  gemini: {
    label: "Google Gemini",
    kind: "openai",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyUrl: "https://aistudio.google.com/docs/api-key",
    defaultModel: "",
    corsNote: "In a browser, Google may block this call (CORS). If the reply fails with a network error, use the Android app.",
  },
  mistral: {
    label: "Mistral",
    kind: "openai",
    base: "https://api.mistral.ai/v1",
    keyUrl: "https://docs.mistral.ai/getting-started/quickstart",
    defaultModel: "",
    corsNote: "In a browser, Mistral may block this call (CORS). If the reply fails with a network error, use the Android app.",
  },
  deepseek: {
    label: "DeepSeek",
    kind: "openai",
    base: "https://api.deepseek.com",
    keyUrl: "https://api-docs.deepseek.com/",
    defaultModel: "",
    corsNote: "In a browser, DeepSeek may block this call (CORS). If the reply fails with a network error, use the Android app.",
  },
};
const PROVIDER_IDS = Object.keys(PROVIDERS);

// Themes. Values mirror docs/design/ and are checked by tools/contrast.py.
const THEMES = [
  { id: "ember", label: "Ember (dark)", meta: "#0d1014" },
  { id: "paper", label: "Paper (light)", meta: "#f2f4f7" },
  { id: "ink", label: "Ink (blue dark)", meta: "#0b1022" },
];

const DEFAULT_PROJECT = {
  "README.md": "# Sample project\n\nA tiny project to try the agent on.\n",
  "src/app.js": "export function greet(name) {\n  return `Hello, ${name}`;\n}\n",
  "src/util.js": "export const sum = (a, b) => a + b;\n",
};

const MAX_CHANGES = 20;
const MAX_CHANGE_BYTES = 200000;
const MAX_CONTEXT_CHARS = 60000;
const MAX_FILE_BYTES = 300000;
const MAX_DIFF_LINES = 600;
const MAX_VERSIONS = 40;           // checkpoints kept for undo, redo and history
const MANUAL_EDIT_DELAY_MS = 900;  // typing that pauses this long becomes a version
const TOAST_MS = 2600;
const MAX_LISTED_MODELS = 500;     // cap on models kept per provider
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next"]);

const SYSTEM_PROMPT = [
  "You are a coding agent working inside a small project of text files.",
  "Reply with ONLY one JSON object, no prose around it, shaped like:",
  '{"plan": ["step", ...], "answer": "text", "changes": [{"path": "relative/path", "content": "full new file content"}]}',
  "Use relative paths only. Never write outside the project.",
  "When you change a file, return its full new content, not a patch.",
  "Follow the phase instruction in the user message.",
].join("\n");

const PHASE_INSTRUCTIONS = {
  ask: "Answer the question. changes must be []. Do not edit files.",
  plan: "Return the plan steps only. changes must be [].",
  auto: "Return a short plan and the full new content of every file you change.",
  changes: "The plan is approved. Return the full new content of every file you change, and nothing else.",
};

// Icons are drawn here so every button uses the same set.
const ICONS = {
  menu: "M4 7h16M4 12h16M4 17h10",
  plus: "M12 5v14M5 12h14",
  send: "M12 19V5M6 11l6-6 6 6",
  undo: "M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3",
  redo: "M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3",
  copy: "M9 9h10v10H9zM5 15V5h10",
  clock: "M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z",
  search: "M11 18a7 7 0 100-14 7 7 0 000 14zM21 21l-4.3-4.3",
};

const $ = (id) => document.getElementById(id);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const clone = (value) => JSON.parse(JSON.stringify(value));
const sameJSON = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const uid = () => `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

// Small DOM helper. Keys starting with "on" become event listeners.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name]);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

// localStorage can be blocked or full. Every access is guarded.
const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  },
};

function loadSettings() {
  const stored = store.get("kodra.settings", {});
  const s = {
    provider: PROVIDERS[stored.provider] ? stored.provider : "anthropic",
    keys: {},
    models: {},
  };
  for (const id of PROVIDER_IDS) {
    s.keys[id] = typeof stored.keys?.[id] === "string" ? stored.keys[id] : "";
    s.models[id] = typeof stored.models?.[id] === "string" ? stored.models[id] : PROVIDERS[id].defaultModel;
  }
  // Older builds kept one Anthropic key in "apiKey". Move it over once.
  if (typeof stored.apiKey === "string" && stored.apiKey && !s.keys.anthropic) s.keys.anthropic = stored.apiKey;
  // Cached model lists, one per provider. Only the fields the app uses are kept.
  s.lists = {};
  for (const id of PROVIDER_IDS) {
    const saved = Array.isArray(stored.lists?.[id]) ? stored.lists[id] : [];
    const items = saved
      .filter((m) => m && typeof m.id === "string" && m.id.length > 0 && m.id.length <= 200)
      .slice(0, MAX_LISTED_MODELS)
      .map((m) => ({ id: m.id, name: typeof m.name === "string" ? m.name : m.id, created: Number(m.created) || 0 }));
    if (items.length) s.lists[id] = items;
  }
  return s;
}

// ---------- state ----------

let project = store.get("kodra.project", null);
if (!project || typeof project !== "object" || Array.isArray(project)) project = { ...DEFAULT_PROJECT };
let sessions = store.get("kodra.sessions", []);
if (!Array.isArray(sessions)) sessions = [];
let settings = loadSettings();
let currentId = sessions[0] ? sessions[0].id : null;
let selected = null;
let busy = false;
let controller = null;
let dirHandle = null;        // set only when the user opened a real folder with the File System Access API
let findQuery = "";
let folderName = "";
let draft = null;            // settings edits, kept until Save
let versions = [];           // checkpoints of the project: { id, at, label, project }
let versionCursor = 0;       // the checkpoint that matches the project now
let manualTimer = null;      // pending "typed edit" checkpoint
let paletteItems = [];
let paletteIndex = 0;

const persistProject = () => store.set("kodra.project", project);
const persistSessions = () => store.set("kodra.sessions", sessions);
const persistSettings = () => store.set("kodra.settings", settings);
const currentSession = () => sessions.find((s) => s.id === currentId) || null;
const sortedPaths = () => Object.keys(project).sort();

// Which provider and model a session uses. A session keeps its own choice; a
// session without one follows the Settings default.
function configFor(s) {
  const provider = PROVIDERS[s?.provider] ? s.provider : settings.provider;
  const model = s?.model || settings.models[provider] || modelsFor(provider)[0]?.id || PROVIDERS[provider].defaultModel || "";
  return { provider, model, hasKey: Boolean(settings.keys[provider]) };
}

function setStatus(text) { $("status").textContent = text; }
function idleStatus() {
  if (busy) return;
  const cfg = configFor(currentSession());
  setStatus(cfg.hasKey ? "" : `Demo mode, no ${PROVIDERS[cfg.provider].label} key`);
}

// ---------- rendering ----------

function renderSessions() {
  $("sessionList").replaceChildren(...sessions.map((s) => {
    const count = (s.messages || []).length;
    return h("li", { class: "session-row" },
      h("button", {
        type: "button",
        class: "session-title",
        "aria-current": s.id === currentId ? "true" : null,
        onclick: () => { currentId = s.id; closeDrawer(); renderAll(); },
      }, s.title || "Untitled", h("span", { class: "session-meta" }, count ? plural(count, "message") : "No messages yet")),
      h("button", {
        type: "button",
        class: "icon-btn xs",
        title: "Duplicate session",
        "aria-label": "Duplicate session",
        onclick: () => duplicateSession(s.id),
      }, icon("copy")));
  }));
}

function renderFiles() {
  const tree = $("fileTree");
  tree.replaceChildren();
  const q = findQuery.trim().toLowerCase();
  const paths = sortedPaths().filter((p) => !q || p.toLowerCase().includes(q) || project[p].toLowerCase().includes(q));
  $("fileCount").textContent = q ? `${paths.length} of ${sortedPaths().length} files match` : `${sortedPaths().length} files${folderName ? " in " + folderName : ""}`;
  for (const path of paths) {
    const cut = path.lastIndexOf("/") + 1; // length of the folder part, slash included; 0 at the top level
    tree.append(h("li", {}, h("button", {
      type: "button",
      class: "file-btn",
      title: path,
      "aria-current": path === selected ? "true" : null,
      onclick: () => { selected = path; renderFiles(); renderEditor(); setView("editor"); },
    }, cut ? h("span", { class: "dir" }, path.slice(0, cut)) : null, h("span", { class: "name" }, path.slice(cut)))));
  }
  renderStatusBar();
}

function renderEditor() {
  const editor = $("editor");
  if (!selected || !(selected in project)) {
    $("fileName").textContent = "Select a file";
    editor.disabled = true;
    editor.value = "";
  } else {
    $("fileName").textContent = selected;
    editor.disabled = false;
    if (editor.value !== project[selected]) editor.value = project[selected];
  }
  renderGutter();
  renderEditorMeta();
}

// Line numbers down the left edge. The list is rebuilt only when the count
// changes; scrolling just moves it to match the text.
let gutterLines = -1;
function renderGutter() {
  const editor = $("editor");
  const count = editor.disabled ? 0 : editor.value.split("\n").length;
  if (count !== gutterLines) {
    gutterLines = count;
    $("gutter").textContent = Array.from({ length: count }, (_, i) => i + 1).join("\n");
  }
  syncGutter();
}

function syncGutter() {
  $("gutter").scrollTop = $("editor").scrollTop;
}

function renderEditorMeta() {
  const text = selected && selected in project ? project[selected] : null;
  $("editorMeta").textContent = text === null ? "" : `${plural(text.split("\n").length, "line")}, ${plural(text.length, "character")}`;
}

function renderHeaderPickers() {
  const s = currentSession();
  const cfg = configFor(s);
  const providerSelect = $("providerPick");
  if (providerSelect.options.length === 0) {
    for (const id of PROVIDER_IDS) providerSelect.append(h("option", { value: id }, PROVIDERS[id].label));
  }
  providerSelect.value = cfg.provider;
  $("modelPick").value = cfg.model;
  $("modelTitle").textContent = cfg.model || "Choose model";
  renderModelList(cfg);
  renderStatusBar();
}

// The model sheet: this session's provider, filtered by the search box.
function renderModelList(cfg) {
  const all = modelsFor(cfg.provider);
  const q = modelQuery.trim().toLowerCase();
  const shown = all.filter((m) => !q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
  $("modelOptions").replaceChildren(...all.map((m) => h("option", { value: m.id })));
  $("modelList").replaceChildren(...(shown.length
    ? shown.map((m) => h("li", {}, h("button", {
        type: "button",
        "aria-current": m.id === cfg.model ? "true" : null,
        onclick: () => pickModel(m.id),
      }, h("span", { class: "model-id" }, m.id), m.name !== m.id ? h("span", { class: "muted small" }, m.name) : null)))
    : [h("li", { class: "muted small pad" }, all.length ? "No model matches that search." : "No models yet. Paste a key in Settings.")]));
  $("sheetNote").textContent = modelNotes[cfg.provider]
    || (all.length ? `${all.length} models for this key. Newest first.` : "No models yet. Paste a key in Settings.");
  $("refreshSheet").disabled = !settings.keys[cfg.provider];
}

// Mobile views and the sessions drawer. The CSS applies these only on narrow screens.
function setView(view) {
  $("app").dataset.view = view;
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-pressed", String(b.dataset.view === view));
}

function closeDrawer() { $("app").classList.remove("drawer"); }

function pickModel(model) {
  $("modelPick").value = model;
  $("modelPick").dispatchEvent(new Event("change"));
  $("modelSheet").close();
}

// Shown when a session has no messages yet. The starters only fill the box; nothing is sent.
function renderEmpty() {
  const starters = [
    "Explain how this project works",
    "Add a small feature to the sample code",
    "Find a bug and propose a fix",
  ];
  return h("div", { class: "empty" },
    h("h2", {}, "Describe a change"),
    h("p", { class: "muted" }, "Kodra reads the files you choose, proposes edits, and writes only the parts you accept."),
    h("div", { class: "starters" }, starters.map((text) => h("button", {
      type: "button",
      class: "chip",
      onclick: () => { $("prompt").value = text; $("prompt").focus(); },
    }, text))));
}

function renderMessages() {
  const box = $("messages");
  box.replaceChildren();
  const s = currentSession();
  if (!s || s.messages.length === 0) {
    box.append(renderEmpty());
    return;
  }
  for (const msg of s.messages) box.append(renderMessage(s, msg));
  box.scrollTop = box.scrollHeight;
}

// A text bubble with a Copy button under it.
function withCopy(bubble, text) {
  return h("div", { class: "msg-row" }, bubble,
    h("button", { type: "button", class: "msg-copy", onclick: () => copyText(text, "message") }, "Copy"));
}

function renderMessage(s, msg) {
  if (msg.role === "user") return withCopy(h("div", { class: "msg user" }, msg.text), msg.text);
  if (msg.kind === "plan") return renderPlan(s, msg);
  if (msg.kind === "review") return renderReview(s, msg);
  if (msg.kind === "error") return h("div", { class: "msg error" }, msg.text);
  if (msg.kind === "info") return h("div", { class: "msg info" }, msg.text);
  return withCopy(h("div", { class: "msg agent" }, msg.text), msg.text);
}

function renderPlan(s, msg) {
  const steps = Array.isArray(msg.plan) && msg.plan.length ? msg.plan : null;
  const card = h("div", { class: "card" }, h("div", { class: "card-title" }, "Plan"));
  if (steps) {
    card.append(h("ul", { class: "steps" }, steps.map((step, i) => {
      const state = (msg.stepStatus && msg.stepStatus[i]) || "pending";
      return h("li", {}, h("span", { class: `dot ${state}`, "aria-hidden": "true" }), h("span", {}, step),
        h("span", { class: "muted small" }, state === "pending" ? "" : state));
    })));
  } else {
    card.append(h("div", { class: "muted" }, "No plan was returned."));
  }
  if (msg.status === "pending" && steps) {
    card.append(h("div", { class: "row end" },
      h("button", { type: "button", class: "btn ghost", onclick: () => rejectPlan(s, msg) }, "Reject"),
      h("button", { type: "button", class: "btn primary", onclick: () => approvePlan(s, msg) }, "Approve")));
  } else {
    const label = { approved: "Approved", rejected: "Rejected", pending: "Waiting for approval" }[msg.status] || "";
    if (label) card.append(h("div", { class: "muted small" }, label));
  }
  return card;
}

function renderReview(s, msg) {
  const card = h("div", { class: "card" }, h("div", { class: "card-title" }, `Proposed changes (${msg.changes.length})`));
  for (const change of msg.changes) card.append(renderEdit(msg, change));
  const outcome = msg.status === "pending" ? reviewOutcome(msg) : null;
  if (msg.status === "pending") {
    card.append(h("div", { class: "row end" },
      h("button", { type: "button", class: "btn ghost danger", onclick: () => discardReview(s, msg) }, "Discard"),
      h("button", {
        type: "button", class: "btn primary", disabled: outcome.files === 0 ? "" : null,
        onclick: () => applyReview(s, msg),
      }, `Apply ${outcome.files} file(s)`)));
  } else {
    card.append(h("div", { class: "muted small" },
      msg.status === "applied" ? `Applied ${msg.appliedCount} file(s).` : "Discarded."));
  }
  return card;
}

// One card per proposed edit, with a checkbox per hunk (a contiguous block of
// changed lines). Unchecked hunks are left as they were.
function renderEdit(msg, change) {
  const { ops, hunkCount } = diffHunks(change.before, change.content);
  numberLines(ops);
  const rejected = new Set(change.rejected || []);
  const isNew = change.before === "";
  const pending = msg.status === "pending";
  const adds = ops.filter((op) => op.t === "add").length;
  const dels = ops.filter((op) => op.t === "del").length;
  const visible = foldOps(ops);
  const box = h("div", { class: "diff" });
  let current = -1;
  for (const item of visible.slice(0, MAX_DIFF_LINES)) {
    if (item.fold) {
      box.append(h("div", { class: "line fold" }, `${plural(item.fold, "unchanged line")} hidden`));
      continue;
    }
    if (item.h >= 0 && item.h !== current) {
      current = item.h;
      const hunkId = item.h; // captured per hunk, not the loop variable
      const check = h("input", {
        type: "checkbox",
        disabled: pending ? null : "",
        onchange: (e) => {
          const set = new Set(change.rejected || []);
          if (e.target.checked) set.delete(hunkId); else set.add(hunkId);
          change.rejected = [...set];
          persistSessions();
          renderMessages();
        },
      });
      check.checked = !rejected.has(hunkId);
      box.append(h("label", { class: "hunk" }, check, `Change ${hunkId + 1} of ${hunkCount}`));
    }
    const sign = item.t === "add" ? "+" : item.t === "del" ? "-" : " ";
    box.append(h("div", { class: `line ${item.t}` },
      h("span", { class: "ln" }, item.o ?? ""),
      h("span", { class: "ln" }, item.n ?? ""),
      h("span", { class: "sign" }, sign),
      h("span", { class: "code" }, item.s)));
  }
  if (visible.length > MAX_DIFF_LINES) box.append(h("div", { class: "line fold" }, "Diff shortened here. Apply what is shown, then ask again for the rest."));
  return h("div", { class: "edit" },
    h("div", { class: "edit-head" },
      h("span", { class: "path", title: change.path }, change.path),
      h("span", { class: "stat add" }, `+${adds}`),
      h("span", { class: "stat del" }, `-${dels}`),
      isNew ? h("span", { class: "tag" }, "New file") : null),
    box);
}

// Old and new line numbers for each op. Removed lines have no new number, added lines no old one.
function numberLines(ops) {
  let oldNo = 0, newNo = 0;
  for (const op of ops) {
    if (op.t !== "add") op.o = ++oldNo;
    if (op.t !== "del") op.n = ++newNo;
  }
}

// Keeps the changed lines and CONTEXT_LINES unchanged lines around each of them.
// A longer run of unchanged lines becomes one { fold } row that says how many are hidden.
const CONTEXT_LINES = 3;
function foldOps(ops) {
  const keep = new Array(ops.length).fill(false);
  ops.forEach((op, i) => {
    if (op.t === "same") return;
    const from = Math.max(0, i - CONTEXT_LINES);
    const to = Math.min(ops.length - 1, i + CONTEXT_LINES);
    for (let k = from; k <= to; k++) keep[k] = true;
  });
  const out = [];
  let hidden = 0;
  ops.forEach((op, i) => {
    if (keep[i]) {
      if (hidden) { out.push({ fold: hidden }); hidden = 0; }
      out.push(op);
    } else {
      hidden++;
    }
  });
  if (hidden) out.push({ fold: hidden });
  return out;
}

// ---------- diff ----------

function lineDiff(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ t: "same", s: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: "del", s: a[i] }); i++; }
    else { ops.push({ t: "add", s: b[j] }); j++; }
  }
  while (i < n) ops.push({ t: "del", s: a[i++] });
  while (j < m) ops.push({ t: "add", s: b[j++] });
  return ops;
}

// Returns diff ops with a hunk id on every changed line (h = -1 for unchanged).
function diffHunks(oldText, newText) {
  const a = oldText.split("\n"), b = newText.split("\n");
  // Very large files: skip the LCS table and show a plain replace.
  const ops = a.length * b.length > 4e6
    ? [...a.map((s) => ({ t: "del", s })), ...b.map((s) => ({ t: "add", s }))]
    : lineDiff(a, b);
  let hunk = -1, prevSame = true;
  for (const op of ops) {
    if (op.t === "same") { op.h = -1; prevSame = true; }
    else { if (prevSame) hunk++; op.h = hunk; prevSame = false; }
  }
  return { ops, hunkCount: hunk + 1 };
}

// The file content after keeping accepted hunks and reverting rejected ones.
function effectiveContent(change) {
  const rejected = new Set(change.rejected || []);
  const { ops } = diffHunks(change.before, change.content);
  const lines = [];
  for (const op of ops) {
    if (op.t === "same") lines.push(op.s);
    else if (op.t === "add" && !rejected.has(op.h)) lines.push(op.s);
    else if (op.t === "del" && rejected.has(op.h)) lines.push(op.s);
  }
  return lines.join("\n");
}

function reviewOutcome(msg) {
  let files = 0;
  for (const c of msg.changes) if (effectiveContent(c) !== c.before) files++;
  return { files };
}

// ---------- session actions ----------

function newSession() {
  const s = {
    id: uid(),
    title: "New session", created: Date.now(),
    provider: settings.provider, model: settings.models[settings.provider] || "", messages: [],
  };
  sessions.unshift(s);
  currentId = s.id;
  persistSessions();
  renderAll();
  return s;
}

// Copies a whole session, messages included, and makes the copy current.
function duplicateSession(id) {
  const src = sessions.find((s) => s.id === id);
  if (!src) return;
  const copy = clone(src);
  copy.id = uid();
  copy.title = `Copy of ${src.title || "Untitled"}`.slice(0, 60);
  copy.created = Date.now();
  sessions.unshift(copy);
  currentId = copy.id;
  persistSessions();
  closeDrawer();
  renderAll();
  toast("Session duplicated");
}

function pushMessage(s, msg) {
  s.messages.push(msg);
  persistSessions();
  renderMessages();
}

// Accept only relative, plain paths and bounded content. Anything else is dropped.
function validateChanges(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const c of list.slice(0, MAX_CHANGES)) {
    if (!c || typeof c.path !== "string" || typeof c.content !== "string") continue;
    const path = c.path.trim();
    if (!path || path.startsWith("/") || path.includes("..") || path.includes("\\")) continue;
    if (c.content.length > MAX_CHANGE_BYTES) continue;
    out.push({ path, content: c.content, before: path in project ? project[path] : "", rejected: [] });
  }
  return out;
}

function addReview(s, changes) {
  const clean = validateChanges(changes);
  if (clean.length === 0) {
    pushMessage(s, { role: "agent", kind: "info", text: "No file changes were proposed." });
    return;
  }
  pushMessage(s, { role: "agent", kind: "review", status: "pending", changes: clean });
}

function errorText(err) {
  return err.name === "AbortError" ? "Stopped." : `Error: ${err.message}`;
}

async function send() {
  const text = $("prompt").value.trim();
  if (!text || busy) return;
  const s = currentSession() || newSession();
  if (s.messages.length === 0) s.title = text.slice(0, 40);
  $("prompt").value = "";
  const mode = $("mode").value;
  const cfg = configFor(s);
  pushMessage(s, { role: "user", text, mode });
  setBusy(true, "Working...");
  try {
    if (mode === "ask") {
      const r = await callAgent({ phase: "ask", task: text, cfg });
      pushMessage(s, { role: "agent", text: r.answer || "(no answer)" });
    } else if (mode === "plan") {
      const r = await callAgent({ phase: "plan", task: text, cfg });
      pushMessage(s, { role: "agent", kind: "plan", task: text, plan: r.plan, status: "pending" });
    } else {
      const r = await callAgent({ phase: "auto", task: text, cfg });
      pushMessage(s, { role: "agent", kind: "plan", task: text, plan: r.plan, status: "approved", stepStatus: r.plan.map(() => "done") });
      addReview(s, r.changes);
    }
  } catch (err) {
    pushMessage(s, { role: "agent", kind: "error", text: errorText(err) });
  } finally {
    setBusy(false);
  }
}

async function approvePlan(s, msg) {
  msg.status = "approved";
  msg.stepStatus = msg.plan.map(() => "running");
  persistSessions();
  setBusy(true, "Writing changes...");
  renderMessages();
  try {
    const r = await callAgent({ phase: "changes", task: msg.task, plan: msg.plan, cfg: configFor(s) });
    msg.stepStatus = msg.plan.map(() => "done");
    persistSessions();
    addReview(s, r.changes);
  } catch (err) {
    msg.stepStatus = msg.plan.map(() => "failed");
    persistSessions();
    pushMessage(s, { role: "agent", kind: "error", text: errorText(err) });
  } finally {
    setBusy(false);
  }
}

function rejectPlan(s, msg) {
  msg.status = "rejected";
  pushMessage(s, { role: "agent", kind: "info", text: "Plan rejected. Nothing was changed." });
}

// Writes the accepted hunks. The "before" side was captured when the review
// was created. If the file changed since then, nothing is written.
async function applyReview(s, msg) {
  flushManualEdit();
  const changed = msg.changes.filter((c) => effectiveContent(c) !== c.before);
  const conflicts = changed.filter((c) => (c.path in project) && project[c.path] !== c.before);
  if (conflicts.length) {
    pushMessage(s, { role: "agent", kind: "error", text: `These files changed after the review was made, so nothing was applied: ${conflicts.map((c) => c.path).join(", ")}. Discard this review and ask again.` });
    return;
  }
  let count = 0;
  try {
    for (const change of changed) {
      const content = effectiveContent(change);
      await writeToDisk(change.path, content);
      project[change.path] = content;
      count++;
    }
  } catch (err) {
    pushMessage(s, { role: "agent", kind: "error", text: `Could not write to the folder: ${err.message}` });
  }
  msg.status = "applied";
  msg.appliedCount = count;
  persistProject();
  persistSessions();
  if (count > 0) checkpoint(`Applied: ${shortList(changed.slice(0, count).map((c) => c.path))}`);
  renderFiles();
  renderEditor();
  updateHistoryButtons();
  pushMessage(s, { role: "agent", kind: "info", text: `Applied ${count} file(s).${dirHandle ? " Written to the folder on disk." : " Kept in this browser only."}` });
  if (count > 0) toast(`Applied ${count} file(s). Undo with Ctrl+Z`);
}

function shortList(paths) {
  const text = paths.join(", ");
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function discardReview(s, msg) {
  msg.status = "discarded";
  pushMessage(s, { role: "agent", kind: "info", text: "Changes discarded." });
}

// ---------- history: undo, redo and versions ----------

// Every change to the project is a checkpoint: an applied review, a pause in
// typing, or the start of a session. Undo and redo move the cursor through
// them. Restoring a version does not erase anything; it moves the cursor.

function makeVersion(label, snapshot) {
  return { id: uid(), at: Date.now(), label, project: clone(snapshot) };
}

function isVersion(v) {
  return Boolean(v) && typeof v.label === "string" && typeof v.at === "number"
    && Boolean(v.project) && typeof v.project === "object" && !Array.isArray(v.project);
}

function loadHistory() {
  const saved = store.get("kodra.versions", null);
  const items = Array.isArray(saved?.items) ? saved.items.filter(isVersion) : [];
  if (items.length === 0) {
    versions = [makeVersion("Start", project)];
    versionCursor = 0;
  } else {
    versions = items;
    versionCursor = Number.isInteger(saved.cursor)
      ? Math.min(Math.max(saved.cursor, 0), items.length - 1)
      : items.length - 1;
  }
  // A project that changed while history was not saved becomes a checkpoint of its own.
  checkpoint("Continued from last visit");
}

// Storage is small. When a folder is large, drop the oldest checkpoints until it fits.
function persistVersions() {
  while (!store.set("kodra.versions", { cursor: versionCursor, items: versions })
    && versions.length > 1 && versionCursor > 0) {
    versions.shift();
    versionCursor--;
  }
}

function checkpoint(label) {
  if (sameJSON(versions[versionCursor].project, project)) return false;
  versions = versions.slice(0, versionCursor + 1);
  versions.push(makeVersion(label, project));
  if (versions.length > MAX_VERSIONS) versions = versions.slice(versions.length - MAX_VERSIONS);
  versionCursor = versions.length - 1;
  persistVersions();
  updateHistoryButtons();
  return true;
}

// A new project (opened folder or sample) starts its own history.
function resetVersions(label) {
  if (manualTimer) { clearTimeout(manualTimer); manualTimer = null; }
  versions = [makeVersion(label, project)];
  versionCursor = 0;
  persistVersions();
  updateHistoryButtons();
}

// Turns a pending typed edit into a checkpoint right away.
function flushManualEdit() {
  if (manualTimer) { clearTimeout(manualTimer); manualTimer = null; }
  checkpoint(`Edited ${selected || "file"}`);
}

async function moveHistory(delta) {
  flushManualEdit();
  const target = versionCursor + delta;
  if (target < 0 || target >= versions.length) {
    toast(delta < 0 ? "Nothing to undo" : "Nothing to redo", "error");
    return;
  }
  await goToVersion(target, delta < 0 ? "Back to" : "Forward to");
}

async function goToVersion(index, verb = "Restored") {
  if (index < 0 || index >= versions.length || index === versionCursor) return;
  const next = clone(versions[index].project);
  try {
    await syncToDisk(project, next);
  } catch (err) {
    toast(`Could not write to the folder: ${err.message}`, "error");
    return;
  }
  versionCursor = index;
  project = next;
  if (!(selected in project)) selected = sortedPaths()[0] || null;
  persistProject();
  persistVersions();
  renderAll();
  toast(`${verb}: ${versions[index].label}`);
}

// Writes back every file whose content differs. Files the agent created are not removed.
async function syncToDisk(prev, next) {
  if (!dirHandle) return;
  for (const path of Object.keys(next)) {
    if (prev[path] !== next[path]) await writeToDisk(path, next[path]);
  }
}

function timeText(at) {
  return new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function renderVersions() {
  const rows = versions.map((v, i) => ({ v, i })).reverse();
  $("versionList").replaceChildren(...rows.map(({ v, i }) => h("li", { class: i === versionCursor ? "version current" : "version" },
    h("div", {},
      h("div", { class: "version-label" }, v.label),
      h("div", { class: "muted small" }, `${timeText(v.at)}${i === versionCursor ? ", current" : ""}`)),
    i === versionCursor
      ? h("span", { class: "tag" }, "Now")
      : h("button", {
          type: "button",
          class: "btn small-btn",
          onclick: () => { $("historyDialog").close(); goToVersion(i, "Restored"); },
        }, "Restore"))));
}

function openHistory() {
  flushManualEdit();
  renderVersions();
  $("historyDialog").showModal();
}

function updateHistoryButtons() {
  $("undoBtn").disabled = versionCursor <= 0 && !manualTimer;
  $("redoBtn").disabled = versionCursor >= versions.length - 1;
  $("historyBtn").title = `History (${versions.length} versions)`;
  renderStatusBar();
}

// The bottom bar on wide screens: provider, model, and the file and version counts.
function renderStatusBar() {
  const cfg = configFor(currentSession());
  $("sbProvider").textContent = PROVIDERS[cfg.provider].label;
  $("sbModel").textContent = cfg.model || "No model chosen";
  $("sbFiles").textContent = plural(sortedPaths().length, "file");
  $("sbVersions").textContent = plural(versions.length, "version");
  $("sbVersion").textContent = `Kodra ${VERSION}`;
}

// ---------- copy and notices ----------

async function copyText(text, what = "text") {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Older WebViews and some file pages refuse the async clipboard. Fall back to a hidden box.
    const area = h("textarea", { "aria-hidden": "true" });
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    if (!ok) { toast("Could not copy here", "error"); return; }
  }
  toast(`Copied ${what}`);
}

function copyCurrentFile() {
  if (!selected || !(selected in project)) { toast("Select a file first", "error"); return; }
  copyText(project[selected], selected);
}

function toast(message, kind = "ok") {
  const box = $("toasts");
  const el = h("div", { class: `toast ${kind}`, role: "status" }, message);
  box.append(el);
  while (box.children.length > 3) box.firstElementChild.remove();
  setTimeout(() => el.remove(), TOAST_MS);
}

// ---------- folder access ----------

async function readDirectory(dir, prefix = "", out = {}) {
  for await (const [name, entry] of dir.entries()) {
    const path = prefix + name;
    if (entry.kind === "directory") {
      if (SKIP_DIRS.has(name)) continue;
      await readDirectory(entry, path + "/", out);
    } else {
      const file = await entry.getFile();
      if (file.size > MAX_FILE_BYTES) continue;
      const text = await file.text();
      if (text.includes("\u0000")) continue; // binary
      out[path] = text;
    }
  }
  return out;
}

async function readFileList(files) {
  const out = {};
  for (const f of files) {
    // With a folder picker the first segment is the folder itself; without it, use the file name.
    const inside = f.webkitRelativePath ? f.webkitRelativePath.split("/").slice(1) : [f.name];
    if (inside.some((p, i) => i < inside.length - 1 && SKIP_DIRS.has(p))) continue;
    if (f.size > MAX_FILE_BYTES) continue;
    const text = await f.text();
    if (text.includes("\u0000")) continue;
    out[inside.join("/")] = text;
  }
  return out;
}

async function openFolder() {
  if (busy) return;
  try {
    if (window.showDirectoryPicker) {
      const handle = await window.showDirectoryPicker({ mode: "readwrite" });
      const files = await readDirectory(handle);
      dirHandle = handle;
      folderName = handle.name;
      loadProject(files, `Opened ${handle.name}. Accepted changes are written to the folder.`);
    } else {
      $("folderInput").click();
    }
  } catch (err) {
    if (err.name !== "AbortError") setStatus(`Could not open the folder: ${err.message}`);
  }
}

function loadProject(files, message) {
  if (Object.keys(files).length === 0) {
    setStatus("No readable text files in that folder.");
    return;
  }
  project = files;
  selected = sortedPaths()[0] || null;
  if (!dirHandle) folderName = "";
  resetVersions(folderName ? `Opened ${folderName}` : "Opened files");
  if (!store.set("kodra.project", project)) setStatus("This folder is too large to keep in browser storage. It works for this session only.");
  else setStatus(message);
  renderFiles();
  renderEditor();
  updateHistoryButtons();
}

async function writeToDisk(path, content) {
  if (!dirHandle) return;
  const parts = path.split("/");
  const name = parts.pop();
  let dir = dirHandle;
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
  const file = await dir.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  await writable.write(content);
  await writable.close();
}

// ---------- model lists ----------

// The list comes from each provider's own models endpoint, called with the
// user's key. It is cached in settings, so the picker still works offline.
// Refresh asks again. A typed model id is always allowed.
const listRequests = {};  // provider -> key of the newest request; older replies are ignored
const modelNotes = {};    // provider -> status line shown in Settings and the model sheet
let modelQuery = "";      // the model sheet's search box

function modelsFor(providerId) {
  return settings.lists[providerId] || [];
}

// Ids arrive in different shapes ("gpt-4o", "models/gemini-2.0-flash"). Keep one
// clean id per model, newest first, then by id.
function normalizeModels(items) {
  const byId = new Map();
  for (const m of items) {
    const raw = typeof m === "string" ? m : (m?.id ?? m?.name ?? "");
    const id = String(raw).trim().replace(/^models\//, "");
    if (!id || id.length > 200 || byId.has(id)) continue;
    const name = typeof m?.display_name === "string" && m.display_name.trim()
      ? m.display_name.trim().slice(0, 120)
      : id;
    const created = Date.parse(m?.created_at) || Number(m?.created) * 1000 || 0;
    byId.set(id, { id, name, created });
  }
  return [...byId.values()]
    .sort((a, b) => (b.created - a.created) || a.id.localeCompare(b.id))
    .slice(0, MAX_LISTED_MODELS);
}

async function providerFailure(label, res) {
  const detail = (await res.text().catch(() => "")).slice(0, 160);
  return new Error(`${label} answered ${res.status}${detail ? `: ${detail}` : "."}`);
}

// Returns the raw items from the provider's models endpoint.
async function fetchModelItems(providerId, key) {
  const p = PROVIDERS[providerId];
  if (p.kind === "anthropic") {
    // Pages of up to 1000, newest first. Five pages is more than any account needs.
    const items = [];
    let after = "";
    for (let page = 0; page < 5; page++) {
      const url = `${p.modelsUrl}?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ""}`;
      const res = await fetch(url, {
        headers: {
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        },
      });
      if (!res.ok) throw await providerFailure(p.label, res);
      const data = await res.json();
      if (Array.isArray(data.data)) items.push(...data.data);
      if (!data.has_more || !data.last_id) break;
      after = data.last_id;
    }
    return items;
  }
  const res = await fetch(`${p.base}/models`, { headers: { authorization: `Bearer ${key}` } });
  if (!res.ok) throw await providerFailure(p.label, res);
  const data = await res.json();
  // Most providers wrap the list as { data }; some return a bare array.
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.data)) return data.data;
  return Array.isArray(data?.models) ? data.models : [];
}

// Loads the list for one provider. A failed load keeps the last good list.
async function refreshModels(providerId, key = settings.keys[providerId] || "") {
  const p = PROVIDERS[providerId];
  listRequests[providerId] = key;
  if (!key) {
    delete settings.lists[providerId];
    modelNotes[providerId] = "Paste a key to load this provider's models.";
    persistSettings();
    renderModelControls();
    return;
  }
  modelNotes[providerId] = "Loading models...";
  renderModelControls();
  try {
    const items = normalizeModels(await fetchModelItems(providerId, key));
    if (listRequests[providerId] !== key) return; // a newer request has started
    if (items.length) settings.lists[providerId] = items;
    else delete settings.lists[providerId];
    modelNotes[providerId] = items.length
      ? `${items.length} models for this key. Newest first.`
      : "This key has no models from the provider.";
    persistSettings();
  } catch (err) {
    if (listRequests[providerId] !== key) return;
    const reason = err instanceof TypeError
      ? `The browser could not reach ${p.label} (network or CORS). Use the Android app, or type a model id.`
      : err.message;
    modelNotes[providerId] = `Could not load models. ${reason}`;
  }
  renderModelControls();
}

// After an update, a saved key may have no list yet. Load those in the background.
function loadMissingLists() {
  for (const id of PROVIDER_IDS) {
    if (settings.keys[id] && !settings.lists[id]) refreshModels(id, settings.keys[id]);
  }
}

function renderModelControls() {
  renderHeaderPickers();
  if ($("settings").open) renderDefaultModel($("settingsProvider").value);
}

// Settings: the default model is chosen from the loaded list. A typed id wins over it.
function renderDefaultModel(id) {
  const list = modelsFor(id);
  const saved = draft?.models[id] || "";
  const inList = list.some((m) => m.id === saved);
  const options = list.map((m) => h("option", { value: m.id }, m.name !== m.id ? `${m.id} (${m.name})` : m.id));
  if (options.length === 0) options.push(h("option", { value: "" }, "No models yet"));
  $("defaultModel").replaceChildren(...options);
  $("defaultModel").value = inList ? saved : (list[0]?.id ?? "");
  $("modelOther").value = saved && !inList ? saved : "";
  $("modelsNote").textContent = modelNotes[id]
    || (list.length ? `${list.length} models for this key.` : "Paste a key to load its models, or type an id below.");
}

function readDefaultModel() {
  return $("modelOther").value.trim() || $("defaultModel").value.trim();
}

// ---------- model calls ----------

function setBusy(value, message = "") {
  busy = value;
  if (value) controller = new AbortController();
  $("sendBtn").disabled = value;
  $("stopBtn").disabled = !value;
  $("status").classList.toggle("busy", value);
  if (value) setStatus(message); else idleStatus();
}

// Picks the files most related to the task. Keeps the README, then the files
// whose names or contents match the task's words, until the budget is full.
function contextFor(task) {
  const words = [...new Set((task.toLowerCase().match(/[a-z0-9_]{3,}/g) || []))];
  const scored = sortedPaths().map((p) => {
    const body = project[p].toLowerCase();
    let score = p === "README.md" ? 1000 : 0;
    for (const w of words) {
      if (p.toLowerCase().includes(w)) score += 3;
      const hits = body.split(w).length - 1;
      score += Math.min(hits, 5);
    }
    return { p, score };
  }).sort((a, b) => b.score - a.score || a.p.localeCompare(b.p));
  const parts = [];
  let used = 0, skipped = 0;
  for (const { p } of scored) {
    const block = `--- ${p}\n${project[p]}\n`;
    if (used + block.length > MAX_CONTEXT_CHARS) { skipped++; continue; }
    parts.push(block);
    used += block.length;
  }
  const note = skipped ? `\n(${skipped} less related file(s) were left out to fit the context.)` : "";
  return parts.join("\n") + note;
}

async function callAgent({ phase, task, plan, cfg }) {
  if (!cfg.hasKey) return demoAgent(phase, task, plan);
  if (!cfg.model) throw new Error(`Set a model id for ${PROVIDERS[cfg.provider].label} (header or Settings).`);
  const user = [
    `Phase: ${phase}. ${PHASE_INSTRUCTIONS[phase]}`,
    plan ? `Approved plan:\n${plan.map((step, i) => `${i + 1}. ${step}`).join("\n")}` : "",
    `Task:\n${task}`,
    `Project files:\n${contextFor(task)}`,
  ].filter(Boolean).join("\n\n");
  const text = await callModel(cfg.provider, cfg.model, SYSTEM_PROMPT, user);
  return parseAgentJSON(text);
}

// One place that knows each provider's request and reply shape.
async function callModel(providerId, model, system, user) {
  const p = PROVIDERS[providerId];
  const key = settings.keys[providerId];
  let res;
  if (p.kind === "anthropic") {
    res = await fetch(p.url, {
      method: "POST",
      signal: controller?.signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model,
        max_tokens: 8000,
        system,
        messages: [{ role: "user", content: user }],
      }),
    });
  } else {
    res = await fetch(`${p.base}/chat/completions`, {
      method: "POST",
      signal: controller?.signal,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
  }
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 200);
    throw new Error(`${p.label} request failed (${res.status}). ${detail}`);
  }
  const data = await res.json();
  if (p.kind === "anthropic") {
    return (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  }
  const content = data?.choices?.[0]?.message?.content;
  if (Array.isArray(content)) return content.map((part) => part?.text || "").join("");
  return typeof content === "string" ? content : "";
}

// Model output is untrusted. Bad JSON falls back to showing the raw text.
function parseAgentJSON(text) {
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  const fallback = { plan: [], answer: text.trim(), changes: [] };
  if (start < 0 || end <= start) return fallback;
  try {
    const o = JSON.parse(text.slice(start, end + 1));
    return {
      plan: Array.isArray(o.plan) ? o.plan.map(String).slice(0, 20) : [],
      answer: typeof o.answer === "string" ? o.answer : "",
      changes: Array.isArray(o.changes) ? o.changes : [],
    };
  } catch {
    return fallback;
  }
}

// Offline stand-in so the whole review flow works with no key.
async function demoAgent(phase, task, plan) {
  await new Promise((resolve) => setTimeout(resolve, 300));
  const steps = ["Read the request", "Add a note to README.md"];
  if (phase === "ask") {
    return { plan: [], answer: `Demo mode. Your question: "${task}". Add an API key in Settings to get real answers.`, changes: [] };
  }
  if (phase === "plan") return { plan: steps, answer: "", changes: [] };
  const note = `\n- ${task.replace(/\s+/g, " ").slice(0, 120)}\n`;
  return {
    plan: phase === "changes" ? plan : steps,
    answer: "",
    changes: [{ path: "README.md", content: (project["README.md"] ?? "") + note }],
  };
}

// ---------- settings ----------

// Settings edits are a draft until Save, so Cancel leaves everything as it was.
function openSettings() {
  draft = { provider: settings.provider, keys: { ...settings.keys }, models: { ...settings.models } };
  $("settingsProvider").replaceChildren(...PROVIDER_IDS.map((id) => h("option", { value: id }, PROVIDERS[id].label)));
  $("settingsProvider").value = draft.provider;
  $("settingsProvider").dataset.current = draft.provider;
  showProviderFields(draft.provider);
  $("settings").showModal();
}

function showProviderFields(id) {
  const p = PROVIDERS[id];
  $("apiKey").value = draft.keys[id] || "";
  $("keyLink").href = p.keyUrl;
  $("keyLink").textContent = p.label + " key page";
  $("corsNote").textContent = p.corsNote || "";
  renderDefaultModel(id);
}

// Keep what was typed for the provider being left, then show the new one.
function switchSettingsProvider(newId) {
  const old = $("settingsProvider").dataset.current || draft.provider;
  draft.keys[old] = $("apiKey").value.trim();
  draft.models[old] = readDefaultModel();
  $("settingsProvider").dataset.current = newId;
  showProviderFields(newId);
}

// ---------- themes ----------

function applyTheme(id) {
  const theme = THEMES.find((t) => t.id === id) || THEMES[0];
  document.documentElement.dataset.theme = theme.id;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme.meta);
  $("themePick").value = theme.id;
  return theme;
}

function setTheme(id) {
  const theme = applyTheme(id);
  store.set("kodra.theme", theme.id);
  toast(`Theme: ${theme.label}`);
}

function setMode(mode) {
  $("mode").value = mode;
  toast(`Mode: ${mode[0].toUpperCase()}${mode.slice(1)}`);
}

// ---------- command palette ----------

function paletteCommands() {
  const s = currentSession();
  const commands = [
    { label: "New session", run: () => newSession() },
    { label: "Duplicate this session", run: () => duplicateSession(s.id), enabled: Boolean(s) },
    { label: "Undo", hint: "Ctrl+Z", run: () => moveHistory(-1), enabled: versionCursor > 0 || Boolean(manualTimer) },
    { label: "Redo", hint: "Ctrl+Shift+Z", run: () => moveHistory(1), enabled: versionCursor < versions.length - 1 },
    { label: "Show history", run: openHistory },
    { label: "Copy current file", run: copyCurrentFile, enabled: Boolean(selected) },
    { label: "Find in files", run: () => { setView("files"); $("find").focus(); } },
    { label: "Open a project folder", run: openFolder },
    { label: "Choose model", run: () => $("modelSheet").showModal() },
    { label: "Refresh model list", run: () => refreshModels(configFor(s).provider) },
    { label: "Mode: Plan", run: () => setMode("plan") },
    { label: "Mode: Ask", run: () => setMode("ask") },
    { label: "Mode: Auto", run: () => setMode("auto") },
    ...THEMES.map((t) => ({ label: `Theme: ${t.label}`, run: () => setTheme(t.id) })),
    { label: "Settings", run: () => { closeDrawer(); openSettings(); } },
    ...sessions.slice(0, 25).map((x) => ({
      label: `Open session: ${x.title || "Untitled"}`,
      run: () => { currentId = x.id; renderAll(); },
    })),
  ];
  return commands.filter((c) => c.enabled !== false);
}

function openPalette() {
  $("paletteInput").value = "";
  paletteIndex = 0;
  renderPalette();
  $("palette").showModal();
  $("paletteInput").focus();
}

function renderPalette() {
  const words = $("paletteInput").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  paletteItems = paletteCommands().filter((c) => words.every((w) => c.label.toLowerCase().includes(w)));
  paletteIndex = Math.min(paletteIndex, Math.max(paletteItems.length - 1, 0));
  $("paletteList").replaceChildren(...(paletteItems.length
    ? paletteItems.map((c, i) => h("li", {}, h("button", {
        type: "button",
        role: "option",
        "aria-selected": i === paletteIndex ? "true" : "false",
        onclick: () => runPalette(i),
      }, h("span", {}, c.label), c.hint ? h("kbd", {}, c.hint) : null)))
    : [h("li", { class: "muted small pad" }, "No command matches.")]));
  $("paletteList").querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function runPalette(i) {
  const cmd = paletteItems[i];
  if (!cmd) return;
  $("palette").close();
  cmd.run();
}

// ---------- wiring ----------

function renderAll() {
  renderSessions();
  renderMessages();
  renderFiles();
  renderEditor();
  renderHeaderPickers();
  updateHistoryButtons();
  idleStatus();
}

function isTyping(target) {
  return target instanceof Element && target.matches("textarea, input, select, [contenteditable]");
}

$("newSession").addEventListener("click", () => { closeDrawer(); newSession(); });
$("composer").addEventListener("submit", (e) => { e.preventDefault(); send(); });
$("prompt").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});
$("stopBtn").addEventListener("click", () => controller?.abort());
$("editor").addEventListener("input", (e) => {
  if (!selected || !(selected in project)) return;
  project[selected] = e.target.value;
  persistProject();
  renderGutter();
  renderEditorMeta();
  // A pause in typing becomes one checkpoint, so undo steps back over whole edits.
  if (manualTimer) clearTimeout(manualTimer);
  manualTimer = setTimeout(() => {
    manualTimer = null;
    checkpoint(`Edited ${selected || "file"}`);
  }, MANUAL_EDIT_DELAY_MS);
  updateHistoryButtons();
});
$("editor").addEventListener("scroll", syncGutter);
$("find").addEventListener("input", (e) => { findQuery = e.target.value; renderFiles(); });
$("openFolder").addEventListener("click", openFolder);
$("attachBtn").addEventListener("click", openFolder);
$("folderInput").addEventListener("change", async (e) => {
  const files = await readFileList([...e.target.files]);
  folderName = "";
  dirHandle = null;
  loadProject(files, "Opened folder. Changes stay in this browser; this browser cannot write to disk.");
});

// Header: a session keeps its own provider and model. Without a session the
// choice becomes the Settings default.
$("providerPick").addEventListener("change", (e) => {
  const id = e.target.value;
  const s = currentSession();
  if (s) { s.provider = id; s.model = settings.models[id] || modelsFor(id)[0]?.id || PROVIDERS[id].defaultModel || ""; persistSessions(); }
  else { settings.provider = id; persistSettings(); }
  renderAll();
});
$("modelPick").addEventListener("change", (e) => {
  const model = e.target.value.trim();
  const s = currentSession();
  if (s) { s.model = model; persistSessions(); }
  else { settings.models[settings.provider] = model; persistSettings(); }
  renderAll();
});

$("settingsBtn").addEventListener("click", () => { closeDrawer(); openSettings(); });
$("menuBtn").addEventListener("click", () => $("app").classList.toggle("drawer"));
$("scrim").addEventListener("click", closeDrawer);
$("modelTitle").addEventListener("click", () => $("modelSheet").showModal());
$("historyBtn").addEventListener("click", openHistory);
$("paletteBtn").addEventListener("click", openPalette);
$("undoBtn").addEventListener("click", () => moveHistory(-1));
$("redoBtn").addEventListener("click", () => moveHistory(1));
$("copyFileBtn").addEventListener("click", copyCurrentFile);
for (const b of document.querySelectorAll("[data-close]")) b.addEventListener("click", () => $(b.dataset.close).close());
for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => setView(b.dataset.view));
$("themePick").addEventListener("change", (e) => setTheme(e.target.value));
$("settingsProvider").addEventListener("change", (e) => switchSettingsProvider(e.target.value));
// Pasting or changing a key loads that provider's models straight away.
$("apiKey").addEventListener("change", () => {
  const id = $("settingsProvider").value;
  draft.keys[id] = $("apiKey").value.trim();
  refreshModels(id, draft.keys[id]);
});
$("refreshSettingsModels").addEventListener("click", () => {
  const id = $("settingsProvider").value;
  draft.keys[id] = $("apiKey").value.trim();
  refreshModels(id, draft.keys[id]);
});
$("refreshSheet").addEventListener("click", () => refreshModels(configFor(currentSession()).provider));
$("modelSearch").addEventListener("input", (e) => { modelQuery = e.target.value; renderModelControls(); });
$("saveSettings").addEventListener("click", () => {
  const current = $("settingsProvider").value;
  draft.keys[current] = $("apiKey").value.trim();
  draft.models[current] = readDefaultModel();
  settings = { ...settings, provider: current, keys: draft.keys, models: draft.models };
  persistSettings();
  // A key that has not been loaded yet is loaded now (the change event may not have fired).
  if (draft.keys[current] && listRequests[current] !== draft.keys[current]) refreshModels(current, draft.keys[current]);
  renderAll();
  toast("Settings saved");
});

$("paletteInput").addEventListener("input", () => { paletteIndex = 0; renderPalette(); });
$("paletteInput").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const n = paletteItems.length;
    if (!n) return;
    paletteIndex = (paletteIndex + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
    renderPalette();
  } else if (e.key === "Enter") {
    e.preventDefault();
    runPalette(paletteIndex);
  }
});

// Keyboard: Ctrl/Cmd+K opens the palette. Ctrl+Z and Ctrl+Shift+Z (or Ctrl+Y)
// move through history, except while typing in a box, which keeps its own undo.
document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === "k") { e.preventDefault(); openPalette(); return; }
  if (e.key === "Escape") { closeDrawer(); return; }
  if (!mod || isTyping(e.target)) return;
  if (key === "z" && !e.shiftKey) { e.preventDefault(); moveHistory(-1); }
  else if ((key === "z" && e.shiftKey) || key === "y") { e.preventDefault(); moveHistory(1); }
});

// Startup. Icons, themes and history are set up before the first render.
for (const [id, name] of [["menuBtn", "menu"], ["attachBtn", "plus"], ["sendBtn", "send"], ["undoBtn", "undo"],
  ["redoBtn", "redo"], ["historyBtn", "clock"], ["paletteBtn", "search"], ["copyFileBtn", null]]) {
  if (name) $(id).append(icon(name));
}
$("themePick").replaceChildren(...THEMES.map((t) => h("option", { value: t.id }, t.label)));
$("aboutLine").textContent = `Kodra ${VERSION}. Free, no account, no server of ours.`;
applyTheme(store.get("kodra.theme", "ember"));
loadHistory();
selected = sortedPaths()[0] || null;
renderAll();
loadMissingLists();
