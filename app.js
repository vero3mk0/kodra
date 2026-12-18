// Kodra: a browser-only agent workspace. No server, no accounts, no payments.
// Every piece of text is written with textContent, never innerHTML, so model
// output cannot inject markup.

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

const $ = (id) => document.getElementById(id);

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

let project = store.get("kodra.project", null);
if (!project || typeof project !== "object" || Array.isArray(project)) project = { ...DEFAULT_PROJECT };
let sessions = store.get("kodra.sessions", []);
if (!Array.isArray(sessions)) sessions = [];
let settings = { apiKey: "", model: "claude-sonnet-5", ...store.get("kodra.settings", {}) };
let currentId = sessions[0] ? sessions[0].id : null;
let selected = null;
let busy = false;
let controller = null;
let dirHandle = null;       // set only when the user opened a real folder with the File System Access API
let findQuery = "";
let folderName = "";

const persistProject = () => store.set("kodra.project", project);
const persistSessions = () => store.set("kodra.sessions", sessions);
const persistSettings = () => store.set("kodra.settings", settings);
const currentSession = () => sessions.find((s) => s.id === currentId) || null;
const sortedPaths = () => Object.keys(project).sort();

function setStatus(text) { $("status").textContent = text; }
function idleStatus() {
  if (busy) return;
  setStatus(settings.apiKey ? "" : "Demo mode (no key)");
}

// ---------- rendering ----------

function renderSessions() {
  const list = $("sessionList");
  list.replaceChildren();
  for (const s of sessions) {
    list.append(h("li", {}, h("button", {
      type: "button",
      "aria-current": s.id === currentId ? "true" : null,
      onclick: () => { currentId = s.id; renderAll(); },
    }, s.title || "Untitled")));
  }
}

function renderFiles() {
  const tree = $("fileTree");
  tree.replaceChildren();
  const q = findQuery.trim().toLowerCase();
  const paths = sortedPaths().filter((p) => !q || p.toLowerCase().includes(q) || project[p].toLowerCase().includes(q));
  $("fileCount").textContent = q ? `${paths.length} of ${sortedPaths().length} files match` : `${sortedPaths().length} files${folderName ? " in " + folderName : ""}`;
  for (const path of paths) {
    tree.append(h("li", {}, h("button", {
      type: "button",
      class: "mono",
      "aria-current": path === selected ? "true" : null,
      onclick: () => { selected = path; renderFiles(); renderEditor(); },
    }, path)));
  }
}

function renderEditor() {
  const editor = $("editor");
  if (!selected || !(selected in project)) {
    $("fileName").textContent = "Select a file";
    editor.disabled = true;
    editor.value = "";
    return;
  }
  $("fileName").textContent = selected;
  editor.disabled = false;
  if (editor.value !== project[selected]) editor.value = project[selected];
}

function renderMessages() {
  const box = $("messages");
  box.replaceChildren();
  const s = currentSession();
  if (!s) {
    box.append(h("div", { class: "msg info" }, "Start a new session to give the agent a task."));
    return;
  }
  for (const msg of s.messages) box.append(renderMessage(s, msg));
  box.scrollTop = box.scrollHeight;
}

