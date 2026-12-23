'use strict';
// End-to-end: real detached servers, real hook processes. No browser (THINKLINK_BROWSER=none).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync, spawn } = require('node:child_process');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'thinklink-test-'));
const COPILOT_HOME = path.join(HOME, 'copilot');
process.env.THINKLINK_HOME = path.join(HOME, 'data');
process.env.THINKLINK_BROWSER = 'none';
process.env.COPILOT_HOME = COPILOT_HOME;
const BIN = path.join(__dirname, '..', 'bin', 'thinklink.js');
const review = require('../lib/review');
const core = require('../lib/core');
core.writeJson(path.join(core.home(), 'config.json'), { closeGraceSec: 0.15 });

function cli(args, input, cwd) {
  const r = spawnSync(process.execPath, [BIN, ...args], { input, cwd, encoding: 'utf8', env: process.env, timeout: 30000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
function hookAsync(harness, ev, budget = 2) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [BIN, 'hook', harness, '--budget', String(budget)], { env: process.env });
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.on('close', code => resolve({ code, json: JSON.parse(out || 'null') }));
    p.stdin.end(JSON.stringify(ev));
  });
}
function raw(port, opts, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, ...opts }, res => {
      let d = ''; res.on('data', c => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, body: d, headers: res.headers }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const decide = (meta, body) => review.request(meta, 'POST', '/api/decision', { body });
const lastId = () => fs.readdirSync(core.reviewsDir()).map(n => [n, fs.statSync(path.join(core.reviewsDir(), n)).mtimeMs]).sort((a, b) => b[1] - a[1])[0][0];

test.after(async () => {
  for (const n of fs.existsSync(core.reviewsDir()) ? fs.readdirSync(core.reviewsDir()) : []) {
    const m = review.getMeta(n);
    if (m && m.pid) { try { process.kill(m.pid); } catch { /* gone */ } }
  }
  fs.rmSync(HOME, { recursive: true, force: true });
});

test('explain requests and replies persist, reject stale scenes, and Done does not approve', async () => {
  const file = path.join(HOME, 'diagram.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, title: 'Flow', scenes: [
    { path: [], format: 'skeleton', elements: [{ id: 'step', type: 'rectangle', x: 10, y: 10 }] },
  ] }));
  const opened = cli(['explain-open', file, '--session', 'explain-session', '--no-browser']);
  assert.equal(opened.code, 0, opened.err);
  const id = opened.out.match(/Exploration (r-[a-f0-9]+)/)[1];
  const meta = review.getMeta(id);
  assert.match(meta.url, /\/explain\/#t=/);
  assert.equal((await raw(meta.port, { path: '/api/explain/state', headers: { host: `127.0.0.1:${meta.port}` } })).status, 401);
  assert.equal((await raw(meta.port, { path: '/api/explain/state', headers: { host: `127.0.0.1:${meta.port}`, origin: 'https://example.com', 'x-thinklink-token': meta.token } })).status, 403);
  const editor = await raw(meta.port, { path: '/explain/', headers: { host: `127.0.0.1:${meta.port}` } });
  assert.equal(editor.status, 200);
  assert.match(editor.headers['content-security-policy'], /connect-src 'self'/);
  assert.equal((await review.request(meta, 'GET', '/api/explain/state')).status, 200);
  const request = await review.request(meta, 'POST', '/api/explain/request', { body: { kind: 'drill-down', path: [], targetId: 'step' } });
  assert.equal(request.status, 200);
  assert.match(cli(['explain-wait', id, '--timeout', '1']).out, /^REQUEST/);
  const state = (await review.request(meta, 'GET', '/api/explain/state')).json;
  assert.equal(state.requests[0].scene.elements[0].id, 'step');
  const scene = { ...state.scenes[0], format: 'excalidraw' };
  assert.equal((await review.request(meta, 'POST', '/api/explain/scene', { body: scene })).status, 200);
  assert.equal((await review.request(meta, 'POST', '/api/explain/scene', { body: scene })).status, 409);
  const replyFile = path.join(HOME, 'reply.json');
  fs.writeFileSync(replyFile, JSON.stringify({ answer: 'Detail', scene: { path: ['step'], format: 'skeleton', elements: [] } }));
  const stale = cli(['explain-reply', id, request.json.id, replyFile]);
  assert.notEqual(stale.code, 0);
  assert.match(stale.err, /parent scene changed/);
  fs.writeFileSync(replyFile, JSON.stringify({ answer: 'The scene changed. Please request the detail again.' }));
  assert.equal(cli(['explain-reply', id, request.json.id, replyFile]).code, 0);
  assert.equal((await review.request(meta, 'POST', '/api/decision', { body: { action: 'done' } })).status, 400);
  assert.equal((await review.request(meta, 'POST', '/api/explain/done', { body: {} })).json.status, 'done');
  assert.match(cli(['explain-wait', id, '--timeout', '1']).out, /^DONE/);
  assert.ok(fs.existsSync(path.join(core.reviewDir(id), 'explain-original.json')));
});

test('Done keeps diagrams editable and reopening or a new request resumes the exploration', async () => {
  const diagram = require('../lib/explain').initialState({ version: 1, title: 'Completed edits', scenes: [
    { path: [], format: 'skeleton', elements: [{ id: 'step', type: 'rectangle', x: 10, y: 10 }] },
    { path: ['step'], format: 'skeleton', elements: [{ id: 'detail', type: 'rectangle', x: 20, y: 20 }] },
  ] });
  const opened = await review.openReview({ kind: 'explain', explainState: diagram, content: '# Completed edits', session: 'completed-edits', open: false });
  let meta = review.getMeta(opened.id);
  const original = fs.readFileSync(path.join(core.reviewDir(opened.id), 'explain-original.json'), 'utf8');
  const result = await review.request(meta, 'POST', '/api/explain/done', { body: {} });
  assert.equal(result.json.status, 'done');
  const scene = { ...diagram.scenes[0], format: 'excalidraw', userChanged: true,
    elements: [{ id: 'step', type: 'rectangle', x: 100, y: 10 }] };
  const saved = await review.request(meta, 'POST', '/api/explain/scene', { body: scene });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.revision, 1);
  assert.equal((await review.request(meta, 'POST', '/api/explain/scene', { body: scene })).status, 409);
  assert.deepEqual((await review.request(meta, 'GET', '/api/explain/next')).json, result.json);
  assert.equal((await review.request(meta, 'POST', '/api/explain/request', { body: {} })).status, 400);
  assert.deepEqual(review.getResult(opened.id), result.json, 'invalid requests must not resume the exploration');
  await review.reopenReview(opened.id, false);
  meta = review.getMeta(opened.id);
  const reopened = (await review.request(meta, 'GET', '/api/explain/state')).json;
  assert.equal(reopened.scenes[0].elements[0].x, 100);
  const detail = { ...reopened.scenes[1], format: 'excalidraw', userChanged: true,
    elements: [{ id: 'detail', type: 'rectangle', x: 200, y: 20 }] };
  assert.equal((await review.request(meta, 'POST', '/api/explain/scene', { body: detail })).status, 200);
  assert.equal(review.getResult(opened.id), null);
  assert.equal((await review.request(meta, 'GET', '/api/explain/next')).json.status, 'pending');
  await review.request(meta, 'POST', '/api/explain/done', { body: {} });
  const question = await review.request(meta, 'POST', '/api/explain/request', { body: {
    kind: 'question', path: [], targetId: null, question: 'Clarify the saved change.',
  } });
  assert.equal(question.status, 200);
  assert.equal(review.getResult(opened.id), null);
  assert.equal((await review.request(meta, 'GET', '/api/explain/next')).json.request.id, question.json.id);
  assert.equal(question.json.scene.elements[0].x, 100);
  assert.match(cli(['explain-wait', opened.id, '--timeout', '1']).out, /^REQUEST/);
  await review.request(meta, 'POST', '/api/explain/done', { body: {} });
  assert.equal((await review.request(meta, 'POST', '/api/explain/reply', { body: {
    id: question.json.id, answer: 'The saved change moves the box.',
    redraw: { path: [], format: 'skeleton',
      elements: [{ id: 'step', type: 'rectangle', x: 100, y: 40 }] },
  } })).status, 200, 'a reply already in progress is accepted while paused');
  assert.equal((await review.request(meta, 'POST', '/api/explain/redraw', { body: {
    id: question.json.id, revision: 1, replace: true, removedScenes: [],
  } })).status, 200, 'a confirmed redraw remains available after Done');
  const drill = await review.request(meta, 'POST', '/api/explain/request', { body: {
    kind: 'drill-down', path: ['step'], targetId: 'detail',
  } });
  assert.equal(drill.status, 200);
  assert.equal((await review.request(meta, 'POST', '/api/explain/reply', { body: {
    id: drill.json.id, answer: 'More detail.', scene: {
      path: ['step', 'detail'], format: 'skeleton', elements: [],
    },
  } })).status, 200);
  assert.equal((await review.request(meta, 'GET', '/api/explain/state')).json.scenes.length, 3);
  await review.request(meta, 'POST', '/api/close', { body: { reason: 'Closed explicitly.' } });
  await review.reopenReview(opened.id, false);
  assert.equal(review.getResult(opened.id).status, 'closed');
  for (const route of ['scene', 'request', 'reply', 'redraw', 'resume']) {
    assert.equal((await review.request(meta, 'POST', `/api/explain/${route}`, { body: {} })).status, 409, 'explicitly closed explorations stay closed');
  }
  assert.equal(fs.readFileSync(path.join(core.reviewDir(opened.id), 'explain-original.json'), 'utf8'), original);
});

