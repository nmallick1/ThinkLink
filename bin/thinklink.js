#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const core = require('../lib/core');

const BIN = require.main.filename.replace(/\\/g, '/');
const HELP = `ThinkLink: review agent output in a local browser page.

Usage:
  thinklink path [--request UUID]         Print a new file path to write content to
  thinklink open <file> [--title T] [--session ID] [--harness H] [--session-title T] [--base-dir DIR] [--previous ID] [--no-browser]
                                         Start a review; prints the review id and URL
  thinklink last --request UUID [--title T] [--no-browser]
                                         Open the previous reply saved by a Claude Code or Codex stop hook;
                                         prints UNAVAILABLE when that reply is not known for certain
  thinklink reopen <id> [--no-browser]     Reopen an existing review and its dashboard
  thinklink wait <id> [--timeout S]       Wait up to S seconds (default 100) for a decision
                                         Prints APPROVED, FEEDBACK, DEFERRED, CLOSED or PENDING
  thinklink explain-open <file> [--session ID] [--harness H] [--no-browser]
                                         Open a version 1 explain diagram JSON file
  thinklink explain-reopen [--context FILE | --session ID --harness H] [--no-browser]
                                         Reopen the latest exploration in that session
  thinklink explain-wait <id> [--timeout S]
                                         Wait for a diagram request, Done or deferral
  thinklink explain-reply <id> <request-id> <file>
                                         Send an answer and optional drill-down scene as JSON
  thinklink hook <copilot|claude|codex|gemini> [--budget S]
                                         Hook entry: reads hook JSON on stdin
  thinklink on | off | status [--cwd DIR] Turn plan reviews on or off for a folder
  thinklink install | uninstall [--harness all|copilot,claude,...] [--allow-cursor] [--home DIR]

Environment:
  THINKLINK_BROWSER=none|<command> Do not open a browser, or use this browser command
  THINKLINK_OFF=1                  Turn off plan reviews everywhere
  THINKLINK_HOME=<dir>            Data folder (default ~/.thinklink)`;

function flags(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) out[k] = v;
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
      else out[k] = true;
    } else out._.push(a);
  }
  return out;
}