function renderMessage(s, msg) {
  if (msg.role === "user") return h("div", { class: "msg user" }, msg.text);
  if (msg.kind === "plan") return renderPlan(s, msg);
  if (msg.kind === "review") return renderReview(s, msg);
  if (msg.kind === "error") return h("div", { class: "msg error" }, msg.text);
  if (msg.kind === "info") return h("div", { class: "msg info" }, msg.text);
  return h("div", { class: "msg agent" }, msg.text);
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
  const rejected = new Set(change.rejected || []);
  const isNew = change.before === "";
  const pending = msg.status === "pending";
  const box = h("div", { class: "diff mono" });
  let current = -1;
  for (const op of ops.slice(0, MAX_DIFF_LINES)) {
    if (op.h >= 0 && op.h !== current) {
      current = op.h;
      const hunkId = op.h; // captured per hunk, not the loop variable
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
    const prefix = op.t === "add" ? "+ " : op.t === "del" ? "- " : "  ";
    box.append(h("div", { class: `line ${op.t}` }, prefix + op.s));
  }
  if (ops.length > MAX_DIFF_LINES) box.append(h("div", { class: "line same" }, "... diff truncated"));
  return h("div", { class: "edit" },
    h("div", { class: "edit-head" },
      h("span", {}, "Edit"),
      h("span", { class: "path mono" }, change.path),
      isNew ? h("span", { class: "tag" }, "new file") : null),
    box);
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
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    title: "New session", created: Date.now(), model: settings.model, messages: [],
  };
  sessions.unshift(s);
  currentId = s.id;
  persistSessions();
  renderAll();
  return s;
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

async function send() {
  const text = $("prompt").value.trim();
  if (!text || busy) return;
  const s = currentSession() || newSession();
  if (s.messages.length === 0) s.title = text.slice(0, 40);
  $("prompt").value = "";
  const mode = $("mode").value;
  pushMessage(s, { role: "user", text, mode });
  setBusy(true, "Working...");
  try {
    if (mode === "ask") {
      const r = await callAgent({ phase: "ask", task: text, model: s.model, session: s });
      pushMessage(s, { role: "agent", text: r.answer || "(no answer)" });
    } else if (mode === "plan") {
      const r = await callAgent({ phase: "plan", task: text, model: s.model, session: s });
      pushMessage(s, { role: "agent", kind: "plan", task: text, plan: r.plan, status: "pending" });
    } else {
      const r = await callAgent({ phase: "auto", task: text, model: s.model, session: s });
      pushMessage(s, { role: "agent", kind: "plan", task: text, plan: r.plan, status: "approved", stepStatus: r.plan.map(() => "done") });
      addReview(s, r.changes);
    }
  } catch (err) {
    pushMessage(s, { role: "agent", kind: "error", text: err.name === "AbortError" ? "Stopped." : `Error: ${err.message}` });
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
    const r = await callAgent({ phase: "changes", task: msg.task, plan: msg.plan, model: s.model, session: s });
    msg.stepStatus = msg.plan.map(() => "done");
    persistSessions();
    addReview(s, r.changes);
  } catch (err) {
    msg.stepStatus = msg.plan.map(() => "failed");
    persistSessions();
    pushMessage(s, { role: "agent", kind: "error", text: err.name === "AbortError" ? "Stopped." : `Error: ${err.message}` });
  } finally {
    setBusy(false);
  }
}

function rejectPlan(s, msg) {
  msg.status = "rejected";
  pushMessage(s, { role: "agent", kind: "info", text: "Plan rejected. Nothing was changed." });
}

// Writes the accepted hunks. The "before" side was captured when the review
// was created. If the file changed since then, the review says so and the
// user can discard it (see the conflict check below).
async function applyReview(s, msg) {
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
  renderFiles();
  renderEditor();
  pushMessage(s, { role: "agent", kind: "info", text: `Applied ${count} file(s).${dirHandle ? " Written to the folder on disk." : " Kept in this browser only."}` });
}

function discardReview(s, msg) {
  msg.status = "discarded";
  pushMessage(s, { role: "agent", kind: "info", text: "Changes discarded." });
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
  if (!store.set("kodra.project", project)) setStatus("This folder is too large to keep in browser storage. It works for this session only.");
  else setStatus(message);
  renderFiles();
  renderEditor();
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

// ---------- model calls ----------

function setBusy(value, message = "") {
  busy = value;
  if (value) controller = new AbortController();
  $("sendBtn").disabled = value;
  $("stopBtn").disabled = !value;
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

async function callAgent({ phase, task, plan, model }) {
  if (!settings.apiKey) return demoAgent(phase, task, plan);
  const user = [
    `Phase: ${phase}. ${PHASE_INSTRUCTIONS[phase]}`,
    plan ? `Approved plan:\n${plan.map((step, i) => `${i + 1}. ${step}`).join("\n")}` : "",
    `Task:\n${task}`,
    `Project files:\n${contextFor(task)}`,
  ].filter(Boolean).join("\n\n");
  const text = await callModel(SYSTEM_PROMPT, user, model || settings.model);
  return parseAgentJSON(text);
}

async function callModel(system, user, model) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal: controller?.signal,
    headers: {
      "content-type": "application/json",
      "x-api-key": settings.apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: model || "claude-sonnet-5",
      max_tokens: 8000,
      system,
      messages: [{ role: "user", content: user }],
    }),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 200);
    throw new Error(`The model request failed (${res.status}). ${detail}`);
  }
  const data = await res.json();
  return (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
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

// ---------- wiring ----------

function renderAll() {
  renderSessions();
  renderMessages();
  renderFiles();
  renderEditor();
  const s = currentSession();
  $("modelPick").value = s?.model || settings.model;
  idleStatus();
}

$("newSession").addEventListener("click", () => newSession());
$("composer").addEventListener("submit", (e) => { e.preventDefault(); send(); });
$("prompt").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});
$("stopBtn").addEventListener("click", () => controller?.abort());
$("editor").addEventListener("input", (e) => {
  if (!selected || !(selected in project)) return;
  project[selected] = e.target.value;
  persistProject();
});
$("find").addEventListener("input", (e) => { findQuery = e.target.value; renderFiles(); });
$("openFolder").addEventListener("click", openFolder);
$("folderInput").addEventListener("change", async (e) => {
  const files = await readFileList([...e.target.files]);
  folderName = "";
  dirHandle = null;
  loadProject(files, "Opened folder. Changes stay in this browser; this browser cannot write to disk.");
});
$("modelPick").addEventListener("change", (e) => {
  const s = currentSession();
  if (s) { s.model = e.target.value; persistSessions(); }
  else { settings.model = e.target.value; persistSettings(); }
});

const dialog = $("settings");
$("settingsBtn").addEventListener("click", () => {
  $("apiKey").value = settings.apiKey;
  dialog.showModal();
});
$("saveSettings").addEventListener("click", () => {
  settings = { ...settings, apiKey: $("apiKey").value.trim() };
  persistSettings();
  renderAll();
});

selected = sortedPaths()[0] || null;
renderAll();