test('CLI redraw replies stage an update and the browser applies it without replacing the original file', async () => {
  const diagram = require('../lib/explain').initialState({ version: 1, title: 'Redraw', scenes: [
    { path: [], format: 'skeleton', elements: [{ id: 'step', type: 'rectangle', x: 10, y: 10 }] },
  ] });
  const opened = await review.openReview({ kind: 'explain', explainState: diagram, content: '# Redraw', session: 'redraw-session', open: false });
  const meta = review.getMeta(opened.id);
  const original = fs.readFileSync(path.join(core.reviewDir(opened.id), 'explain-original.json'), 'utf8');
  const question = await review.request(meta, 'POST', '/api/explain/request', { body: {
    kind: 'question', path: [], targetId: null, question: 'Redraw with a vertical layout.',
  } });
  const file = path.join(HOME, 'redraw-reply.json');
  fs.writeFileSync(file, JSON.stringify({ answer: 'Vertical layout ready.', redraw: {
    path: [], format: 'skeleton', elements: [{ id: 'step', type: 'rectangle', x: 10, y: 200 }],
  } }));
  const reply = cli(['explain-reply', opened.id, question.json.id, file]);
  assert.equal(reply.code, 0, reply.err);
  const staged = (await review.request(meta, 'GET', '/api/explain/state')).json;
  assert.equal(staged.requests[0].redraw.status, 'pending');
  assert.equal(staged.scenes[0].elements[0].y, 10);
  const applied = await review.request(meta, 'POST', '/api/explain/redraw', { body: { id: question.json.id, revision: 0 } });
  assert.equal(applied.status, 200);
  assert.equal(applied.json.scenes[0].elements[0].y, 200);
  assert.equal(applied.json.requests[0].redraw.status, 'applied');
  assert.equal(fs.readFileSync(path.join(core.reviewDir(opened.id), 'explain-original.json'), 'utf8'), original);
  await review.request(meta, 'POST', '/api/explain/done', { body: {} });
  assert.equal((await review.request(meta, 'POST', '/api/explain/redraw', { body: { id: question.json.id, revision: 1 } })).status, 409);
});

test('explain-reopen chooses the latest exploration in the exact session and harness', async () => {
  const diagram = require('../lib/explain').initialState({ version: 1, title: 'Flow', scenes: [
    { path: [], format: 'skeleton', elements: [{ id: 'step', type: 'rectangle', x: 10, y: 10 }] },
  ] });
  const open = async (session, harness, kind = 'explain') => {
    const r = await review.openReview({ kind, explainState: kind === 'explain' ? diagram : undefined,
      content: '# Test', session, harness, open: false });
    const meta = review.getMeta(r.id);
    return { ...r, meta };
  };
  const old = await open('same-session', 'copilot');
  const latest = await open('same-session', 'copilot');
  const otherSession = await open('other-session', 'copilot');
  const otherHarness = await open('same-session', 'claude');
  const doc = await open('same-session', 'copilot', 'doc');
  for (const [index, item] of [old, latest, otherSession, otherHarness, doc].entries()) {
    item.meta.createdAt = `2026-01-0${index + 1}T00:00:00.000Z`;
    core.writeJson(path.join(core.reviewDir(item.id), 'review.json'), item.meta);
  }
  const uuid = '11111111-2222-4333-8444-555555555555';
  const contextPath = cli(['path', '--request', uuid]).out.trim();
  const event = { sessionId: 'same-session', toolArgs: { command: `node "${BIN}" path --request ${uuid}` } };
  assert.equal(cli(['hook', 'copilot'], JSON.stringify(event)).code, 0);
  const reopened = cli(['explain-reopen', '--context', contextPath, '--no-browser']);
  assert.equal(reopened.code, 0, reopened.err);
  assert.match(reopened.out, new RegExp(`Exploration ${latest.id} `));
  assert.match(reopened.out, /Status: PENDING/);
  core.writeJson(path.join(core.reviewDir(latest.id), 'deferred.json'), { status: 'deferred' });
  const reconnect = spawn(process.execPath, [BIN, 'explain-reopen', '--context', contextPath], { env: process.env });
  let output = '';
  reconnect.stdout.on('data', data => { output += data; });
  const completed = new Promise(resolve => reconnect.on('close', resolve));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await review.request(review.getMeta(latest.id), 'POST', '/api/heartbeat', { body: { client: 'reconnect-test' } })).status, 200);
  assert.equal(await completed, 0);
  assert.match(output, /Status: PENDING/);
  core.writeJson(path.join(core.reviewDir(latest.id), 'result.json'), { status: 'done' });
  assert.match(cli(['explain-reopen', '--session', 'same-session', '--harness', 'copilot', '--no-browser']).out, /Status: PENDING/);
  assert.equal(review.getResult(latest.id), null);
  assert.match(cli(['explain-reopen', '--session', 'absent', '--harness', 'copilot', '--no-browser']).err, /No exploration was found/);
  assert.match(cli(['explain-reopen', '--session', 'same-session', '--no-browser']).err, /session ID and harness/);
  assert.match(cli(['explain-reopen', '--context', path.join(HOME, 'missing'), '--no-browser']).err, /session ID and harness/);
});

test('open + wait: approve with LGTM comment', async () => {
  const file = path.join(HOME, 'a.md');
  fs.writeFileSync(file, '# Status\n- done: x\n- left: y');
  const o = cli(['open', file, '--session', 'cli-session']);
  assert.equal(o.code, 0, o.err);
  const id = o.out.match(/Review (r-[a-f0-9]+)/)[1];
  assert.match(cli(['wait', id, '--timeout', '1']).out, /^PENDING/);
  const meta = review.getMeta(id);
  assert.match(meta.url, /^http:\/\/127\.0\.0\.1:\d+\/#t=[a-f0-9]+(?:&review=r-[a-f0-9]+)?$/);
  const r = await decide(meta, { action: 'done', comments: [{ path: ['Status'], quote: 'x', text: 'LGTM' }] });
  assert.equal(r.json.status, 'approved');
  assert.match(cli(['wait', id]).out, /^APPROVED\n/);
});

test('emoji comments survive feedback without changing approval rules', async () => {
  const first = await review.openReview({ content: '# Plan\nFirst step', session: 'emoji-feedback', open: false });
  const feedback = await decide(review.getMeta(first.id), {
    action: 'done', comments: [{ path: ['Plan'], quote: 'First step', text: 'Check this ⚠️ 🤔' }], overall: 'More detail 💡',
  });
  assert.equal(feedback.json.status, 'feedback');
  assert.match(feedback.json.text, /Check this ⚠️ 🤔/);
  assert.match(feedback.json.text, /More detail 💡/);
  const second = await review.openReview({ content: '# Plan', session: 'emoji-approval', open: false });
  assert.equal((await decide(review.getMeta(second.id), { action: 'done', overall: '👍' })).json.status, 'approved');
});

test('closing the last review tab defers the wait without deciding, and permits resuming', async () => {
  const opened = await review.openReview({ content: '# Deferred', session: 'defer-session', open: false });
  const meta = review.getMeta(opened.id);
  const heartbeat = client => review.request(meta, 'POST', '/api/heartbeat', { body: { client } });
  const leave = (client, defer = true) => review.request(meta, 'POST', '/api/bye', { body: { client, defer } });
  await heartbeat('tab-a');
  await heartbeat('tab-b');
  await leave('tab-a');
  await new Promise(r => setTimeout(r, 350));
  assert.equal((await review.waitForResult(opened.id, 1)).status, 'pending', 'another open tab keeps the review active');
  await leave('tab-b');
  await heartbeat('tab-c');
  await new Promise(r => setTimeout(r, 350));
  assert.equal((await review.waitForResult(opened.id, 1)).status, 'pending', 'a quick reload cancels deferral');
  const waiting = review.waitForResult(opened.id, 4);
  await leave('tab-c');
  assert.equal((await waiting).status, 'deferred');
  assert.equal(review.getResult(opened.id), null, 'deferral is not a decision');
  assert.match(cli(['wait', opened.id, '--timeout', '1']).out, /^DEFERRED/);
  assert.equal((await review.request(meta, 'GET', '/api/sessions')).json.find(s => s.id === opened.id).status, 'deferred');
  const reopened = cli(['reopen', opened.id, '--no-browser']);
  assert.equal(reopened.code, 0, reopened.err);
  await heartbeat('tab-d');
  assert.equal((await review.waitForResult(opened.id, 1)).status, 'pending');
  await decide(meta, { action: 'done' });
  assert.equal((await review.waitForResult(opened.id, 1)).status, 'approved');
});

test('deferred plan hook stops without approval and resumes the same review', async () => {
  const ev = { session_id: 'defer-plan', cwd: HOME, tool_name: 'ExitPlanMode', tool_input: { plan: '# Deferred plan' } };
  const waiting = hookAsync('claude', ev, 20);
  await new Promise(r => setTimeout(r, 700));
  const id = lastId(), meta = review.getMeta(id);
  await review.request(meta, 'POST', '/api/heartbeat', { body: { client: 'plan-tab' } });
  await review.request(meta, 'POST', '/api/bye', { body: { client: 'plan-tab' } });
  const response = (await waiting).json.hookSpecificOutput;
  assert.equal(response.permissionDecision, 'deny');
  assert.match(response.permissionDecisionReason, /deferred.*no decision was made/i);
  assert.match(response.permissionDecisionReason, /Do not implement the plan/);
  assert.equal(review.getResult(id), null);
  assert.equal((await hookAsync('claude', ev, 1)).json.hookSpecificOutput.permissionDecision, 'deny');
  await review.request(meta, 'POST', '/api/heartbeat', { body: { client: 'plan-tab-again' } });
  const continued = hookAsync('claude', ev, 20);
  await new Promise(r => setTimeout(r, 300));
  await decide(meta, { action: 'done' });
  assert.equal((await continued).json.hookSpecificOutput.permissionDecision, 'allow');
  const codex = require('../lib/hooks').ADAPTERS.codex.reply({ type: 'deferred', id, url: meta.url });
  assert.match(codex.systemMessage, /no decision was made/i);
});

test('review presence tracks disconnected streams and ignores a session switch', async () => {
  const opened = await review.openReview({ content: '# Presence', session: 'presence-session', open: false });
  const meta = review.getMeta(opened.id);
  const host = `127.0.0.1:${meta.port}`;
  assert.equal((await raw(meta.port, { path: '/api/presence?client=tab-one', headers: { host } })).status, 401);
  function connect(client) {
    return new Promise((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port: meta.port, path: `/api/presence?client=${client}`,
        headers: { 'x-thinklink-token': meta.token, 'x-thinklink-review': opened.id } }, response => {
        response.once('data', () => resolve(request));
      });
      request.on('error', reject);
    });
  }
  const first = await connect('tab-one');
  const second = await connect('tab-two');
  await review.request(meta, 'POST', '/api/bye', { body: { client: 'tab-one', defer: false } });
  first.destroy();
  await new Promise(r => setTimeout(r, 350));
  assert.equal(review.getDeferred(opened.id), null);
  const waiting = review.waitForResult(opened.id, 4);
  second.destroy();
  assert.equal((await waiting).status, 'deferred');
  assert.equal(review.getResult(opened.id), null);
  const resumed = await connect('tab-three');
  assert.equal(review.getDeferred(opened.id), null);
  await decide(meta, { action: 'done' });
  resumed.destroy();
});