async function openDoc(file, content, f, fallbackTitle) {
  const { openReview } = require('../lib/review');
  const title = typeof f.title === 'string' ? f.title : (content.match(/^#\s+(.+)$/m) || [])[1] || fallbackTitle;
  const context = core.readJson(`${path.resolve(file)}.context.json`, {}) || {};
  const session = typeof f.session === 'string' ? f.session : context.session;
  if (!session) throw new Error('A real session ID is required. Use --session <id> or path --request <UUID> with an installed session hook.');
  const sessionContext = context.session === session ? context : {};
  const r = await openReview({ content, title, session, harness: f.harness || sessionContext.harness,
    sessionTitle: f['session-title'] || title, kind: f.plan ? 'plan' : 'doc',
    source: path.resolve(file), cwd: process.cwd(), sessionCwd: sessionContext.cwd,
    baseDir: f['base-dir'], previousReview: f.previous, open: !f['no-browser'] });
  console.log(`Review ${r.id} is open in the browser: ${r.url}`);
  console.log(`Next, run: node "${BIN}" wait ${r.id} --timeout 100`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const f = flags(rest);
  switch (cmd) {
    case 'path': {
      const dir = core.mkdirp(path.join(core.home(), 'inbox'));
      if (f.request) {
        if (typeof f.request !== 'string' || !/^[a-f0-9-]{16,64}$/i.test(f.request)) throw new Error('Use a unique UUID for --request');
        console.log(path.join(dir, `thinklink-${f.request}.md`));
        return;
      }
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
      console.log(path.join(dir, `thinklink-${stamp}-${process.pid}.md`));
      return;
    }
    case 'open': {
      const file = f._[0];
      if (!file) throw new Error('Usage: thinklink open <file> [--title T]');
      const content = fs.readFileSync(file, 'utf8');
      if (!content.trim()) throw new Error(`${file} is empty`);
      await openDoc(file, content, f, path.basename(file));
      return;
    }
    case 'last': {
      if (typeof f.request !== 'string' || !/^[a-f0-9-]{16,64}$/i.test(f.request)) throw new Error('Use a unique UUID for --request');
      const file = path.join(core.mkdirp(path.join(core.home(), 'inbox')), `thinklink-${f.request}.md`);
      const context = core.readJson(`${file}.context.json`, {}) || {};
      const r = require('../lib/last-reply').lastReply(context.harness, context.session);
      if (!r.text) {
        console.log(`UNAVAILABLE: ${r.reason} Repeat your previous reply word for word and continue with the normal steps.`);
        return;
      }
      fs.writeFileSync(file, r.text, { mode: 0o600 });
      await openDoc(file, r.text, f, 'Previous reply');
      return;
    }
    case 'explain-open': {
      const file = f._[0];
      if (!file) throw new Error('Usage: thinklink explain-open <file> [--session ID]');
      if (!fs.existsSync(path.join(__dirname, '..', 'ui', 'explain', 'index.html'))) {
        throw new Error('The bundled explain editor is missing. Build it from the Excalidraw fork first.');
      }
      const input = JSON.parse(fs.readFileSync(file, 'utf8'));
      const state = require('../lib/explain').initialState(input);
      const context = core.readJson(`${path.resolve(file)}.context.json`, {}) || {};
      const session = typeof f.session === 'string' ? f.session : context.session;
      if (!session) throw new Error('A real session ID is required. Use --session <id> or path --request <UUID> with an installed session hook.');
      const sessionContext = context.session === session ? context : {};
      const { openReview } = require('../lib/review');
      const r = await openReview({ content: `# ${state.title}`, title: state.title, kind: 'explain', explainState: state,
        session, harness: f.harness || sessionContext.harness, sessionTitle: state.title, cwd: process.cwd(),
        sessionCwd: sessionContext.cwd, source: path.resolve(file), open: !f['no-browser'] });
      console.log(`Exploration ${r.id} is open in the browser: ${r.url}`);
      console.log(`Next, run: node "${BIN}" explain-wait ${r.id} --timeout 100`);
      return;
    }
    case 'explain-reopen': {
      const context = (typeof f.context === 'string' ? core.readJson(`${path.resolve(f.context)}.context.json`, {}) : {}) || {};
      const session = typeof f.session === 'string' ? f.session : context.session;
      const harness = typeof f.harness === 'string' ? f.harness : (!f.session ? context.harness : undefined);
      if (!session || !harness) throw new Error('A real session ID and harness are required. Use --context <path from thinklink path --request UUID> with the session hook, or --session <id> --harness <name>.');
      const latest = require('../lib/session-list').listSessions({ kind: 'explain', includeHidden: true })
        .find(item => item.session === session && item.harness === harness);
      if (!latest) throw new Error('No exploration was found for this session. Use /thinklink explain followed by a question to start one.');
      const { reopenReview, getDeferred, getResult } = require('../lib/review');
      const r = await reopenReview(latest.id, !f['no-browser']);
      if (!f['no-browser'] && !getResult(r.id)) {
        const until = Date.now() + 10000;
        while (getDeferred(r.id) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 200));
      }
      const stopped = getResult(r.id) || getDeferred(r.id);
      console.log(`Exploration ${r.id} is open in the browser: ${r.url}`);
      console.log(`Status: ${stopped ? stopped.status.toUpperCase() : 'PENDING'}`);
      return;
    }
    case 'explain-wait': {
      const id = core.assertId(f._[0]);
      const seconds = Math.min(Math.max(Number(f.timeout) || 100, 1), 3600);
      const { getMeta, getResult, getDeferred, request } = require('../lib/review');
      const meta = getMeta(id);
      if (!meta || meta.kind !== 'explain') throw new Error('Explain review not found.');
      const until = Date.now() + seconds * 1000;
      do {
        const stopped = getResult(id) || getDeferred(id);
        if (stopped) { console.log(`${stopped.status.toUpperCase()}\n${stopped.text || ''}`); return; }
        try {
          const r = await request(meta, 'GET', '/api/explain/next');
          if (r.status !== 200) throw new Error(r.json.error || `HTTP ${r.status}`);
          if (r.json.status !== 'pending') {
            console.log(`${r.json.status.toUpperCase()}\n${JSON.stringify(r.json, null, 2)}`);
            return;
          }
        } catch (e) {
          throw new Error(`Could not reach the explain dashboard: ${e.message}. Reopen review ${id}.`);
        }
        await new Promise(resolve => setTimeout(resolve, Math.min(500, Math.max(0, until - Date.now()))));
      } while (Date.now() < until);
      console.log(`PENDING: run explain-wait ${id} again.`);
      return;
    }
    case 'explain-reply': {
      const id = core.assertId(f._[0]), requestId = core.assertId(f._[1]), file = f._[2];
      if (!file) throw new Error('Usage: thinklink explain-reply <id> <request-id> <file>');
      const { getMeta, request } = require('../lib/review');
      const meta = getMeta(id);
      if (!meta || meta.kind !== 'explain') throw new Error('Explain review not found.');
      const body = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (body.redraw !== undefined) {
        const ping = await request(meta, 'GET', '/api/ping');
        if (ping.status !== 200 || ping.json.protocol !== core.DASHBOARD_PROTOCOL) {
          throw new Error(`This dashboard needs an update for redraws. Run thinklink reopen ${id}, then send the reply again.`);
        }
      }
      const response = await request(meta, 'POST', '/api/explain/reply', { body: { ...body, id: requestId } });
      if (response.status !== 200) throw new Error(response.json.error || `HTTP ${response.status}`);
      console.log(`Reply sent for ${requestId}.`);
      return;
    }
    case 'wait': {
      const id = core.assertId(f._[0]);
      const sec = Math.min(Math.max(Number(f.timeout) || 100, 1), 3600);
      const { waitForResult } = require('../lib/review');
      const r = await waitForResult(id, sec);
      if (r.status === 'pending') console.log(`PENDING: the user is still reviewing. Run again: node "${BIN}" wait ${id} --timeout ${sec}`);
      else console.log(`${r.status.toUpperCase()}\n${r.text || ''}`);
      return;
    }
    case 'reopen': {
      const { reopenReview } = require('../lib/review');
      const r = await reopenReview(core.assertId(f._[0]), !f['no-browser']);
      console.log(`Review ${r.id} is open in the browser: ${r.url}`);
      return;
    }
    case 'hook': {
      const { runHook } = require('../lib/hooks');
      const reply = await runHook(f._[0], { budgetSec: Number(f.budget) || undefined });
      process.stdout.write(JSON.stringify(reply));
      return;
    }
    case 'on': case 'off': case 'status': {
      const cwd = typeof f.cwd === 'string' ? f.cwd : process.cwd();
      if (cmd !== 'status') core.setOff(cwd, cmd === 'off');
      const off = core.isOff(cwd);
      console.log(`Plan reviews in the browser are ${off ? 'OFF' : 'ON'} for ${path.resolve(cwd)}${process.env.THINKLINK_OFF ? ' (THINKLINK_OFF is set)' : ''}.`);
      return;
    }
    case 'install': case 'uninstall': {
      const { run } = require('../lib/install');
      console.log(run({ add: cmd === 'install', harness: typeof f.harness === 'string' ? f.harness : 'all', home: typeof f.home === 'string' ? f.home : undefined, allowCursor: !!f['allow-cursor'] }));
      return;
    }
    case 'serve': {
      const { createReviewServer } = require('../lib/server');
      const id = core.assertId(f._[0]);
      const port = Number(process.env.THINKLINK_PORT) || 0;
      try { await createReviewServer(id, { port }); } catch (e) {
        if (port && e.code === 'EADDRINUSE') await createReviewServer(id, { port: 0 }); else throw e;
      }
      return;
    }
    case undefined: case 'help': case '--help': case '-h':
      console.log(HELP);
      return;
    default:
      throw new Error(`Unknown command: ${cmd}\n\n${HELP}`);
  }
}

// Exit once stdout is flushed, so keep-alive sockets cannot hold a hook open.
main()
  .then(() => { if (process.argv[2] !== 'serve') process.stdout.write('', () => process.exit(0)); })
  .catch(e => { console.error(`thinklink: ${e.message}`); process.exit(1); });
