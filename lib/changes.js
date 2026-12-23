'use strict';
// Changes tab: lists a repository's changes against its base branch, groups them and returns
// per-file diffs. It helps the user review; it never creates a PR, commits or changes files.
// The network is used only when the user clicks Fetch.
const fs = require('node:fs');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const core = require('./core');

const GIT_ARGS = ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', '-c', 'color.ui=false'];
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
const LIMITS = Object.freeze({ patchBytes: 2 * 1024 * 1024, fileBytes: 1024 * 1024, imageBytes: 10 * 1024 * 1024, files: 20000, touched: 5000, fullContext: 1000000 });
// Images the browser shows with <img>. SVG is shown through a data: URL, where scripts never run.
const IMAGE_TYPES = Object.freeze({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.avif': 'image/avif', '.svg': 'image/svg+xml' });
const imageType = p => IMAGE_TYPES[path.extname(String(p || '')).toLowerCase()] || null;
const BASES = ['origin/main', 'origin/master', 'origin/HEAD', 'main', 'master'];
const GROUPS = ['feature', 'other', 'generated', 'temp'];

function git(cwd, args, { maxBuffer = 64 * 1024 * 1024, timeout = 30000, input, raw = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', [...GIT_ARGS, ...args], { cwd, env: GIT_ENV, maxBuffer, timeout, encoding: 'buffer', windowsHide: true },
      (err, stdout, stderr) => {
        if (err) { err.stderr = String(stderr || '').trim(); return reject(err); }
        resolve(raw ? stdout : stdout.toString('utf8'));
      });
    child.stdin.end(input === undefined ? '' : input);
  });
}
function gitSync(cwd, args, timeout = 10000) {
  return execFileSync('git', [...GIT_ARGS, ...args], { cwd, env: GIT_ENV, timeout, encoding: 'utf8', windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
}
const split0 = s => s.split('\0').filter(Boolean);
function norm(p) {
  let r = path.resolve(p);
  try { r = fs.realpathSync.native(r); } catch {
    try { r = path.join(fs.realpathSync.native(path.dirname(r)), path.basename(r)); } catch { /* keep the resolved path */ }
  }
  return process.platform === 'win32' ? r.toLowerCase() : r;
}
function statSig(file) {
  try { const st = fs.lstatSync(file); return [Math.round(st.mtimeMs), st.size]; } catch { return null; }
}

// ---------- session tracking (runs inside hooks; must stay fast and never throw) ----------
function stateFile(harness, session) { return path.join(core.home(), 'changes', `${core.sha(`${harness}\0${session}`, 32)}.json`); }
function loadState(harness, session) {
  const st = core.readJson(stateFile(harness, session), null);
  return st && st.harness === harness && st.session === session
    ? st : { harness, session, touched: [], cwds: {}, repos: {} };
}

const EDIT_TOOL = /edit|write|create|replace|insert|patch/i;
const PATH_KEYS = ['path', 'file_path', 'filePath', 'notebook_path', 'target_file', 'absolute_path'];
const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;
/** File paths that a file-editing tool call names. Other tools return []. */
function editedPaths(ev) {
  const name = String(ev.toolName || ev.tool_name || '');
  if (!EDIT_TOOL.test(name)) return [];
  const out = [];
  const visit = (value, depth) => {
    if (typeof value === 'string') {
      for (const m of value.matchAll(PATCH_FILE)) out.push(m[1].trim());
      if (depth === 0 && /^\s*[{[]/.test(value)) { try { visit(JSON.parse(value), 1); } catch { /* not JSON */ } }
    } else if (value && typeof value === 'object' && depth < 4) {
      if (!Array.isArray(value)) for (const k of PATH_KEYS) if (typeof value[k] === 'string' && value[k].trim()) out.push(value[k].trim());
      for (const v of Object.values(value)) visit(v, depth + 1);
    }
  };
  visit(ev.toolArgs ?? ev.tool_input, 0);
  return [...new Set(out)];
}

function snapshotSync(root) {
  try {
    let head = null;
    try { head = gitSync(root, ['rev-parse', '--verify', '-q', 'HEAD']).trim() || null; } catch { /* no commits yet */ }
    const dirty = {};
    const parts = split0(gitSync(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']));
    for (const entry of parts) {
      const rel = entry.slice(3);
      if (rel) dirty[rel] = statSig(path.join(root, rel));
    }
    return { head, dirty, at: new Date().toISOString() };
  } catch (e) {
    return { head: null, dirty: null, at: new Date().toISOString(), error: String(e.message || e).slice(0, 300) };
  }
}

/** Records the session's first Git status for each repository and the files its edit tools touch. */
function track(harness, session, ev) {
  if (typeof session !== 'string' || !session || !ev || typeof ev !== 'object') return;
  const cwd = typeof ev.cwd === 'string' && ev.cwd ? ev.cwd : process.cwd();
  const st = loadState(harness, session);
  let changed = false;
  const cwdKey = norm(cwd);
  if (!Object.hasOwn(st.cwds, cwdKey)) {
    let root = null;
    try { root = path.resolve(gitSync(cwd, ['rev-parse', '--show-toplevel'], 5000).trim()); } catch { /* not a repository */ }
    st.cwds[cwdKey] = root;
    if (root && !st.repos[norm(root)]) st.repos[norm(root)] = snapshotSync(root);
    changed = true;
  }
  for (const p of editedPaths(ev)) {
    const abs = norm(path.resolve(cwd, p));
    if (!st.touched.includes(abs) && st.touched.length < LIMITS.touched) { st.touched.push(abs); changed = true; }
  }
  if (changed) core.writeJson(stateFile(harness, session), st);
}

// ---------- grouping ----------
const GEN_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.svelte-kit', '.vite', '.turbo',
  '.cache', '.parcel-cache', '__pycache__', '.pytest_cache', '.mypy_cache', 'target', 'obj', '.gradle']);
const LOCKS = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'cargo.lock',
  'poetry.lock', 'pipfile.lock', 'gemfile.lock', 'composer.lock', 'go.sum', 'packages.lock.json', 'uv.lock']);
function generatedReason(rel) {
  const parts = rel.split('/'), base = parts[parts.length - 1];
  if (parts.slice(0, -1).some(p => GEN_DIRS.has(p))) return 'build output folder';
  if (LOCKS.has(base.toLowerCase())) return 'lock file';
  if (/\.(?:min\.(?:js|css)|map|pyc|class)$/i.test(base)) return 'compiled or minified file';
  const hash = base.match(/-([A-Za-z0-9_-]{8})\.(?:m?js|cjs|css|woff2?)$/);
  if (hash && /[A-Z0-9]/.test(hash[1])) return 'hashed build file';
  return '';
}
function tempReason(rel, isNew) {
  const parts = rel.split('/'), base = parts[parts.length - 1];
  if (/\.(?:log|tmp|temp|bak|orig|rej|swp|swo)$/i.test(base) || base.endsWith('~')
    || ['.ds_store', 'thumbs.db', 'desktop.ini'].includes(base.toLowerCase())) return 'temporary file';
  if (!isNew) return '';
  if (parts.slice(0, -1).some(p => /^\.?(?:tmp|temp|scratch)$/i.test(p))) return 'temporary folder';
  if (/^(?:tmp|temp|scratch|probe|debug)(?:[-_.]|$)/i.test(base) || /copilot-tool-output/i.test(base) || base.toLowerCase() === 'nul') {
    return 'scratch or script file';
  }
  return '';
}
/** Group order: generated, then temporary, then this session's work, then everything else. */
function classify(file, { generatedAttr, touched, sessionChanged }) {
  const isNew = file.status === 'A' || file.status === '?';
  const generated = generatedAttr.has(file.path) ? 'marked linguist-generated' : generatedReason(file.path);
  if (generated) return { group: 'generated', reason: generated };
  const temp = tempReason(file.path, isNew);
  if (temp) return { group: 'temp', reason: temp };
  if (touched) return { group: 'feature', reason: 'edited by the agent' };
  if (sessionChanged) return { group: 'feature', reason: 'changed during this session' };
  return { group: 'other', reason: '' };
}

// ---------- listing and diffs ----------
async function repoFor(meta) {
  for (const dir of [meta.cwd, meta.sessionCwd]) {
    if (typeof dir !== 'string' || !dir) continue;
    try {
      const root = (await git(dir, ['rev-parse', '--show-toplevel'], { timeout: 10000 })).trim();
      if (root) return path.resolve(root);
    } catch { /* try the next folder */ }
  }
  return null;
}
async function resolveBase(root) {
  for (const ref of BASES) {
    try {
      const sha = (await git(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], { timeout: 10000 })).trim();
      if (sha) return { ref, sha };
    } catch { /* try the next name */ }
  }
  return null;
}
function parseNameStatus(text) {
  const parts = text.split('\0');
  const files = [];
  for (let i = 0; i < parts.length && parts[i];) {
    const status = parts[i++];
    if (/^[RC]/.test(status)) files.push({ status: status[0], oldPath: parts[i++], path: parts[i++] });
    else files.push({ status: status[0], path: parts[i++] });
  }
  return files;
}
function parseNumstat(text) {
  const parts = text.split('\0');
  const counts = new Map();
  for (let i = 0; i < parts.length && parts[i];) {
    const [added, deleted, p] = parts[i++].split('\t');
    const file = p === '' ? (i++, parts[i++]) : p;
    counts.set(file, { added: added === '-' ? null : Number(added), deleted: deleted === '-' ? null : Number(deleted) });
  }
  return counts;
}

/** Shared by list and fileDiff: the repository, base, merge base and changed files. */
async function collect(meta, uncommitted, { counts = false } = {}) {
  const root = await repoFor(meta);
  if (!root) return { available: false, reason: 'The review folder is not in a Git repository.' };
  const base = await resolveBase(root);
  if (!base) return { available: false, root, reason: `No base branch was found. Tried ${BASES.join(', ')}.` };
  let head = '';
  try { head = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD'])).trim(); } catch { /* no commits */ }
  if (!head) return { available: false, root, reason: 'The repository has no commits.' };
  let mergeBase = '';
  try { mergeBase = (await git(root, ['merge-base', base.sha, head])).trim(); } catch { /* unrelated */ }
  if (!mergeBase) return { available: false, root, reason: `${base.ref} and HEAD have no common commit.` };
  const range = uncommitted ? [mergeBase] : [mergeBase, head];
  const [nameStatus, numstat, untracked] = await Promise.all([
    git(root, ['diff', '--name-status', '-z', '-M', '--no-ext-diff', ...range, '--']),
    counts ? git(root, ['diff', '--numstat', '-z', '-M', '--no-ext-diff', ...range, '--']) : '',
    uncommitted ? git(root, ['ls-files', '--others', '--exclude-standard', '-z']) : '',
  ]);
  const files = parseNameStatus(nameStatus);
  const listed = new Set(files.map(f => f.path));
  for (const p of split0(untracked)) if (!listed.has(p)) files.push({ status: '?', path: p });
  const numbers = counts ? parseNumstat(numstat) : new Map();
  for (const f of files) Object.assign(f, numbers.get(f.path) || { added: null, deleted: null });
  return { available: true, root, base, head, mergeBase, files };
}

async function sessionAttribution(meta, info, uncommitted) {
  if (!meta.session || !meta.harness) return { tracked: false, snapshot: false, touched: new Set(), changed: new Set() };
  const st = core.readJson(stateFile(meta.harness, meta.session), null);
  if (!st || st.session !== meta.session || st.harness !== meta.harness) return { tracked: false, snapshot: false, touched: new Set(), changed: new Set() };
  const touched = new Set(st.touched || []);
  const snap = (st.repos || {})[norm(info.root)];
  const changed = new Set();
  if (snap && snap.head && snap.dirty) {
    try {
      const out = await git(info.root, ['diff', '--name-only', '-z', '--no-ext-diff', snap.head, ...(uncommitted ? [] : ['HEAD']), '--']);
      split0(out).forEach(p => changed.add(p));
    } catch { /* the snapshot commit is gone */ }
    for (const f of info.files) if (f.status === '?') changed.add(f.path);
    for (const rel of [...changed]) {
      if (!Object.hasOwn(snap.dirty, rel)) continue;
      if (JSON.stringify(statSig(path.join(info.root, rel))) === JSON.stringify(snap.dirty[rel])) changed.delete(rel);
    }
  }
  return { tracked: true, snapshot: !!(snap && snap.dirty), snapshotAt: snap && snap.at, touched, changed };
}

async function list(meta, { uncommitted = false } = {}) {
  const info = await collect(meta, uncommitted, { counts: true });
  if (!info.available) return info;
  const truncated = info.files.length > LIMITS.files;
  const files = info.files.slice(0, LIMITS.files);
  let generatedAttr = new Set();
  try {
    const out = split0(await git(info.root, ['check-attr', '-z', '--stdin', 'linguist-generated'], { input: files.map(f => `${f.path}\0`).join('') }));
    for (let i = 0; i + 2 < out.length; i += 3) if (out[i + 2] === 'set' || out[i + 2] === 'true') generatedAttr.add(out[i]);
  } catch { generatedAttr = new Set(); }
  const session = await sessionAttribution(meta, info, uncommitted);
  for (const f of files) {
    f.agent = session.touched.has(norm(path.join(info.root, f.path)));
    f.session = session.changed.has(f.path);
    if (f.status === '?') { const sig = statSig(path.join(info.root, f.path)); f.size = sig ? sig[1] : null; }
    Object.assign(f, classify(f, { generatedAttr, touched: f.agent, sessionChanged: f.session }));
  }
  let branch = '', behind = 0, lastFetched = null;
  try { branch = (await git(info.root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); } catch { /* detached */ }
  try { behind = Number((await git(info.root, ['rev-list', '--count', `${info.mergeBase}..${info.base.sha}`])).trim()) || 0; } catch { /* ignore */ }
  try {
    const fetchHead = path.resolve(info.root, (await git(info.root, ['rev-parse', '--git-path', 'FETCH_HEAD'])).trim());
    lastFetched = new Date(fs.statSync(fetchHead).mtimeMs).toISOString();
  } catch { /* never fetched */ }
  const groups = Object.fromEntries(GROUPS.map(g => [g, files.filter(f => f.group === g).length]));
  return { available: true, root: info.root, branch, head: info.head, base: info.base.ref, baseSha: info.base.sha,
    mergeBase: info.mergeBase, behind, lastFetched, uncommitted, truncated, total: info.files.length,
    canFetch: info.base.ref.includes('/'),
    session: { tracked: session.tracked, snapshot: session.snapshot, snapshotAt: session.snapshotAt || null }, groups, files };
}

function untrackedPatch(root, rel) {
  const abs = path.join(root, ...rel.split('/'));
  const st = fs.lstatSync(abs);
  if (st.isSymbolicLink()) return { patch: '', note: `Symbolic link to ${fs.readlinkSync(abs)}` };
  if (!st.isFile()) return { patch: '', note: 'Not a regular file.' };
  const realRoot = fs.realpathSync(root);
  if (!fs.realpathSync(abs).startsWith(realRoot + path.sep)) return { patch: '', note: 'The file is outside the repository.' };
  if (st.size > LIMITS.fileBytes) return { patch: '', tooLarge: true, note: `The file is larger than ${LIMITS.fileBytes / 1024 / 1024} MB.` };
  const buf = fs.readFileSync(abs);
  if (buf.subarray(0, 8000).includes(0)) return { patch: '', binary: true, note: 'Binary file.' };
  const lines = buf.toString('utf8').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  if (!lines.length) return { patch: '', note: 'Empty file.' };
  return { patch: [`--- /dev/null`, `+++ b/${rel}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map(l => `+${l.replace(/\r$/, '')}`)].join('\n') };
}

/** Context lines for a diff: a number of lines (default 3), or 'full' for the whole file. */
function contextArg(context) {
  if (context === 'full') return `-U${LIMITS.fullContext}`;
  const n = Number.parseInt(context, 10);
  return `-U${Number.isFinite(n) ? Math.min(Math.max(n, 0), LIMITS.fullContext) : 3}`;
}

/** Reads the bytes of a Git blob, such as `<commit>:<path>`. */
async function blob(root, spec, limit, tooLarge) {
  try {
    return await git(root, ['cat-file', 'blob', spec], { maxBuffer: limit, raw: true });
  } catch (e) {
    if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Object.assign(new Error(tooLarge), { status: 413 });
    throw e;
  }
}

/** Reads the "new" side of a listed file: the working tree, or HEAD in the commits-only view. */
async function newSideText(info, f, uncommitted, { limit = LIMITS.patchBytes, tooLarge = 'The file is too large to expand.' } = {}) {
  if (uncommitted) {
    const abs = path.join(info.root, ...f.path.split('/'));
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink() || !st.isFile()) throw Object.assign(new Error('Not a regular file.'), { status: 400 });
    if (!fs.realpathSync(abs).startsWith(fs.realpathSync(info.root) + path.sep)) throw Object.assign(new Error('The file is outside the repository.'), { status: 400 });
    if (st.size > limit) throw Object.assign(new Error(tooLarge), { status: 413 });
    return fs.readFileSync(abs);
  }
  return blob(info.root, `${info.head}:${f.path}`, limit, tooLarge);
}
function textLines(buf) {
  if (buf.subarray(0, 8000).includes(0)) throw Object.assign(new Error('Binary file.'), { status: 400 });
  const lines = buf.toString('utf8').split('\n').map(l => l.replace(/\r$/, ''));
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Unchanged lines of a listed file, for expanding the context around a change. At most 1,000 lines per request. */
async function fileLines(meta, { file, uncommitted = false, start, end } = {}) {
  const info = await collect(meta, uncommitted);
  if (!info.available) throw Object.assign(new Error(info.reason), { status: 409 });
  const f = info.files.find(x => x.path === file);
  if (!f) throw Object.assign(new Error('This file is not in the current list of changes. Refresh the list.'), { status: 404 });
  if (f.status === '?' || f.status === 'D') throw Object.assign(new Error('The whole file is already shown.'), { status: 400 });
  const from = Math.max(1, Number.parseInt(start, 10) || 1);
  const to = Math.min(Math.max(from, Number.parseInt(end, 10) || from), from + 999);
  const lines = textLines(await newSideText(info, f, uncommitted));
  return { path: f.path, start: from, lines: lines.slice(from - 1, to), total: lines.length };
}

/** The diff for one listed file. Paths that are not in the current list are refused. */
async function fileDiff(meta, { file, uncommitted = false, context } = {}) {
  const info = await collect(meta, uncommitted);
  if (!info.available) throw Object.assign(new Error(info.reason), { status: 409 });
  const f = info.files.find(x => x.path === file);
  if (!f) throw Object.assign(new Error('This file is not in the current list of changes. Refresh the list.'), { status: 404 });
  const oldPath = f.oldPath || f.path;
  const hasOld = f.status !== 'A' && f.status !== '?' && !!imageType(oldPath);
  const hasNew = f.status !== 'D' && !!imageType(f.path);
  if (hasOld || hasNew) return { path: f.path, oldPath: f.oldPath, status: f.status, patch: '', binary: true, image: { old: hasOld, new: hasNew } };
  if (f.status === '?') return { path: f.path, status: f.status, wholeFile: true, ...untrackedPatch(info.root, f.path) };
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', contextArg(context), info.mergeBase, ...(uncommitted ? [] : [info.head]), '--',
    ...(f.oldPath ? [f.oldPath, f.path] : [f.path])];
  try {
    const patch = await git(info.root, args, { maxBuffer: LIMITS.patchBytes });
    const binary = /^Binary files .* differ$/m.test(patch);
    let newLines = null;
    if (!binary && f.status !== 'D') { try { newLines = textLines(await newSideText(info, f, uncommitted)).length; } catch { /* expansion stays unknown */ } }
    return { path: f.path, oldPath: f.oldPath, status: f.status, patch: binary ? '' : patch, binary, newLines, wholeFile: f.status === 'A' || f.status === 'D',
      ...(binary ? { note: 'Binary file.' } : {}) };
  } catch (e) {
    if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { path: f.path, status: f.status, patch: '', tooLarge: true, note: 'The diff is larger than 2 MB.' };
    throw e;
  }
}

/** The bytes of one side of a listed image file: 'old' is the merge base, 'new' is HEAD or the working tree. */
async function fileImage(meta, { file, uncommitted = false, side } = {}) {
  if (side !== 'old' && side !== 'new') throw Object.assign(new Error('side must be old or new'), { status: 400 });
  const info = await collect(meta, uncommitted);
  if (!info.available) throw Object.assign(new Error(info.reason), { status: 409 });
  const f = info.files.find(x => x.path === file);
  if (!f) throw Object.assign(new Error('This file is not in the current list of changes. Refresh the list.'), { status: 404 });
  const rel = side === 'old' ? (f.oldPath || f.path) : f.path;
  const type = imageType(rel);
  if (!type) throw Object.assign(new Error('This file is not a supported image.'), { status: 400 });
  if (side === 'old' && (f.status === 'A' || f.status === '?')) throw Object.assign(new Error('The base has no version of this file.'), { status: 404 });
  if (side === 'new' && f.status === 'D') throw Object.assign(new Error('The file was deleted.'), { status: 404 });
  const tooLarge = `The image is larger than ${LIMITS.imageBytes / 1024 / 1024} MB.`;
  const data = side === 'old'
    ? await blob(info.root, `${info.mergeBase}:${rel}`, LIMITS.imageBytes, tooLarge)
    : await newSideText(info, f, uncommitted, { limit: LIMITS.imageBytes, tooLarge });
  return { data, type };
}

/** Updates the remote base branch. Runs only when the user clicks Fetch. */
async function fetchBase(meta) {
  const root = await repoFor(meta);
  if (!root) throw Object.assign(new Error('The review folder is not in a Git repository.'), { status: 409 });
  const base = await resolveBase(root);
  if (!base || !base.ref.includes('/')) throw Object.assign(new Error('The base is a local branch, so there is nothing to fetch.'), { status: 409 });
  const [remote, ...rest] = base.ref.split('/');
  const branch = rest.join('/');
  const remotes = (await git(root, ['remote'])).split(/\r?\n/).filter(Boolean);
  if (!remotes.includes(remote)) throw Object.assign(new Error(`The remote ${remote} does not exist.`), { status: 409 });
  try {
    await git(root, ['fetch', '--no-tags', '--quiet', remote, ...(branch === 'HEAD' ? [] : [branch])], { timeout: 120000 });
  } catch (e) {
    throw Object.assign(new Error(`git fetch failed: ${e.stderr || e.message}`), { status: 502 });
  }
  const after = await resolveBase(root);
  return { base: base.ref, before: base.sha, after: after && after.sha };
}

module.exports = { track, editedPaths, list, fileDiff, fileLines, fileImage, fetchBase, classify, generatedReason, tempReason, stateFile, GROUPS };
