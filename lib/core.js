'use strict';
// Shared helpers: paths, config, decision rules, feedback format, line diff.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const DEFAULT_CONFIG = Object.freeze({
  approvalPhrases: null, // null = DEFAULT_PHRASES from ui/shared.js
  maxRetries: 6,
  hookBudgetSec: 1490,
  heartbeatLossSec: 600,
  closeGraceSec: 20,
  idleExitSec: 7200,
  keepDays: 7,
});

const LIMITS = Object.freeze({ bodyBytes: 10 * 1024 * 1024, imageBytes: 5 * 1024 * 1024 });
const DASHBOARD_PROTOCOL = 11;

// A hash of the server code and dashboard page files. A running dashboard is reused only when its
// build matches, so changed code or pages never serve a new review from an older process.
let buildId = null;
function dashboardBuild() {
  if (buildId) return buildId;
  const hash = crypto.createHash('sha256');
  for (const dir of [path.join(__dirname), path.join(__dirname, '..', 'ui')]) {
    let names = [];
    try { names = fs.readdirSync(dir).filter(n => /\.(?:js|css|html)$/.test(n)).sort(); } catch { /* missing */ }
    for (const n of names) {
      try { hash.update(`${n}\0`).update(fs.readFileSync(path.join(dir, n))).update('\0'); } catch { /* unreadable */ }
    }
  }
  buildId = hash.digest('hex').slice(0, 16);
  return buildId;
}

function home() { return process.env.THINKLINK_HOME || path.join(os.homedir(), '.thinklink'); }
function reviewsDir() { return path.join(home(), 'reviews'); }
function sessionsDir() { return path.join(home(), 'sessions'); }
function sessionFolder(harness, session) {
  if (harness !== 'copilot' || typeof session !== 'string' || !/^[\w-]+$/.test(session)) return null;
  return path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'session-state', session);
}
function offDir() { return path.join(home(), 'off'); }

function assertId(id) {
  if (typeof id !== 'string' || !/^[a-z]-[a-f0-9]{8,32}$/.test(id)) throw new Error(`Bad review id: ${id}`);
  return id;
}
function reviewDir(id) { return path.join(reviewsDir(), assertId(id)); }
function newId(prefix) { return `${prefix}-${crypto.randomBytes(8).toString('hex')}`; }
function sha(s, n = 16) { return crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, n); }

function mkdirp(dir) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); return dir; }
function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, obj) {
  mkdirp(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function loadConfig() {
  const user = readJson(path.join(home(), 'config.json'), {}) || {};
  const cfg = { ...DEFAULT_CONFIG, ...user };
  if (!Array.isArray(cfg.approvalPhrases)) cfg.approvalPhrases = DEFAULT_PHRASES;
  return cfg;
}

function cwdKey(cwd) {
  let p = path.resolve(cwd || process.cwd());
  if (process.platform === 'win32') p = p.toLowerCase();
  return sha(p);
}
function isOff(cwd) {
  if (/^(1|true|yes)$/i.test(process.env.THINKLINK_OFF || '')) return true;
  return fs.existsSync(path.join(offDir(), cwdKey(cwd)));
}
function setOff(cwd, off) {
  const f = path.join(offDir(), cwdKey(cwd));
  if (off) { mkdirp(offDir()); fs.writeFileSync(f, path.resolve(cwd || process.cwd())); }
  else fs.rmSync(f, { force: true });
}

// Decision rules (F10) live in ui/shared.js so the page and the server use the same code.
const { isApproval, decide, DEFAULT_PHRASES, diffLines } = require('../ui/shared.js');

// ---------- Line diff ----------
function lineOps(A, B) {
  const n = A.length, m = B.length;
  if (n * m > 1_000_000) return [...A.map(l => ['-', l]), ...B.map(l => ['+', l])];
  const w = m + 1;
  const L = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i * w + j] = A[i] === B[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { ops.push([' ', A[i]]); i++; j++; }
    else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) ops.push(['-', A[i++]]);
    else ops.push(['+', B[j++]]);
  }
  while (i < n) ops.push(['-', A[i++]]);
  while (j < m) ops.push(['+', B[j++]]);
  return ops;
}