test('idle dashboard preserves pending review and can be reopened', async () => {
  const { createReviewServer } = require('../lib/server');
  const id = core.newId('r'), dir = core.reviewDir(id);
  core.mkdirp(path.join(dir, 'img'));
  fs.writeFileSync(path.join(dir, 'doc.md'), '# Idle');
  core.writeJson(path.join(dir, 'review.json'), { id, token: 'test-token', session: 'idle-session', kind: 'doc', createdAt: new Date().toISOString() });
  const config = path.join(core.home(), 'config.json');
  core.writeJson(config, { closeGraceSec: 0.15, idleExitSec: 0.15 });
  let exited;
  const done = new Promise(resolve => { exited = resolve; });
  try { await createReviewServer(id, { tickMs: 30, exit: exited }); }
  finally { core.writeJson(config, { closeGraceSec: 0.15 }); }
  await done;
  assert.equal(review.getResult(id), null);
  assert.equal((await review.waitForResult(id, 1)).status, 'deferred');
  const reopened = cli(['reopen', id, '--no-browser']);
  assert.equal(reopened.code, 0, reopened.err);
  const meta = review.getMeta(id);
  assert.ok(await review.isAlive(meta));
  assert.equal((await review.request(meta, 'GET', '/api/doc')).json.doc, '# Idle');
  await review.request(meta, 'POST', '/api/heartbeat', { body: { client: 'idle-return' } });
  await decide(meta, { action: 'done' });
  assert.equal((await review.waitForResult(id, 1)).status, 'approved');
});

test('new reviews do not attach to an older dashboard protocol or build', async () => {
  for (const ping of [{ ok: true, dashboard: 1 }, { ok: true, dashboard: 1, protocol: core.DASHBOARD_PROTOCOL, build: 'older-build' }]) {
    const legacy = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(ping));
    });
    await new Promise(resolve => legacy.listen(0, '127.0.0.1', resolve));
    const port = legacy.address().port, id = core.newId('r');
    core.mkdirp(core.reviewDir(id));
    fs.writeFileSync(path.join(core.reviewDir(id), 'doc.md'), '# Legacy');
    core.writeJson(path.join(core.reviewDir(id), 'review.json'), {
      id, token: 'legacy-token', dashboard: 1, port, url: `http://127.0.0.1:${port}/#t=legacy-token`,
      session: 'legacy-dashboard', kind: 'doc', createdAt: new Date().toISOString(),
    });
    try {
      const opened = await review.openReview({ content: '# New', session: 'new-dashboard', open: false });
      assert.notEqual(review.getMeta(opened.id).port, port, `must not reuse ${JSON.stringify(ping)}`);
      const fresh = (await review.request(review.getMeta(opened.id), 'GET', '/api/ping')).json;
      assert.equal(fresh.protocol, core.DASHBOARD_PROTOCOL);
      assert.equal(fresh.build, core.dashboardBuild());
      await review.reopenReview(id, false);
      assert.notEqual(review.getMeta(id).port, port);
      assert.equal((await review.request(review.getMeta(id), 'GET', '/api/ping')).json.build, core.dashboardBuild());
    } finally { await new Promise(resolve => legacy.close(resolve)); }
  }
});

