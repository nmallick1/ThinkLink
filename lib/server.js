'use strict';
// Review server: one detached process per review. Binds 127.0.0.1 on a random port.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const core = require('./core');
const files = require('./files');
const { feedbackFor } = require('./previous-review');
const explain = require('./explain');
const changes = require('./changes');

const UI_DIR = path.join(__dirname, '..', 'ui');
// Taken when the code loads, before the page files are read, so the build matches what this process serves.
const BUILD = core.dashboardBuild();
const EXPLAIN_DIR = path.join(UI_DIR, 'explain');
const EXPLAIN_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8' };
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/shared.js': ['shared.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const CSP = "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; connect-src 'self'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
const EXPLAIN_CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; " +
  "font-src 'self' data:; script-src 'self'; connect-src 'self'; worker-src 'self' blob:; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function createReviewServer(id, opts = {}) {
  const dir = core.reviewDir(id);
  const metaFile = path.join(dir, 'review.json');
  const meta = core.readJson(metaFile);
  if (!meta) throw new Error(`No review ${id}`);
  const cfg = core.loadConfig();
  const statics = {};
  for (const [route, [file, type]] of Object.entries(STATIC)) statics[route] = [fs.readFileSync(path.join(UI_DIR, file)), type];

  let port = 0;
  let lastBeat = 0;
  const presence = new Map();
  const presenceStreams = new Map();
  const closeTimers = new Map();
  const startedAt = Date.now();
  const waiters = new Set();
  const fileRegistries = new Map();
  const exit = opts.exit || (() => process.exit(0));

  function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, {
      'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': CSP, ...extra,
    });
    res.end(buf);
  }

  function finish(r, context = { id, dir }) {
    const saved = core.readJson(path.join(context.dir, 'result.json'));
    if (saved) return saved;
    const final = { ...r, decidedAt: new Date().toISOString() };
    core.writeJson(path.join(context.dir, 'result.json'), final);
    fs.rmSync(path.join(context.dir, 'deferred.json'), { force: true });
    if (context.id === id) {
      for (const w of waiters) w(final);
      waiters.clear();
    }
    return final;
  }

  function defer(context, reason) {
    if (core.readJson(path.join(context.dir, 'result.json'))) return;
    const pending = { status: 'deferred', text: `Review ${context.id}: ${reason} No decision was made. Reopen it later with thinklink reopen ${context.id}.` };
    core.writeJson(path.join(context.dir, 'deferred.json'), pending);
    if (context.id === id) {
      for (const w of waiters) w(pending);
      waiters.clear();
    }
  }

  function resumeExploration(context) {
    fs.rmSync(path.join(context.dir, 'result.json'), { force: true });
    fs.rmSync(path.join(context.dir, 'deferred.json'), { force: true });
  }

  function registerPresence(reviewId, client) {
    if (!presence.has(reviewId)) presence.set(reviewId, new Set());
    presence.get(reviewId).add(client);
    if (closeTimers.has(reviewId)) { clearTimeout(closeTimers.get(reviewId)); closeTimers.delete(reviewId); }
  }
  function leavePresence(context, client, shouldDefer) {
    const tabs = presence.get(context.id);
    if (tabs) { tabs.delete(client); if (!tabs.size) presence.delete(context.id); }
    if (shouldDefer && !presence.has(context.id)) {
      if (closeTimers.has(context.id)) clearTimeout(closeTimers.get(context.id));
      closeTimers.set(context.id, setTimeout(() => {
        closeTimers.delete(context.id);
        if (!presence.has(context.id)) defer(context, 'the review connection ended.');
      }, cfg.closeGraceSec * 1000));
    }
  }

  function submit(body, { id, dir, imgDir, doc, fileRegistry }) {
    const sourceFile = file => {
      if (!file) return undefined;
      const entry = fileRegistry.get(file);
      if (!entry || entry.kind !== 'markdown') throw new Error('The comment refers to a file that is not part of this review.');
      return entry.path;
    };
    const diffAnchor = d => {
      if (!d || typeof d !== 'object') return undefined;
      const file = String(d.file || '').slice(0, 1000), line = Number(d.line), endLine = Number(d.endLine);
      if (!file) return undefined;
      const scope = { base: String(d.base || '').slice(0, 200), uncommitted: d.uncommitted === true };
      if (d.whole === true) return { file, whole: true, ...scope };
      if (!Number.isInteger(line) || line < 1) return undefined;
      return { file, line, ...(Number.isInteger(endLine) && endLine > line && endLine - line <= 100000 ? { endLine } : {}),
        side: d.side === 'old' ? 'old' : 'new', ...scope };
    };
    const s = {
      action: body.action === 'changes' ? 'changes' : 'done',
      comments: (Array.isArray(body.comments) ? body.comments : []).slice(0, 500).map(c => ({
        path: Array.isArray(c.path) ? c.path.map(String).slice(0, 8) : [], quote: String(c.quote || '').slice(0, 2000), text: String(c.text || '').slice(0, 20000),
        source: sourceFile(c.file), diff: diffAnchor(c.diff),
      })),
      images: (Array.isArray(body.images) ? body.images : []).slice(0, 50).flatMap(im => {
        const name = String(im.name || '');
        if (!/^img-\d+\.(png|jpg|gif|webp)$/.test(name) || !fs.existsSync(path.join(imgDir, name))) return [];
        return [{ file: path.join(imgDir, name), path: Array.isArray(im.path) ? im.path.map(String).slice(0, 8) : [], quote: String(im.quote || '').slice(0, 2000), caption: String(im.caption || '').slice(0, 2000), source: sourceFile(im.sourceFile), diff: diffAnchor(im.diff) }];
      }),
      overall: String(body.overall || '').slice(0, 50000),
      edited: typeof body.edited === 'string' ? body.edited.replace(/\r\n/g, '\n') : null,
    };
    const original = doc.replace(/\r\n/g, '\n');
    const status = core.decide(s, original, cfg.approvalPhrases);
    if (status === 'approved') return { status, text: `Review ${id}: approved by the user. No changes requested.` };
    const diff = s.edited != null ? core.unifiedDiff(original, s.edited) : '';
    if (s.edited != null && s.edited !== original) fs.writeFileSync(path.join(dir, 'edited.md'), s.edited);
    return { status, text: core.formatFeedback({ id, action: s.action, comments: s.comments, diff, images: s.images, overall: s.overall }) };
  }

  async function api(req, res, url) {
    const route = url.pathname;
    if (route === '/api/ping') return send(res, 200, { ok: true, id, dashboard: 1, protocol: core.DASHBOARD_PROTOCOL, build: BUILD });
    if (route === '/api/sessions' && req.method === 'GET') {
      return send(res, 200, require('./session-list').listSessions());
    }
    if (route === '/api/sessions/hide' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
      let dir;
      try { dir = core.reviewDir(String(body.id || '')); } catch { return send(res, 400, { error: 'A review ID is required.' }); }
      if (!core.readJson(path.join(dir, 'review.json'))) return send(res, 404, { error: 'Review not found' });
      // A review that is still waiting is deferred, so the agent is not left waiting on a review the user cannot see.
      defer({ id: body.id, dir }, 'the user removed it from the sessions list.');
      core.writeJson(path.join(dir, 'hidden.json'), { at: new Date().toISOString() });
      return send(res, 200, { ok: true });
    }
    const selectedId = req.headers['x-thinklink-review'] || id;
    const selectedDir = core.reviewDir(selectedId);
    const selectedMeta = core.readJson(path.join(selectedDir, 'review.json'));
    if (!selectedMeta) return send(res, 404, { error: 'Review not found' });
    const context = {
      id: selectedId, dir: selectedDir, imgDir: path.join(selectedDir, 'img'),
      doc: fs.readFileSync(path.join(selectedDir, 'doc.md'), 'utf8'),
    };
    const folders = files.baseFolder(selectedMeta);
    const baseKey = JSON.stringify(folders);
    if (!fileRegistries.has(selectedId) || fileRegistries.get(selectedId).baseKey !== baseKey) {
      const saved = core.readJson(path.join(selectedDir, 'files.json'), null);
      let entries = [];
      if (Array.isArray(saved) && !selectedMeta.baseDir) entries = saved;
      else if (saved && saved.baseKey === baseKey && Array.isArray(saved.entries)) entries = saved.entries;
      const registry = new Map(entries);
      const references = files.references(context.doc, folders, registry);
      fileRegistries.set(selectedId, { registry, references, baseKey });
    }
    const fileState = fileRegistries.get(selectedId);
    context.fileRegistry = fileState.registry;
    const withAvailability = refs => Promise.all(refs.map(async ref => ({
      ...ref, ...await files.availability(context.fileRegistry.get(ref.id)),
    })));
    const result = core.readJson(path.join(selectedDir, 'result.json'));
    if (route.startsWith('/api/explain/')) {
      if (selectedMeta.kind !== 'explain') return send(res, 400, { error: 'This is not an explain review.' });
      if (route === '/api/explain/state' && req.method === 'GET') return send(res, 200, explain.read(selectedDir));
      if (route === '/api/explain/next' && req.method === 'GET') {
        const state = explain.read(selectedDir);
        const pending = state.requests.find(item => item.status === 'pending');
        return send(res, 200, result || core.readJson(path.join(selectedDir, 'deferred.json')) || (pending
          ? { status: 'request', request: pending, stateFile: explain.stateFile(selectedDir) }
          : { status: 'pending' }));
      }
      if (req.method === 'POST') {
        const body = JSON.parse((await readBody(req, core.LIMITS.bodyBytes)).toString('utf8'));
        const latestResult = core.readJson(path.join(selectedDir, 'result.json'));
        if (latestResult && latestResult.status !== 'done') return send(res, 409, { error: 'Exploration is closed.' });
        if (route === '/api/explain/resume') {
          resumeExploration(context);
          return send(res, 200, { status: 'pending' });
        }
        const state = explain.read(selectedDir);
        let value;
        if (route === '/api/explain/scene') value = explain.updateScene(state, body);
        else if (route === '/api/explain/request') value = explain.addRequest(state, body);
        else if (route === '/api/explain/reply') value = explain.reply(state, body.id, body);
        else if (route === '/api/explain/redraw') value = explain.applyRedraw(state, body.id, body);
        else if (route === '/api/explain/done') {
          return send(res, 200, finish({ status: 'done', text: `Exploration ${selectedId} paused. No implementation was approved. Diagram: ${explain.stateFile(selectedDir)}` }, context));
        } else return send(res, 404, { error: 'Not found' });
        explain.write(selectedDir, state);
        if (route === '/api/explain/request') resumeExploration(context);
        return send(res, 200, value);
      }
      return send(res, 404, { error: 'Not found' });
    }
    if (route.startsWith('/api/changes')) {
      if (selectedMeta.kind === 'explain') return send(res, 400, { error: 'Changes are not available for explain reviews.' });
      const uncommitted = url.searchParams.get('uncommitted') === '1';
      try {
        if (route === '/api/changes' && req.method === 'GET') return send(res, 200, await changes.list(selectedMeta, { uncommitted }));
        if (route === '/api/changes/file' && req.method === 'GET') {
          const context = url.searchParams.get('context') || '';
          return send(res, 200, await changes.fileDiff(selectedMeta, { file: url.searchParams.get('path') || '', uncommitted, context }));
        }
        if (route === '/api/changes/lines' && req.method === 'GET') {
          return send(res, 200, await changes.fileLines(selectedMeta, { file: url.searchParams.get('path') || '', uncommitted,
            start: url.searchParams.get('start'), end: url.searchParams.get('end') }));
        }
        if (route === '/api/changes/image' && req.method === 'GET') {
          const { data, type } = await changes.fileImage(selectedMeta, { file: url.searchParams.get('path') || '', uncommitted,
            side: url.searchParams.get('side') });
          return send(res, 200, data, type);
        }
        if (route === '/api/changes/fetch' && req.method === 'POST') return send(res, 200, await changes.fetchBase(selectedMeta));
      } catch (e) {
        return send(res, e.status || 500, { error: e.status ? e.message : `Git failed: ${e.stderr || e.message}` });
      }
      return send(res, 404, { error: 'Not found' });
    }
    const previousImage = route.match(/^\/api\/previous-image\/(img-\d+\.(png|jpg|gif|webp))$/);
    if (previousImage && req.method === 'GET') {
      const previous = feedbackFor(selectedMeta, selectedDir);
      if (!previous || !previous.id || !previous.images.includes(previousImage[1])) return send(res, 404, { error: 'Screenshot is not in the previous review.' });
      const image = path.join(core.reviewDir(previous.id), 'img', previousImage[1]);
      if (!fs.existsSync(image)) return send(res, 404, { error: 'Previous screenshot is no longer available.' });
      const type = Object.keys(IMAGE_TYPES).find(k => IMAGE_TYPES[k] === previousImage[2]);
      return send(res, 200, fs.readFileSync(image), type);
    }
    const fileMatch = route.match(/^\/api\/file\/([a-f0-9]{64})$/);
    if (fileMatch && req.method === 'GET') {
      const entry = context.fileRegistry.get(fileMatch[1]);
      if (!entry) return send(res, 404, { error: 'This file is not referenced by the selected review.' });
      try {
        const { data, type } = await files.readReference(entry);
        if (entry.kind === 'image') return send(res, 200, data, type);
        const markdown = data.toString('utf8');
        const nested = files.references(markdown, path.dirname(entry.path), context.fileRegistry, entry.depth + 1);
        core.writeJson(path.join(selectedDir, 'files.json'), { baseKey, entries: [...context.fileRegistry] });
        return send(res, 200, { doc: markdown, path: entry.path, files: await withAvailability(nested) });
      } catch (e) {
        return send(res, e.code === 'ENOENT' ? 404 : e.status || 400, { error: `Could not read ${entry.ref}: ${e.message}` });
      }
    }
    if (route === '/api/edit-preview' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req, core.LIMITS.bodyBytes)).toString('utf8'));
      if (typeof body.edited !== 'string') return send(res, 400, { error: 'edited must be Markdown text' });
      return send(res, 200, { diff: core.unifiedDiff(context.doc.replace(/\r\n/g, '\n'), body.edited.replace(/\r\n/g, '\n')) });
    }
    if (route === '/api/doc' && req.method === 'GET') {
      const previous = path.join(selectedDir, 'prev.md');
      const diff = fs.existsSync(previous) ? core.unifiedDiff(fs.readFileSync(previous, 'utf8'), context.doc, 'previous version', 'this version') : '';
      return send(res, 200, { id: selectedId, session: selectedMeta.session, kind: selectedMeta.kind, title: selectedMeta.title, doc: context.doc, files: await withAvailability(fileState.references), prevDiff: diff, previousFeedback: feedbackFor(selectedMeta, selectedDir), result, phrases: cfg.approvalPhrases });
    }
    if (route === '/api/presence' && req.method === 'GET') {
      const client = url.searchParams.get('client');
      if (!client || !/^[\w-]{1,128}$/.test(client)) return send(res, 400, { error: 'A browser tab ID is required.' });
      registerPresence(selectedId, client);
      fs.rmSync(path.join(selectedDir, 'deferred.json'), { force: true });
      if (!presenceStreams.has(selectedId)) presenceStreams.set(selectedId, new Map());
      const streams = presenceStreams.get(selectedId);
      streams.set(client, res);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.write(': connected\n\n');
      res.on('close', () => {
        if (streams.get(client) !== res) return;
        streams.delete(client);
        if (!streams.size) presenceStreams.delete(selectedId);
        leavePresence(context, client, true);
      });
      return;
    }
    if (route === '/api/heartbeat' && req.method === 'POST') {
      lastBeat = Date.now();
      const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
      if (typeof body.client === 'string' && /^[\w-]{1,128}$/.test(body.client)) {
        registerPresence(selectedId, body.client);
        fs.rmSync(path.join(selectedDir, 'deferred.json'), { force: true });
      }
      return send(res, 200, { ok: true, result });
    }
    if (route === '/api/bye' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
      if (typeof body.client !== 'string' || !/^[\w-]{1,128}$/.test(body.client)) return send(res, 400, { error: 'A browser tab ID is required.' });
      if (body.defer === false) {
        const streams = presenceStreams.get(selectedId);
        if (streams) {
          streams.delete(body.client);
          if (!streams.size) presenceStreams.delete(selectedId);
        }
      }
      leavePresence(context, body.client, body.defer !== false && !result);
      return send(res, 200, { ok: true });
    }
    if (route === '/api/close' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
      finish({ status: 'closed', text: String(body.reason || `Review ${selectedId} was closed.`).slice(0, 2000), superseded: !!body.superseded }, context);
      return send(res, 200, { ok: true });
    }
    if (route === '/api/image' && req.method === 'POST') {
      if (result) return send(res, 409, { error: 'Review is finished' });
      const ext = IMAGE_TYPES[String(req.headers['content-type'] || '').split(';')[0].trim()];
      if (!ext) return send(res, 415, { error: 'Only PNG, JPEG, GIF or WebP images' });
      const buf = await readBody(req, core.LIMITS.imageBytes);
      const name = `img-${Date.now()}${crypto.randomInt(100, 999)}.${ext}`;
      fs.writeFileSync(path.join(context.imgDir, name), buf, { mode: 0o600 });
      return send(res, 200, { name, file: path.join(context.imgDir, name) });
    }
    const img = route.match(/^\/api\/image\/(img-\d+\.(png|jpg|gif|webp))$/);
    if (img && req.method === 'GET') {
      const f = path.join(context.imgDir, img[1]);
      if (!fs.existsSync(f)) return send(res, 404, { error: 'Not found' });
      const type = Object.keys(IMAGE_TYPES).find(k => IMAGE_TYPES[k] === img[2]);
      return send(res, 200, fs.readFileSync(f), type);
    }
    if (route === '/api/decision' && req.method === 'POST') {
      if (selectedMeta.kind === 'explain') return send(res, 400, { error: 'Use the explain Done action.' });
      if (result) return send(res, 409, { error: 'Review is finished', result });
      const body = JSON.parse((await readBody(req, core.LIMITS.bodyBytes)).toString('utf8'));
      const r = submit(body, context);
      return send(res, 200, finish(r, context));
    }
    if (route === '/api/wait' && req.method === 'GET') {
      if (result) return send(res, 200, result);
      const deferred = core.readJson(path.join(selectedDir, 'deferred.json'));
      if (deferred) return send(res, 200, deferred);
      const sec = Math.min(Math.max(Number(url.searchParams.get('timeout')) || 60, 1), 3600);
      let done = false;
      const reply = r => { if (done) return; done = true; clearTimeout(t); clearInterval(poll); waiters.delete(reply); send(res, 200, r); };
      const t = setTimeout(() => reply({ status: 'pending' }), sec * 1000);
      const poll = setInterval(() => {
        const saved = core.readJson(path.join(selectedDir, 'result.json')) || core.readJson(path.join(selectedDir, 'deferred.json'));
        if (saved) reply(saved);
      }, 500);
      if (selectedId === id) waiters.add(reply);
      req.on('close', () => { if (!done) { done = true; clearTimeout(t); clearInterval(poll); waiters.delete(reply); } });
      return;
    }
    return send(res, 404, { error: 'Not found' });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const okHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!okHosts.includes(req.headers.host)) return send(res, 403, { error: 'Bad host' });
      const origin = req.headers.origin;
      if (origin && !okHosts.map(h => `http://${h}`).includes(origin)) return send(res, 403, { error: 'Bad origin' });
      if (req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'Cross-site request' });
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      if (url.pathname.startsWith('/api/')) {
        if (!safeEqual(req.headers['x-thinklink-token'], meta.token)) return send(res, 401, { error: 'Bad token' });
        return await api(req, res, url);
      }
      if (url.pathname === '/favicon.ico') return send(res, 204, '');
      if (req.method === 'GET' && url.pathname.startsWith('/explain/')) {
        const relative = url.pathname.slice('/explain/'.length) || 'index.html';
        if (!/^[\w./-]+$/.test(relative) || relative.split('/').some(part => part === '..' || part === '.')) {
          return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
        }
        const file = path.join(EXPLAIN_DIR, ...relative.split('/'));
        const type = EXPLAIN_TYPES[path.extname(file).toLowerCase()];
        if (!type || !fs.existsSync(file)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
        const root = fs.realpathSync(EXPLAIN_DIR), real = fs.realpathSync(file);
        if (!real.startsWith(root + path.sep) || !fs.statSync(real).isFile()) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
        return send(res, 200, fs.readFileSync(real), type, { 'Content-Security-Policy': EXPLAIN_CSP });
      }
      const s = req.method === 'GET' && statics[url.pathname];
      if (s) return send(res, 200, s[0], s[1]);
      return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    } catch (e) {
      if (!res.headersSent) send(res, e.status || 400, { error: e.message });
    }
  });
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;

  // One cheap check every 30 s: heartbeat loss and idle limit.
  const ticker = setInterval(() => {
    const now = Date.now();
    if (now - Math.max(startedAt, lastBeat) > cfg.idleExitSec * 1000) {
      for (const entry of fs.readdirSync(core.reviewsDir())) {
        if (!/^[a-z]-[a-f0-9]{8,32}$/.test(entry)) continue;
        const reviewDir = core.reviewDir(entry);
        const reviewMeta = core.readJson(path.join(reviewDir, 'review.json'));
        if (reviewMeta && reviewMeta.port === port && reviewMeta.pid === process.pid) {
          defer({ id: entry, dir: reviewDir }, `the dashboard stopped after ${Math.round(cfg.idleExitSec / 60)} minutes with no activity.`);
        }
      }
      for (const streams of presenceStreams.values()) for (const stream of streams.values()) stream.end();
      clearInterval(ticker);
      server.close(() => exit());
    }
  }, opts.tickMs || 30_000);

  return new Promise((resolve, reject) => {
    server.once('error', e => { clearInterval(ticker); reject(e); });
    server.listen(opts.port || 0, '127.0.0.1', () => {
      port = server.address().port;
      meta.port = port;
      meta.pid = process.pid;
      meta.dashboard = 1;
      meta.url = `http://127.0.0.1:${port}${meta.kind === 'explain' ? '/explain/' : '/'}#t=${meta.token}`;
      core.writeJson(metaFile, meta);
      resolve({ server, port, url: meta.url, close: () => { clearInterval(ticker); server.close(); } });
    });
  });
}

module.exports = { createReviewServer };