/** Unified diff of two texts. Returns '' when they are equal. */
function unifiedDiff(a, b, labelA = 'original', labelB = 'edited', ctx = 3) {
  if (a === b) return '';
  const A = String(a).split(/\r?\n/), B = String(b).split(/\r?\n/);
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const ops = [
    ...A.slice(0, pre).map(l => [' ', l]),
    ...lineOps(A.slice(pre, A.length - suf), B.slice(pre, B.length - suf)),
    ...A.slice(A.length - suf).map(l => [' ', l]),
  ];
  const changes = [];
  ops.forEach((o, k) => { if (o[0] !== ' ') changes.push(k); });
  if (!changes.length) return '';
  const groups = [];
  for (const k of changes) {
    const g = groups[groups.length - 1];
    if (g && k - g[1] <= 2 * ctx) g[1] = k; else groups.push([k, k]);
  }
  const out = [`--- ${labelA}`, `+++ ${labelB}`];
  for (const [first, last] of groups) {
    const start = Math.max(0, first - ctx), end = Math.min(ops.length, last + ctx + 1);
    let aLine = 1, bLine = 1;
    for (let k = 0; k < start; k++) { if (ops[k][0] !== '+') aLine++; if (ops[k][0] !== '-') bLine++; }
    const slice = ops.slice(start, end);
    const aLen = slice.filter(o => o[0] !== '+').length, bLen = slice.filter(o => o[0] !== '-').length;
    out.push(`@@ -${aLen ? aLine : aLine - 1},${aLen} +${bLen ? bLine : bLine - 1},${bLen} @@`);
    for (const [op, l] of slice) out.push(op + l);
  }
  return out.join('\n');
}

// ---------- Feedback format (F11) ----------
const oneLine = s => String(s || '').replace(/\s+/g, ' ').trim();
function where(p, quote) {
  const sec = Array.isArray(p) && p.length ? `§ ${p.map(oneLine).join(' > ')}` : '§ (top)';
  const q = oneLine(quote);
  return q ? `${sec} — "${q.length > 200 ? q.slice(0, 200) + '…' : q}"` : sec;
}
function fence(text) {
  const ticks = (String(text).match(/`{3,}/g) || []).reduce((n, t) => Math.max(n, t.length + 1), 3);
  return '`'.repeat(ticks);
}
function anchorText(item) {
  const d = item.diff;
  if (!d) return `${item.source ? `[File: ${oneLine(item.source)}] ` : ''}${where(item.path, item.quote)}`;
  const q = oneLine(item.quote);
  const against = `${oneLine(d.base) || 'the base branch'}${d.uncommitted ? ', with uncommitted changes' : ''}`;
  return `[Diff vs ${against}] ${oneLine(d.file)}, ${diffLines(d)}${q ? ` — "${q.length > 200 ? q.slice(0, 200) + '…' : q}"` : ''}`;
}

function formatFeedback({ id, action, comments = [], diff = '', images = [], overall = '' }) {
  const out = [];
  out.push(`Review ${id}: ${action === 'changes' ? 'the user requested changes' : 'the user clicked Done with comments'}.`);
  const cs = comments.filter(c => c && oneLine(c.text));
  if (cs.length) {
    out.push('', '## Comments');
    cs.forEach((c, i) => out.push(`${i + 1}. ${anchorText(c)} → ${String(c.text).trim()}`));
  }
  if (diff) {
    const f = fence(diff);
    out.push('', '## Edits the user made to the text (unified diff)', `${f}diff`, diff, f);
  }
  if (images.length) {
    out.push('', '## Screenshots (open these files to view them)');
    images.forEach(im => out.push(`- ${im.file} — at ${anchorText(im)}${oneLine(im.caption) ? ` → ${oneLine(im.caption)}` : ''}`));
  }
  if (oneLine(overall)) out.push('', '## Overall comment', String(overall).trim());
  return out.join('\n');
}

// ---------- Cleanup ----------
function cleanupOld(days = loadConfig().keepDays) {
  const cutoff = Date.now() - days * 86400_000;
  for (const dir of [reviewsDir(), path.join(home(), 'inbox'), path.join(home(), 'replies'), path.join(home(), 'changes')]) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) {
      const p = path.join(dir, n);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

module.exports = {
  DEFAULT_CONFIG, DEFAULT_PHRASES, LIMITS, DASHBOARD_PROTOCOL, dashboardBuild, home, reviewsDir, sessionsDir, sessionFolder, reviewDir, assertId, newId, sha, mkdirp,
  readJson, writeJson, loadConfig, cwdKey, isOff, setOff, isApproval, decide, unifiedDiff,
  formatFeedback, cleanupOld,
};
