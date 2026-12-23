'use strict';
// Client side: start or attach to a review server, wait for the decision, launch the browser.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const core = require('./core');

const BIN = path.join(__dirname, '..', 'bin', 'thinklink.js');

function request(meta, method, route, { body, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: meta.port, method, path: route,
      headers: { 'x-thinklink-token': meta.token, 'x-thinklink-review': meta.id, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') }); }
        catch (e) { reject(e); }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function getMeta(id) { return core.readJson(path.join(core.reviewDir(id), 'review.json')); }
function getResult(id) { return core.readJson(path.join(core.reviewDir(id), 'result.json')); }
function getDeferred(id) { return core.readJson(path.join(core.reviewDir(id), 'deferred.json')); }

function reviewUrl(meta) {
  const url = new URL(meta.url);
  url.pathname = meta.kind === 'explain' ? '/explain/' : '/';
  const fragment = new URLSearchParams(url.hash.slice(1));
  fragment.set('review', meta.id);
  url.hash = fragment.toString();
  return url.href;
}

/** True when a ping comes from a dashboard running the installed protocol, code and pages. */
function currentDashboard(ping) {
  return ping.status === 200 && ping.json.protocol === core.DASHBOARD_PROTOCOL && ping.json.build === core.dashboardBuild();
}

async function isAlive(meta) {
  if (!meta || !meta.port) return false;
  try {
    const ping = await request(meta, 'GET', '/api/ping', { timeoutMs: 1500 });
    return currentDashboard(ping);
  } catch { return false; }
}

function launchBrowser(url) {
  const pref = process.env.THINKLINK_BROWSER || '';
  if (/^(none|print|vscode)$/i.test(pref)) return false;
  let cmd, args;
  if (pref) { cmd = pref; args = [url]; }
  else if (process.platform === 'win32') { cmd = 'rundll32.exe'; args = ['url.dll,FileProtocolHandler', url]; }
  else if (process.platform === 'darwin') { cmd = 'open'; args = [url]; }
  else { cmd = 'xdg-open'; args = [url]; }
  try {
    const p = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    p.on('error', () => {});
    p.unref();
    return true;
  } catch { return false; }
}

async function startServer(id) {
  const metaFile = path.join(core.reviewDir(id), 'review.json');
  const before = core.readJson(metaFile) || {};
  const checked = new Set();
  for (const entry of fs.readdirSync(core.reviewsDir())) {
    if (!/^[a-z]-[a-f0-9]{8,32}$/.test(entry)) continue;
    const candidate = getMeta(entry);
    if (!candidate || candidate.dashboard !== 1 || !candidate.port || checked.has(candidate.port)) continue;
    checked.add(candidate.port);
    try {
      const ping = await request(candidate, 'GET', '/api/ping', { timeoutMs: 1500 });
      if (!currentDashboard(ping)) continue;
    } catch { continue; }
    const url = new URL(candidate.url);
    url.pathname = before.kind === 'explain' ? '/explain/' : '/';
    url.hash = new URLSearchParams({ t: candidate.token, review: id }).toString();
    const attached = { ...before, port: candidate.port, pid: candidate.pid, token: candidate.token, dashboard: 1, url: url.href };
    core.writeJson(metaFile, attached);
    return attached;
  }
  const oldPort = before.port;
  delete before.port; delete before.pid; delete before.url;
  core.writeJson(metaFile, before);
  // Reuse the old port when possible: the page keeps its draft in localStorage, which is per port.
  const child = spawn(process.execPath, ['--max-old-space-size=48', BIN, 'serve', id], {
    detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, THINKLINK_PORT: oldPort ? String(oldPort) : '' },
  });
  child.unref();
  const until = Date.now() + 8000;
  while (Date.now() < until) {
    const m = core.readJson(metaFile);
    if (m && m.port) return m;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error(`Review server for ${id} did not start`);
}

/**
 * Open a review or attach to a live one with the same id.
 * Returns { id, url, attached, result }.
 */
async function openReview({ id, content, title, kind = 'doc', explainState, prev, previousReview, session, sessionTitle, harness, cwd, sessionCwd, source, baseDir, open = true }) {
  if (baseDir !== undefined) {
    if (typeof baseDir !== 'string' || !baseDir.trim()) throw new Error('--base-dir requires a project folder');
    baseDir = path.resolve(baseDir);
    if (!fs.statSync(baseDir).isDirectory()) throw new Error('--base-dir must be a folder');
  }
  core.cleanupOld();
  id = id || core.newId('r');
  const dir = core.reviewDir(id);
  fs.rmSync(path.join(dir, 'hidden.json'), { force: true });
  const existing = core.readJson(path.join(dir, 'review.json'));
  if (existing) {
    const result = getResult(id);
    if (result) return { id, url: existing.url ? reviewUrl(existing) : existing.url, attached: true, result };
    if (await isAlive(existing)) return { id, url: reviewUrl(existing), attached: true, result: null };
  } else {
    if (previousReview !== undefined) {
      core.assertId(previousReview);
      const previous = getMeta(previousReview);
      const result = getResult(previousReview);
      if (!session || !previous || previous.session !== session || (previous.harness || '') !== (harness || '')
        || previous.kind !== kind || !result || result.status !== 'feedback') {
        throw new Error('The previous review must be feedback from the same session, harness and review type.');
      }
    }
    const sessionDir = core.sessionFolder(harness, session);
    core.mkdirp(path.join(dir, 'img'));
    fs.writeFileSync(path.join(dir, 'doc.md'), content, { mode: 0o600 });
    if (kind === 'explain') {
      if (!explainState) throw new Error('Explain state is required.');
      require('./explain').write(dir, explainState);
      core.writeJson(path.join(dir, 'explain-original.json'), explainState);
    }
    if (typeof prev === 'string' && prev !== content) fs.writeFileSync(path.join(dir, 'prev.md'), prev, { mode: 0o600 });
    core.writeJson(path.join(dir, 'review.json'), {
      id, token: crypto.randomBytes(16).toString('hex'), kind, title: title || (kind === 'plan' ? 'Plan review' : 'Review'),
      session: session || null, sessionTitle: sessionTitle || title, harness: harness || '',
      cwd: cwd || null, source: source || null,
      ...(sessionCwd ? { sessionCwd } : {}),
      ...(sessionDir ? { sessionDir } : {}),
      ...(previousReview ? { previousReview } : {}),
      ...(baseDir ? { baseDir } : {}), createdAt: new Date().toISOString(),
    });
  }
  const meta = await startServer(id);
  const url = reviewUrl(meta);
  const launched = open ? launchBrowser(url) : false;
  return { id, url, attached: false, launched, result: null };
}

async function reopenReview(id, open = true) {
  const existing = getMeta(id);
  if (!existing) throw new Error(`Review ${id} does not exist.`);
  fs.rmSync(path.join(core.reviewDir(id), 'hidden.json'), { force: true });
  const meta = await isAlive(existing) ? existing : await startServer(id);
  const result = getResult(id);
  if (existing.kind === 'explain' && (!result || result.status === 'done')) {
    const resumed = await request(meta, 'POST', '/api/explain/resume', { body: {} });
    if (resumed.status !== 200) throw new Error(resumed.json.error || `HTTP ${resumed.status}`);
  }
  const url = reviewUrl(meta);
  if (open) launchBrowser(url);
  return { id, url };
}

/** Wait up to `seconds` for a decision or a deferral. */
async function waitForResult(id, seconds) {
  const done = getResult(id);
  if (done) return done;
  const deferred = getDeferred(id);
  if (deferred) return deferred;
  const meta = getMeta(id);
  if (!meta) return { status: 'closed', text: `Review ${id} does not exist.` };
  try {
    const r = await request(meta, 'GET', `/api/wait?timeout=${Math.max(1, Math.floor(seconds))}`, { timeoutMs: (seconds + 15) * 1000 });
    if (r.status === 200 && r.json) return r.json;
  } catch { /* server gone; check the result file below */ }
  return getResult(id) || getDeferred(id) || { status: 'deferred', text: `Review ${id}: the server is not running. No decision was made. Reopen it later with thinklink reopen ${id}.` };
}

async function closeReview(id, reason, superseded = false) {
  const meta = getMeta(id);
  if (await isAlive(meta)) {
    try { await request(meta, 'POST', '/api/close', { body: { reason, superseded } }); } catch { /* ignore */ }
  }
}

module.exports = { openReview, reopenReview, waitForResult, closeReview, isAlive, getMeta, getResult, getDeferred, launchBrowser, request };