test('server security: token, host, origin, body limit, image type', async () => {
  const { id } = await review.openReview({ content: '# Doc', open: false });
  const m = review.getMeta(id);
  const host = `127.0.0.1:${m.port}`;
  const headers = { host, 'x-thinklink-token': m.token, 'x-thinklink-review': id };
  assert.equal((await raw(m.port, { path: '/api/doc', headers: { host } })).status, 401);
  assert.equal((await raw(m.port, { path: '/api/doc', headers: { host, 'x-thinklink-token': 'bad' } })).status, 401);
  assert.equal((await raw(m.port, { path: '/api/doc', headers: { host: 'evil.com', 'x-thinklink-token': m.token } })).status, 403);
  assert.equal((await raw(m.port, { path: '/api/doc', headers: { host, origin: 'http://evil.com', 'x-thinklink-token': m.token } })).status, 403);
  const ok = await raw(m.port, { path: '/api/doc', headers });
  assert.equal(ok.status, 200);
  const page = await raw(m.port, { path: '/', headers: { host } });
  assert.match(page.body, /<script src="\/shared.js">/);
  assert.equal((await raw(m.port, { path: '/api/image', method: 'POST', headers: { ...headers, 'content-type': 'text/html' } }, '<x>')).status, 415);
  const big = Buffer.alloc(5 * 1024 * 1024 + 10);
  const r = await raw(m.port, { path: '/api/image', method: 'POST', headers: { ...headers, 'content-type': 'image/png' } }, big).catch(e => ({ status: e.code }));
  assert.ok(r.status === 413 || r.status === 'ECONNRESET' || r.status === 'EPIPE', String(r.status));
  const img = await raw(m.port, { path: '/api/image', method: 'POST', headers: { ...headers, 'content-type': 'image/png' } }, Buffer.from([137, 80, 78, 71]));
  const name = JSON.parse(img.body).name;
  const d = await decide(m, { action: 'done', images: [{ name, path: ['Doc'], caption: 'see this' }, { name: '../../etc/passwd' }] });
  assert.equal(d.json.status, 'feedback');
  assert.match(d.json.text, /## Screenshots/);
  assert.ok(!d.json.text.includes('passwd'), 'unknown image names are dropped');
});

test('copilot hook: ignores other tools, then wait → re-enter → feedback → approve', async () => {
  const sid = '11111111-2222-3333-4444-555555555555';
  fs.mkdirSync(path.join(COPILOT_HOME, 'session-state', sid), { recursive: true });
  fs.writeFileSync(path.join(COPILOT_HOME, 'session-state', sid, 'plan.md'), '# Plan\n## Step 1\nAdd cache');
  const base = { sessionId: sid, cwd: HOME, toolArgs: '{}' };

  assert.deepEqual((await hookAsync('copilot', { ...base, toolName: 'bash' })).json, {});

  const w = await hookAsync('copilot', { ...base, toolName: 'exit_plan_mode' }, 1);
  assert.equal(w.json.permissionDecision, 'deny');
  assert.match(w.json.permissionDecisionReason, /^Wait, I need more time\..*Call exit_plan_mode again now with the same plan/);
  const id = w.json.permissionDecisionReason.match(/review (p-[a-f0-9]+)/)[1];

  // Re-entry attaches to the same review; the user sends feedback while the hook waits.
  const pending = hookAsync('copilot', { ...base, toolName: 'exit_plan_mode' }, 20);
  await new Promise(r => setTimeout(r, 700));
  await decide(review.getMeta(id), { action: 'changes', comments: [{ path: ['Plan', 'Step 1'], quote: 'Add cache', text: 'Use Redis' }] });
  const f = await pending;
  assert.equal(f.json.permissionDecision, 'deny');
  assert.match(f.json.permissionDecisionReason, /§ Plan > Step 1 — "Add cache" → Use Redis/);
  assert.match(f.json.permissionDecisionReason, /call exit_plan_mode again with the full revised plan/);

  // Revised plan: new review shows a diff against the previous version; Done approves.
  fs.writeFileSync(path.join(COPILOT_HOME, 'session-state', sid, 'plan.md'), '# Plan\n## Step 1\nAdd Redis cache');
  const p2 = hookAsync('copilot', { ...base, toolName: 'exit_plan_mode' }, 20);
  await new Promise(r => setTimeout(r, 1200));
  const id2 = lastId();
  assert.notEqual(id2, id);
  const doc = await review.request(review.getMeta(id2), 'GET', '/api/doc');
  assert.match(doc.json.prevDiff, /-Add cache\n\+Add Redis cache/);
  assert.equal(doc.json.previousFeedback.id, id);
  assert.match(doc.json.previousFeedback.text, /§ Plan > Step 1 — "Add cache" → Use Redis/);
  const reentry = hookAsync('copilot', { ...base, toolName: 'exit_plan_mode' }, 1);
  assert.match((await reentry).json.permissionDecisionReason, new RegExp(id2));
  assert.equal(review.getMeta(id2).previousReview, id);
  await decide(review.getMeta(id2), { action: 'done' });
  assert.deepEqual((await p2).json, { permissionDecision: 'allow' });
});

test('manual revisions expose only their validated predecessor feedback and screenshots', async () => {
  const session = 'history-session', harness = 'copilot';
  const first = await review.openReview({ content: '# Original\nOld text', session, harness, open: false });
  const meta = review.getMeta(first.id);
  const headers = { host: `127.0.0.1:${meta.port}`, 'x-thinklink-token': meta.token, 'x-thinklink-review': first.id };
  const uploaded = await raw(meta.port, { path: '/api/image', method: 'POST', headers: { ...headers, 'content-type': 'image/png' } }, Buffer.from([137, 80, 78, 71]));
  const name = JSON.parse(uploaded.body).name;
  const extra = await raw(meta.port, { path: '/api/image', method: 'POST', headers: { ...headers, 'content-type': 'image/png' } }, Buffer.from([137, 80, 78, 71]));
  const extraName = JSON.parse(extra.body).name;
  await decide(meta, { action: 'changes', comments: [{ path: ['Original'], quote: 'Old text', text: 'Replace this' }],
    edited: '# Original\nNew text', images: [{ name, path: ['Original'], caption: 'Example' }], overall: 'Add tests' });
  const file = path.join(HOME, 'revision.md');
  fs.writeFileSync(file, '# Revised\nNew text');
  const opened = cli(['open', file, '--session', session, '--harness', harness, '--previous', first.id, '--no-browser']);
  assert.equal(opened.code, 0, opened.err);
  const id = opened.out.match(/Review (r-[a-f0-9]+)/)[1], revision = review.getMeta(id);
  const feedback = (await review.request(revision, 'GET', '/api/doc')).json.previousFeedback;
  assert.equal(feedback.id, first.id);
  assert.match(feedback.text, /Replace this/);
  assert.match(feedback.text, /-Old text\n\+New text/);
  assert.match(feedback.text, /Add tests/);
  assert.deepEqual(feedback.images, [name]);
  const revisionHeaders = { ...headers, 'x-thinklink-review': id };
  const route = `/api/previous-image/${name}`;
  assert.equal((await raw(meta.port, { path: route, headers: { host: headers.host } })).status, 401);
  const image = await raw(meta.port, { path: route, headers: revisionHeaders });
  assert.equal(image.status, 200);
  assert.equal(image.headers['content-type'], 'image/png');
  assert.equal((await raw(meta.port, { path: `/api/previous-image/${extraName}`, headers: revisionHeaders })).status, 404);
  const unrelated = await review.openReview({ content: '# Other', session: 'other-history', harness, open: false });
  assert.equal((await raw(meta.port, { path: route, headers: { ...headers, 'x-thinklink-review': unrelated.id } })).status, 404);
  fs.unlinkSync(path.join(core.reviewDir(first.id), 'img', name));
  const missing = await raw(meta.port, { path: route, headers: revisionHeaders });
  assert.equal(missing.status, 404);
  assert.match(JSON.parse(missing.body).error, /no longer available/);

  const pending = await review.openReview({ content: '# Pending', session, harness, open: false });
  const approved = await review.openReview({ content: '# Approved', session, harness, open: false });
  await decide(review.getMeta(approved.id), { action: 'done' });
  for (const [previousReview, options] of [
    ['r-00000000', {}], [pending.id, {}], [approved.id, {}], [first.id, { session: 'different' }],
    [first.id, { harness: 'claude' }], [first.id, { kind: 'plan' }], ['../bad', {}],
  ]) {
    const newId = core.newId('r');
    await assert.rejects(review.openReview({ id: newId, content: '# Bad', session, harness, previousReview, open: false, ...options }));
    assert.equal(fs.existsSync(core.reviewDir(newId)), false);
  }
});

test('superseded plan revisions retain the last decided feedback, not the pending revision', async () => {
  const { planFlow } = require('../lib/hooks');
  const options = { session: 'superseded-history', harness: 'claude', cwd: HOME, budgetSec: 1 };
  const original = await planFlow({ ...options, plan: '# Plan\nFirst' });
  assert.equal(original.type, 'wait');
  await decide(review.getMeta(original.id), { action: 'changes', overall: 'Keep this request' });
  assert.equal((await planFlow({ ...options, plan: '# Plan\nFirst' })).type, 'feedback');
  const pending = await planFlow({ ...options, plan: '# Plan\nSecond' });
  assert.equal(pending.type, 'wait');
  const newer = await planFlow({ ...options, plan: '# Plan\nThird' });
  assert.equal(newer.type, 'wait');
  assert.equal(review.getResult(pending.id).status, 'closed');
  assert.equal(review.getMeta(newer.id).previousReview, original.id);
  assert.match((await review.request(review.getMeta(newer.id), 'GET', '/api/doc')).json.previousFeedback.text, /Keep this request/);
  await decide(review.getMeta(newer.id), { action: 'done' });
  assert.equal((await planFlow({ ...options, plan: '# Plan\nThird' })).type, 'approved');
  const next = await planFlow({ ...options, plan: '# Unrelated plan' });
  assert.equal((await review.request(review.getMeta(next.id), 'GET', '/api/doc')).json.previousFeedback, null);
});

test('legacy plan history requires an exact previous document in the same session and harness', async () => {
  const options = { session: 'legacy-session', harness: 'copilot', kind: 'plan', open: false };
  const first = await review.openReview({ content: '# Original\nExact text', ...options });
  await decide(review.getMeta(first.id), { action: 'changes', overall: 'Original request' });
  const other = await review.openReview({ content: '# Original\nExact text', ...options, session: 'other-legacy' });
  await decide(review.getMeta(other.id), { action: 'changes', overall: 'Other session' });
  const revision = await review.openReview({ content: '# Revised', prev: '# Original\nExact text', ...options });
  const data = (await review.request(review.getMeta(revision.id), 'GET', '/api/doc')).json;
  assert.equal(data.previousFeedback.id, first.id);
  assert.match(data.previousFeedback.text, /Original request/);
  assert.doesNotMatch(data.previousFeedback.text, /Other session/);
  const noMatch = await review.openReview({ content: '# Revised again', prev: '# Different', ...options });
  assert.equal((await review.request(review.getMeta(noMatch.id), 'GET', '/api/doc')).json.previousFeedback, null);
  const manual = await review.openReview({ content: '# Unrelated', prev: '# Original\nExact text', session: options.session, harness: options.harness, open: false });
  assert.equal((await review.request(review.getMeta(manual.id), 'GET', '/api/doc')).json.previousFeedback, null);
  const duplicate = await review.openReview({ content: '# Original\nExact text', ...options });
  await decide(review.getMeta(duplicate.id), { action: 'changes', overall: 'Different request' });
  const ambiguous = await review.openReview({ content: '# Another revision', prev: '# Original\nExact text', ...options });
  assert.equal((await review.request(review.getMeta(ambiguous.id), 'GET', '/api/doc')).json.previousFeedback, null);
});

test('claude hook reply shape', async () => {
  const ev = { session_id: 'c1', cwd: HOME, hook_event_name: 'PreToolUse', tool_name: 'ExitPlanMode', tool_input: { plan: '# P\nstep' } };
  const p = hookAsync('claude', ev, 20);
  await new Promise(r => setTimeout(r, 1000));
  await decide(review.getMeta(lastId()), { action: 'done', overall: 'needs tests' });
  const r = (await p).json;
  assert.equal(r.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(r.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(r.hookSpecificOutput.permissionDecisionReason, /## Overall comment\nneeds tests/);
});

test('codex Stop hook: only plan mode with <proposed_plan>; block with feedback', async () => {
  assert.deepEqual((await hookAsync('codex', { session_id: 'x', cwd: HOME, permission_mode: 'default', last_assistant_message: '<proposed_plan>a</proposed_plan>' })).json, {});
  assert.deepEqual((await hookAsync('codex', { session_id: 'x', cwd: HOME, permission_mode: 'plan', last_assistant_message: 'a question?' })).json, {});
  const p = hookAsync('codex', { session_id: 'x', cwd: HOME, permission_mode: 'plan', stop_hook_active: false, last_assistant_message: 'Plan:\n<proposed_plan>\n# P\n- a\n</proposed_plan>' }, 20);
  await new Promise(r => setTimeout(r, 1000));
  await decide(review.getMeta(lastId()), { action: 'changes', overall: 'add rollback' });
  const r = (await p).json;
  assert.equal(r.decision, 'block');
  assert.match(r.reason, /add rollback/);
});

test('gemini hook reads plan_path and allows on approve', async () => {
  fs.writeFileSync(path.join(HOME, 'gplan.md'), '# G\n- step');
  const p = hookAsync('gemini', { session_id: 'g', cwd: HOME, tool_name: 'exit_plan_mode', tool_input: { plan_path: 'gplan.md' } }, 20);
  await new Promise(r => setTimeout(r, 1000));
  assert.match(fs.readFileSync(path.join(core.reviewDir(lastId()), 'doc.md'), 'utf8'), /# G/);
  await decide(review.getMeta(lastId()), { action: 'done', comments: [{ text: 'lgtm' }] });
  assert.deepEqual((await p).json, { decision: 'allow' });
});

test('off for a folder: hook passes through; bad input never crashes', async () => {
  const dir = fs.mkdtempSync(path.join(HOME, 'off-'));
  assert.match(cli(['off', '--cwd', dir]).out, /OFF/);
  assert.deepEqual((await hookAsync('claude', { session_id: 'o', cwd: dir, tool_name: 'ExitPlanMode', tool_input: { plan: 'x' } })).json, {});
  assert.match(cli(['on', '--cwd', dir]).out, /ON/);
  const bad = cli(['hook', 'copilot'], 'not json');
  assert.equal(bad.code, 0);
  assert.equal(bad.out, '{}');
});

test('installer is idempotent and uninstall removes only our entries', () => {
  const h = path.join(HOME, 'fakehome');
  fs.mkdirSync(path.join(h, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(h, '.claude', 'settings.json'), JSON.stringify({ model: 'x', hooks: { PreToolUse: [
    { matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] },
    { matcher: '.*', hooks: [{ type: 'command', command: 'node "old/bin/annotate.js" hook claude' }] },
  ] } }));
  fs.mkdirSync(path.join(h, '.claude', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(h, '.claude', 'commands', 'annotate.md'), 'legacy command');
  fs.mkdirSync(path.join(h, '.copilot', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(h, '.copilot', 'hooks', 'annotate.json'), JSON.stringify({
    version: 1, hooks: { preToolUse: [{ type: 'command', command: 'node "old/bin/annotate.js" hook copilot' }] },
  }));
  const saved = process.env.COPILOT_HOME;
  delete process.env.COPILOT_HOME;
  try {
    for (let i = 0; i < 2; i++) assert.equal(cli(['install', '--harness', 'copilot,claude,codex,cursor', '--home', h]).code, 0);
    const s = JSON.parse(fs.readFileSync(path.join(h, '.claude', 'settings.json'), 'utf8'));
    assert.equal(s.model, 'x');
    assert.equal(s.hooks.PreToolUse.length, 2, 'one user hook + one ThinkLink hook, no duplicates');
    assert.match(s.hooks.PreToolUse[1].hooks[0].command, /thinklink\.js/);
    for (const event of ['UserPromptSubmit', 'Stop']) assert.equal(s.hooks[event].length, 1, `one Claude ${event} hook`);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(h, '.codex', 'hooks.json'), 'utf8')).hooks).sort(), ['PreToolUse', 'Stop', 'UserPromptSubmit']);
    assert.match(fs.readFileSync(path.join(h, '.claude', 'commands', 'thinklink.md'), 'utf8'), /thinklink\.js" last --request/);
    assert.match(fs.readFileSync(path.join(h, '.codex', 'prompts', 'thinklink.md'), 'utf8'), /thinklink\.js" last --request/);
    const skill = fs.readFileSync(path.join(h, '.copilot', 'skills', 'thinklink', 'SKILL.md'), 'utf8');
    assert.doesNotMatch(skill, /last --request|{{LAST_REPLY_STEP}}/, 'Copilot hooks do not send reply text');
    assert.equal(fs.readFileSync(path.join(h, '.claude', 'commands', 'annotate.md'), 'utf8'), 'legacy command');
    assert.ok(fs.existsSync(path.join(h, '.claude', 'commands', 'thinklink.md')));
    assert.ok(fs.existsSync(path.join(h, '.copilot', 'hooks', 'thinklink.json')));
    assert.ok(!fs.existsSync(path.join(h, '.copilot', 'hooks', 'annotate.json')));
    assert.ok(fs.readFileSync(path.join(h, '.copilot', 'skills', 'thinklink', 'SKILL.md'), 'utf8').startsWith('---\nname: thinklink'));
    assert.ok(!fs.existsSync(path.join(h, '.cursor')), 'cursor needs --allow-cursor');
    cli(['uninstall', '--harness', 'copilot,claude,codex', '--home', h]);
    const u = JSON.parse(fs.readFileSync(path.join(h, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(u.hooks, { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] }] });
    assert.equal(JSON.parse(fs.readFileSync(path.join(h, '.codex', 'hooks.json'), 'utf8')).hooks, undefined);
    assert.ok(!fs.existsSync(path.join(h, '.copilot', 'hooks', 'thinklink.json')));
    assert.ok(fs.existsSync(path.join(h, '.claude', 'commands', 'annotate.md')));
  } finally { process.env.COPILOT_HOME = saved; }
});

test('reopening a legacy URL selects the review instead of the shared dashboard owner', async () => {
  const diagram = require('../lib/explain').initialState({ version: 1, title: 'Reopen target', scenes: [
    { path: [], format: 'skeleton', elements: [{ id: 'box', type: 'rectangle', x: 10, y: 10 }] },
  ] });
  const owner = await review.openReview({ content: '# Dashboard owner', session: 'url-owner', open: false });
  const target = await review.openReview({ kind: 'explain', explainState: diagram, content: '# Target', session: 'url-target', open: false });
  const meta = review.getMeta(target.id);
  assert.equal(review.getMeta(owner.id).port, meta.port);
  const ping = await review.request(meta, 'GET', '/api/ping');
  assert.notEqual(ping.json.id, target.id, 'the target uses another review dashboard');
  const oldUrl = new URL(meta.url);
  const hash = new URLSearchParams(oldUrl.hash.slice(1));
  hash.delete('review');
  oldUrl.hash = hash.toString();
  meta.url = oldUrl.href;
  core.writeJson(path.join(core.reviewDir(target.id), 'review.json'), meta);
  const reopened = await review.reopenReview(target.id, false);
  const selected = new URLSearchParams(new URL(reopened.url).hash.slice(1)).get('review');
  assert.equal(selected, target.id, 'the browser must select the requested review, not the dashboard owner');
  assert.equal((await review.request({ ...meta, id: selected }, 'GET', '/api/doc')).json.kind, 'explain');
  assert.equal((await review.openReview({ id: target.id, content: '# Target', open: false })).url, reopened.url);
});

test('session sidebar selects the latest review and routes feedback to the selected review only', async () => {
  const a = await review.openReview({ content: '# First', session: 'sidebar-a', harness: 'copilot', title: 'First task', open: false });
  await new Promise(resolve => setTimeout(resolve, 5));
  const a2 = await review.openReview({ content: '# Revised', session: 'sidebar-a', harness: 'copilot', title: 'First task revised', open: false });
  const b = await review.openReview({ content: '# Other', session: 'sidebar-b', harness: 'copilot', title: 'Other task', open: false });
  const meta = review.getMeta(a.id);
  assert.equal(review.getMeta(b.id).port, meta.port, 'reviews reuse one dashboard server');
  const headers = { host: `127.0.0.1:${meta.port}`, 'x-thinklink-token': meta.token, 'x-thinklink-review': b.id };
  const sessions = (await review.request(meta, 'GET', '/api/sessions')).json;
  assert.equal(sessions.filter(s => s.session === 'sidebar-a').length, 1);
  assert.equal(sessions.find(s => s.session === 'sidebar-a').id, a2.id);
  assert.ok(!JSON.stringify(sessions).includes(meta.token));
  assert.equal(JSON.parse((await raw(meta.port, { path: '/api/doc', headers })).body).doc, '# Other');
  const pending = review.waitForResult(b.id, 5);
  const sent = await raw(meta.port, { path: '/api/decision', method: 'POST', headers }, JSON.stringify({ action: 'changes', overall: 'Only task B' }));
  assert.equal(JSON.parse(sent.body).status, 'feedback');
  assert.match((await pending).text, /Only task B/);
  assert.equal(review.getResult(a.id), null);
  assert.equal(review.getResult(a2.id), null);
  assert.equal((await review.request(meta, 'GET', '/api/sessions')).status, 200);
  assert.equal((await raw(meta.port, { path: '/api/doc', headers: { ...headers, 'x-thinklink-review': '../../escape' } })).status, 400);

  const pendingA = review.waitForResult(a2.id, 10);
  const hidden = await review.request(meta, 'POST', '/api/sessions/hide', { body: { id: a2.id } });
  assert.equal(hidden.status, 200);
  assert.equal((await pendingA).status, 'deferred', 'removing a waiting review defers it, so the agent stops waiting');
  assert.ok(!(await review.request(meta, 'GET', '/api/sessions')).json.some(s => s.session === 'sidebar-a'), 'the session leaves the list');
  assert.equal((await review.request(meta, 'POST', '/api/sessions/hide', { body: { id: '../x' } })).status, 400);
  assert.ok(fs.existsSync(path.join(core.reviewDir(a2.id), 'doc.md')), 'files are kept until normal cleanup');
  await review.reopenReview(a2.id, false);
  assert.ok((await review.request(meta, 'GET', '/api/sessions')).json.some(s => s.id === a2.id), 'reopening shows the session again');
  await review.request(meta, 'POST', '/api/sessions/hide', { body: { id: a2.id } });
  await review.openReview({ content: '# Again', session: 'sidebar-a', harness: 'copilot', title: 'First task again', open: false });
  assert.ok((await review.request(meta, 'GET', '/api/sessions')).json.some(s => s.session === 'sidebar-a'), 'a new review in the session shows it again');
});

test('on-demand session bridge uses a unique request, not the folder', async () => {
  const request = '12345678-1234-1234-1234-123456789abc';
  const file = cli(['path', '--request', request]).out.trim();
  const sessionDir = path.join(COPILOT_HOME, 'session-state', 'actual-session');
  const otherSessionDir = path.join(COPILOT_HOME, 'session-state', 'other-session');
  const launcher = path.join(HOME, 'bridge-launcher');
  fs.mkdirSync(launcher);
  fs.mkdirSync(path.join(sessionDir, 'files'), { recursive: true });
  fs.mkdirSync(path.join(otherSessionDir, 'files'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'workspace.md'), '# Workspace details');
  fs.writeFileSync(path.join(sessionDir, 'files', 'session-detail.md'), '# Session artifact');
  fs.writeFileSync(path.join(sessionDir, 'files', 'session-link.md'), '# Session-relative link');
  fs.writeFileSync(path.join(otherSessionDir, 'files', 'other-only.md'), '# Other session private artifact');
  fs.writeFileSync(file, '# Bridge\n\nworkspace.md\n\nsession-detail.md\n\nfiles/session-link.md\n\nother-only.md');
  const missing = cli(['open', file], undefined, launcher);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /real session ID is required/);
  await hookAsync('copilot', {
    sessionId: 'actual-session', cwd: HOME, toolName: 'powershell',
    toolArgs: { command: `node "${BIN}" path --request ${request}` },
  });

  const opened = cli(['open', file], undefined, launcher);
  assert.equal(opened.code, 0, opened.err);
  const id = opened.out.match(/Review (r-[a-f0-9]+)/)[1];
  const meta = review.getMeta(id);
  assert.equal(meta.session, 'actual-session');
  assert.equal(meta.harness, 'copilot');
  const references = (await review.request(meta, 'GET', '/api/doc')).json.files;
  for (const [ref, expected] of [['workspace.md', '# Workspace details'], ['session-detail.md', '# Session artifact'], ['files/session-link.md', '# Session-relative link']]) {
    const response = await review.request(meta, 'GET', `/api/file/${references.find(f => f.ref === ref).id}`);
    assert.equal(response.status, 200, JSON.stringify(response.json));
    assert.equal(response.json.doc, expected);
  }
  assert.equal((await review.request(meta, 'GET', `/api/file/${references.find(f => f.ref === 'other-only.md').id}`)).status, 404, 'must not search another session');
  const unrelated = cli(['open', file, '--session', 'unrelated', '--harness', 'copilot'], undefined, launcher);
  assert.equal(unrelated.code, 0, unrelated.err);
  const unrelatedMeta = review.getMeta(unrelated.out.match(/Review (r-[a-f0-9]+)/)[1]);
  const unrelatedRef = (await review.request(unrelatedMeta, 'GET', '/api/doc')).json.files.find(f => f.ref === 'workspace.md');
  assert.equal((await review.request(unrelatedMeta, 'GET', `/api/file/${unrelatedRef.id}`)).status, 404, 'must not inherit a different session workspace from the sidecar');
  const fallbackFile = path.join(HOME, 'no-session-hook.md');
  fs.writeFileSync(fallbackFile, 'session-detail.md');
  const fallback = cli(['open', fallbackFile, '--session', 'actual-session', '--harness', 'copilot'], undefined, launcher);
  assert.equal(fallback.code, 0, fallback.err);
  const fallbackMeta = review.getMeta(fallback.out.match(/Review (r-[a-f0-9]+)/)[1]);
  const fallbackRef = (await review.request(fallbackMeta, 'GET', '/api/doc')).json.files[0];
  assert.equal((await review.request(fallbackMeta, 'GET', `/api/file/${fallbackRef.id}`)).json.doc, '# Session artifact');
});

test('thinklink entry point attaches session context', async () => {
  const request = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const bin = path.join(__dirname, '..', 'bin', 'thinklink.js');
  await hookAsync('copilot', {
    sessionId: 'context-session', cwd: HOME, toolName: 'powershell',
    toolArgs: { command: `node "${bin}" path --request ${request}` },
  });
  const sidecar = core.readJson(path.join(core.home(), 'inbox', `thinklink-${request}.md.context.json`));
  assert.equal(sidecar.session, 'context-session');
});

test('stop-hook reply opens without agent copy only when it is the previous turn', async () => {
  const lastFor = async (harness, session, request, toolEvent) => {
    await hookAsync(harness, toolEvent({ command: `node "${BIN}" last --request ${request}` }));
    return cli(['last', '--request', request, '--no-browser']);
  };
  const claudeTool = session => input => ({ session_id: session, cwd: HOME, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: input });
  const codexTool = session => input => ({ session_id: session, turn_id: 't', cwd: HOME, hook_event_name: 'PreToolUse', permission_mode: 'default', tool_name: 'Bash', tool_input: input });
  const reply = '# Answer\n\nExact **reply** text.\n';
  for (const [harness, tool, request] of [['claude', claudeTool, '11111111-2222-3333-4444-555555555555'], ['codex', codexTool, '11111111-2222-3333-4444-666666666666']]) {
    const session = `${harness}-last`;
    const ev = name => ({ session_id: session, cwd: HOME, hook_event_name: name, permission_mode: 'default' });
    assert.deepEqual((await hookAsync(harness, { ...ev('UserPromptSubmit'), prompt: 'explain' })).json, {});
    assert.deepEqual((await hookAsync(harness, { ...ev('Stop'), stop_hook_active: false, last_assistant_message: reply })).json, {});
    await hookAsync(harness, { ...ev('UserPromptSubmit'), prompt: '/thinklink' });
    const r = await lastFor(harness, session, request, tool(session));
    assert.equal(r.code, 0, r.err);
    const meta = review.getMeta(r.out.match(/Review (r-[a-f0-9]+)/)[1]);
    assert.equal(meta.session, session);
    assert.equal(meta.harness, harness);
    assert.equal((await review.request(meta, 'GET', '/api/doc')).json.doc, reply);
  }

  // An interrupted turn has no Stop event, so the saved reply is stale.
  const ev = name => ({ session_id: 'claude-stale', cwd: HOME, hook_event_name: name });
  await hookAsync('claude', { ...ev('UserPromptSubmit'), prompt: 'one' });
  await hookAsync('claude', { ...ev('Stop'), last_assistant_message: 'old reply' });
  await hookAsync('claude', { ...ev('UserPromptSubmit'), prompt: 'interrupted' });
  await hookAsync('claude', { ...ev('UserPromptSubmit'), prompt: '/thinklink' });
  assert.match((await lastFor('claude', 'claude-stale', '11111111-2222-3333-4444-777777777777', claudeTool('claude-stale'))).out, /^UNAVAILABLE: The saved reply is not from the previous turn/);

  const empty = name => ({ session_id: 'codex-empty', cwd: HOME, hook_event_name: name, permission_mode: 'default' });
  await hookAsync('codex', { ...empty('UserPromptSubmit'), prompt: 'one' });
  await hookAsync('codex', { ...empty('Stop'), last_assistant_message: null });
  await hookAsync('codex', { ...empty('UserPromptSubmit'), prompt: '/thinklink' });
  assert.match((await lastFor('codex', 'codex-empty', '11111111-2222-3333-4444-888888888888', codexTool('codex-empty'))).out, /^UNAVAILABLE: The previous turn ended without reply text/);

  const copilot = await lastFor('copilot', 'copilot-last', '11111111-2222-3333-4444-999999999999',
    input => ({ sessionId: 'copilot-last', cwd: HOME, toolName: 'powershell', toolArgs: input }));
  assert.match(copilot.out, /^UNAVAILABLE: The copilot harness does not send the reply text/);
  assert.match(cli(['last', '--request', '11111111-2222-3333-4444-aaaaaaaaaaaa']).out, /^UNAVAILABLE/, 'no session hook');
});

test('changes tab: PR and working-tree diffs, session grouping, refused paths, fetch and diff-line feedback', async () => {
  const changes = require('../lib/changes');
  assert.equal(changes.generatedReason('ui/explain/assets/index-2TqJzuOh.js'), 'hashed build file');
  assert.equal(changes.generatedReason('src/my-reducers.js'), '');
  assert.equal(changes.tempReason('debug.js', false), '', 'an existing source file is not a temporary file');
  assert.equal(changes.tempReason('debug.js', true), 'scratch or script file');
  assert.deepEqual(changes.editedPaths({ toolName: 'apply_patch', toolArgs: '*** Begin Patch\n*** Update File: a/b.js\n*** End Patch' }), ['a/b.js']);
  assert.deepEqual(changes.editedPaths({ toolName: 'view', toolArgs: { path: 'x' } }), []);

  const root = fs.mkdtempSync(path.join(HOME, 'changes-'));
  const g = (cwd, ...args) => {
    const r = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  const origin = path.join(root, 'origin.git'), work = path.join(root, 'work'), other = path.join(root, 'other');
  g(root, 'init', '--bare', origin);
  g(root, 'clone', origin, work);
  write(work, 'src/app.js', 'one\ntwo\n'); write(work, 'pre.txt', 'pre\n');
  const png = n => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x80, n]);
  fs.writeFileSync(path.join(work, 'logo.png'), png(1));
  g(work, 'add', '.'); g(work, 'commit', '-m', 'base'); g(work, 'push', 'origin', 'HEAD:main');
  g(work, 'checkout', '-b', 'feature');
  write(work, 'old.md', 'before the session\n'); g(work, 'add', 'old.md'); g(work, 'commit', '-m', 'earlier work');
  write(work, 'pre.txt', 'dirty before the session\n');

  const session = 'changes-session';
  await hookAsync('copilot', { sessionId: session, cwd: work, toolName: 'view', toolArgs: { path: work } });
  await hookAsync('copilot', { sessionId: session, cwd: work, toolName: 'edit', toolArgs: { path: path.join(work, 'src', 'app.js') } });
  write(work, 'src/app.js', 'one\n2\nthree\n'); g(work, 'add', 'src/app.js'); g(work, 'commit', '-m', 'feature');
  write(work, 'tools/gen.txt', 'made by a script\n');
  write(work, 'dist/bundle-AbC12345.js', 'built\n');
  write(work, 'tmp-probe.js', 'probe\n');
  write(work, 'package-lock.json', '{}\n');

  const opened = await review.openReview({ content: '# Changes', session, harness: 'copilot', cwd: work, open: false });
  const meta = review.getMeta(opened.id);
  const groupsOf = data => Object.fromEntries(data.files.map(f => [f.path, f.group]));
  const pr = (await review.request(meta, 'GET', '/api/changes', { timeoutMs: 30000 })).json;
  assert.equal(pr.available, true, pr.reason);
  assert.equal(pr.base, 'origin/main');
  assert.equal(pr.session.snapshot, true);
  assert.deepEqual(groupsOf(pr), { 'old.md': 'other', 'src/app.js': 'feature' }, 'PR view shows commits only');
  assert.equal(pr.files.find(f => f.path === 'src/app.js').agent, true);

  const all = (await review.request(meta, 'GET', '/api/changes?uncommitted=1', { timeoutMs: 30000 })).json;
  assert.deepEqual(groupsOf(all), {
    'old.md': 'other', 'src/app.js': 'feature', 'pre.txt': 'other', 'tools/gen.txt': 'feature',
    'dist/bundle-AbC12345.js': 'generated', 'tmp-probe.js': 'temp', 'package-lock.json': 'generated',
  });
  assert.equal(all.files.find(f => f.path === 'tools/gen.txt').reason, 'changed during this session');

  const patch = (await review.request(meta, 'GET', '/api/changes/file?path=src%2Fapp.js', { timeoutMs: 30000 })).json;
  assert.match(patch.patch, /^-two$/m);
  assert.match(patch.patch, /^\+2$/m);
  assert.match(patch.patch, /^ one$/m, 'default context shows nearby unchanged lines');
  const noContext = (await review.request(meta, 'GET', '/api/changes/file?path=src%2Fapp.js&context=0', { timeoutMs: 30000 })).json;
  assert.doesNotMatch(noContext.patch, /^ one$/m);
  assert.match((await review.request(meta, 'GET', '/api/changes/file?path=src%2Fapp.js&context=full', { timeoutMs: 30000 })).json.patch, /^ one$/m);
  assert.equal(patch.newLines, 3, 'the diff reports the new file length so the page can offer to expand the end');
  const lines = (await review.request(meta, 'GET', '/api/changes/lines?path=src%2Fapp.js&start=2&end=40', { timeoutMs: 30000 })).json;
  assert.deepEqual([lines.start, lines.lines, lines.total], [2, ['2', 'three'], 3]);
  assert.equal((await review.request(meta, 'GET', '/api/changes/lines?uncommitted=1&path=tools%2Fgen.txt&start=1&end=5', { timeoutMs: 30000 })).status, 400, 'untracked files are already whole');
  for (const bad of ['..%2Foutside.txt', 'nope.txt']) {
    assert.equal((await review.request(meta, 'GET', `/api/changes/lines?path=${bad}&start=1&end=5`, { timeoutMs: 30000 })).status, 404);
  }
  assert.equal(all.files.find(f => f.path === 'tools/gen.txt').size, 'made by a script\n'.length, 'untracked files report their size');
  const untracked = (await review.request(meta, 'GET', '/api/changes/file?uncommitted=1&path=tools%2Fgen.txt', { timeoutMs: 30000 })).json;
  assert.match(untracked.patch, /^\+made by a script$/m);
  for (const bad of ['tools%2Fgen.txt', '..%2Foutside.txt', 'nope.txt']) {
    assert.equal((await review.request(meta, 'GET', `/api/changes/file?path=${bad}`, { timeoutMs: 30000 })).status, 404, `${bad} must be refused in the PR view`);
  }

  fs.writeFileSync(path.join(work, 'logo.png'), png(2)); g(work, 'commit', '-am', 'new logo');
  fs.writeFileSync(path.join(work, 'logo.png'), png(3));
  fs.writeFileSync(path.join(work, 'shot.png'), png(4));
  const imageDiff = (await review.request(meta, 'GET', '/api/changes/file?path=logo.png', { timeoutMs: 30000 })).json;
  assert.deepEqual(imageDiff.image, { old: true, new: true }, 'image diffs offer both sides to the page');
  const img = (file, side, uncommitted = false) => changes.fileImage({ cwd: work }, { file, side, uncommitted });
  assert.deepEqual(await img('logo.png', 'old'), { data: png(1), type: 'image/png' }, 'the base side is the exact merge-base bytes');
  assert.deepEqual((await img('logo.png', 'new')).data, png(2), 'the PR view shows the committed bytes');
  assert.deepEqual((await img('logo.png', 'new', true)).data, png(3), 'uncommitted changes show the working tree');
  assert.deepEqual((await img('shot.png', 'new', true)).data, png(4));
  fs.writeFileSync(path.join(work, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>\n');
  assert.deepEqual((await review.request(meta, 'GET', '/api/changes/file?uncommitted=1&path=icon.svg', { timeoutMs: 30000 })).json.image,
    { old: false, new: true }, 'SVG shows as a rendered image, not a text diff');
  assert.equal((await img('icon.svg', 'new', true)).type, 'image/svg+xml');
  fs.rmSync(path.join(work, 'icon.svg'));
  await assert.rejects(img('shot.png', 'old', true), { status: 404 }, 'a new image has no base side');
  await assert.rejects(img('src/app.js', 'new'), { status: 400 }, 'only image files are served');
  await assert.rejects(img('shot.png', 'new'), { status: 404 }, 'files outside the current list are refused');
  assert.equal((await review.request(meta, 'GET', '/api/changes/image?path=logo.png&side=both', { timeoutMs: 30000 })).status, 400);
  g(work, 'reset', '-q', '--hard', 'HEAD~1'); fs.rmSync(path.join(work, 'shot.png'));

  g(root, 'clone', origin, other);
  write(other, 'main-only.txt', 'new on main\n'); g(other, 'add', '.'); g(other, 'commit', '-m', 'main moves'); g(other, 'push', 'origin', 'HEAD:main');
  const fetched = await review.request(meta, 'POST', '/api/changes/fetch', { timeoutMs: 60000 });
  assert.equal(fetched.status, 200, JSON.stringify(fetched.json));
  assert.notEqual(fetched.json.before, fetched.json.after);
  assert.equal((await review.request(meta, 'GET', '/api/changes', { timeoutMs: 30000 })).json.behind, 1);

  const decided = await decide(meta, { action: 'changes', comments: [{ quote: '2', text: 'Use a word.',
    diff: { file: 'src/app.js', side: 'new', line: 2, base: 'origin/main', uncommitted: false } },
  { quote: '2\nthr', text: 'Selected text across lines.', diff: { file: 'src/app.js', side: 'new', line: 2, endLine: 3, base: 'origin/main', uncommitted: true } },
  { quote: '', text: 'Make the logo smaller.', diff: { file: 'logo.png', whole: true, line: 'ignored', base: 'origin/main', uncommitted: false } }] });
  assert.match(decided.json.text, /\[Diff vs origin\/main\] src\/app\.js, line 2 — "2" → Use a word\./);
  assert.match(decided.json.text, /\[Diff vs origin\/main, with uncommitted changes\] src\/app\.js, lines 2–3 — "2 thr" → Selected text across lines\./);
  assert.match(decided.json.text, /\[Diff vs origin\/main\] logo\.png, whole file → Make the logo smaller\./);
});

test('edit preview returns selected-review diff without changing the saved document or decision', async () => {
  const opened = await review.openReview({ content: '# Original\n\nSelected text.', session: 'edit-preview', open: false });
  const meta = review.getMeta(opened.id);
  const response = await review.request(meta, 'POST', '/api/edit-preview', { body: { edited: '# Original\n\nSelected text.\n\nAdded line.' } });
  assert.equal(response.status, 200);
  assert.match(response.json.diff, /\+Added line\./);
  assert.equal(review.getResult(opened.id), null);
  assert.equal((await review.request(meta, 'GET', '/api/doc')).json.doc, '# Original\n\nSelected text.');
  assert.equal((await review.request(meta, 'POST', '/api/edit-preview', { body: { edited: null } })).status, 400);
});

test('referenced files load lazily, resolve relative paths, restrict file access and label embedded comments', async () => {
  const root = path.join(HOME, 'referenced files');
  fs.mkdirSync(path.join(root, 'details'), { recursive: true });
  const notes = path.join(root, 'details', 'notes.md');
  const pixel = path.join(root, 'pixel.png');
  const large = path.join(root, 'large.md');
  fs.writeFileSync(pixel, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5mQAAAAASUVORK5CYII=', 'base64'));
  fs.writeFileSync(large, Buffer.alloc(1024 * 1024 + 1, 'a'));
  const content = '[Details](details/notes.md)\n\n![Pixel](pixel.png)\n\nlarge.md';
  const opened = await review.openReview({ content, source: path.join(root, 'review.md'), cwd: HOME, session: 'files', open: false });
  const meta = review.getMeta(opened.id);
  const documentResponse = await review.request(meta, 'GET', '/api/doc');
  assert.equal(documentResponse.status, 200, JSON.stringify(documentResponse.json));
  const doc = documentResponse.json;
  assert.equal(doc.files.length, 3);
  const md = doc.files.find(file => file.ref === 'details/notes.md');
  assert.equal(md.available, false);
  assert.match(md.error, /File not found/);
  assert.equal(doc.files.find(file => file.ref === 'pixel.png').available, true);
  assert.equal((await review.request(meta, 'GET', `/api/file/${md.id}`)).status, 404, 'missing file does not prevent the review from opening');
  fs.writeFileSync(notes, '# Details\n\nEmbedded text.\n\n![Nested image](../pixel.png)\n\n[Child](child.md)');
  fs.writeFileSync(path.join(root, 'details', 'child.md'), 'Nested Markdown.');
  assert.equal((await review.request(meta, 'GET', '/api/doc')).json.files.find(file => file.id === md.id).available, true);
  const loaded = await review.request(meta, 'GET', `/api/file/${md.id}`);
  assert.equal(loaded.status, 200);
  assert.match(loaded.json.doc, /Embedded text/);
  assert.equal(loaded.json.path, fs.realpathSync(notes));
  const nested = loaded.json.files.find(file => file.ref === '../pixel.png');
  const headers = { host: `127.0.0.1:${meta.port}`, 'x-thinklink-token': meta.token, 'x-thinklink-review': meta.id };
  const image = await raw(meta.port, { path: `/api/file/${nested.id}`, headers });
  assert.equal(image.status, 200);
  assert.equal(image.headers['content-type'], 'image/png');
  assert.match(image.body, /PNG/);
  assert.equal((await raw(meta.port, { path: `/api/file/${md.id}`, headers: { host: headers.host } })).status, 401);
  assert.equal((await review.request(meta, 'GET', `/api/file/${'f'.repeat(64)}`)).status, 404);
  assert.equal((await raw(meta.port, { path: '/api/file/../../anything.md', headers })).status, 404);
  assert.equal((await review.request(meta, 'GET', `/api/file/${doc.files.find(file => file.ref === 'large.md').id}`)).status, 413);
  const other = await review.openReview({ content: '# No file references', session: 'other-files', open: false });
  const otherMeta = review.getMeta(other.id);
  assert.equal((await review.request(otherMeta, 'GET', `/api/file/${md.id}`)).status, 404);
  assert.equal((await decide(otherMeta, { comments: [{ file: md.id, quote: 'Embedded text.', text: 'Not allowed here.' }] })).status, 400);
  assert.equal(review.getResult(other.id), null);
  const feedback = await decide(meta, { comments: [{ file: md.id, path: ['Details'], quote: 'Embedded text.', text: 'Expand this detail.' }] });
  assert.match(feedback.json.text, /\[File: .+notes\.md\] § Details/);
  assert.equal((await review.request(meta, 'GET', '/api/doc')).json.doc, content);
  const saved = core.readJson(path.join(core.reviewDir(opened.id), 'files.json'));
  assert.ok(saved.entries.some(([id]) => id === loaded.json.files.find(file => file.ref === 'child.md').id), 'nested references survive server restart');
  const fallback = await review.openReview({ content: 'pixel.png', source: path.join(HOME, 'inbox', 'generated.md'), cwd: root, session: 'fallback-files', open: false });
  const fallbackMeta = review.getMeta(fallback.id);
  const fallbackFile = (await review.request(fallbackMeta, 'GET', '/api/doc')).json.files[0];
  assert.equal((await raw(fallbackMeta.port, { path: `/api/file/${fallbackFile.id}`, headers: { host: headers.host, 'x-thinklink-token': fallbackMeta.token, 'x-thinklink-review': fallbackMeta.id } })).status, 200);
});

test('cross-project file references use an explicit base folder without falling back to another project', async () => {
  const project = path.join(HOME, 'actual project');
  const launcher = path.join(HOME, 'launcher');
  const inbox = path.join(HOME, 'inbox');
  fs.mkdirSync(path.join(project, 'prompts', 'init'), { recursive: true });
  fs.mkdirSync(launcher);
  fs.mkdirSync(inbox, { recursive: true });
  const details = path.join(project, 'prompts', 'init', 'details.md');
  fs.writeFileSync(details, '# Correct project details\n\nnested.md');
  fs.writeFileSync(path.join(project, 'prompts', 'init', 'nested.md'), '# Nested project details');
  fs.writeFileSync(path.join(inbox, 'launcher-only.md'), 'Do not use this fallback.');
  const content = 'prompts/init/details.md\n\nlauncher-only.md';
  const source = path.join(inbox, 'cross-project.md');
  fs.writeFileSync(source, content);
  const opened = await review.openReview({ content, source, cwd: launcher, session: 'cross-project', open: false });
  const meta = review.getMeta(opened.id);
  const originalRef = (await review.request(meta, 'GET', '/api/doc')).json.files[0];
  const missing = await review.request(meta, 'GET', `/api/file/${originalRef.id}`);
  assert.equal(missing.status, 404);
  assert.match(missing.json.error, /outside these folders need an absolute path/);
  const fallbackRef = (await review.request(meta, 'GET', '/api/doc')).json.files[1];
  assert.equal((await review.request(meta, 'GET', `/api/file/${fallbackRef.id}`)).status, 200);
  const storedMeta = review.getMeta(opened.id);
  core.writeJson(path.join(core.reviewDir(opened.id), 'review.json'), { ...storedMeta, baseDir: project });
  const repaired = (await review.request(meta, 'GET', '/api/doc')).json.files[0];
  const loaded = await review.request(meta, 'GET', `/api/file/${repaired.id}`);
  assert.equal(loaded.status, 200);
  assert.equal(loaded.json.doc, '# Correct project details\n\nnested.md');
  assert.equal(loaded.json.path, fs.realpathSync(details));
  assert.equal((await review.request(meta, 'GET', `/api/file/${fallbackRef.id}`)).status, 404, 'cached references from the old root must not survive rebasing');
  const nested = await review.request(meta, 'GET', `/api/file/${loaded.json.files[0].id}`);
  assert.equal(nested.json.doc, '# Nested project details');
  const command = cli(['open', source, '--session', 'cross-project-cli', '--base-dir', project, '--no-browser']);
  assert.equal(command.code, 0, command.err);
  const commandMeta = review.getMeta(command.out.match(/Review (r-[a-f0-9]+)/)[1]);
  assert.equal(commandMeta.baseDir, project);
  const commandRefs = (await review.request(commandMeta, 'GET', '/api/doc')).json.files;
  assert.equal((await review.request(commandMeta, 'GET', `/api/file/${commandRefs[0].id}`)).status, 200);
  assert.equal((await review.request(commandMeta, 'GET', `/api/file/${commandRefs[1].id}`)).status, 404, 'explicit root must not fall back to the source directory');
  const invalid = cli(['open', source, '--session', 'invalid-base', '--base-dir']);
  assert.equal(invalid.code, 1);
  assert.match(invalid.err, /--base-dir requires a project folder/);
});
