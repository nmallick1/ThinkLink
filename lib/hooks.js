'use strict';
// Hook adapters. Each reads the app's hook JSON and writes the app's reply JSON.
// Rule: a hook never crashes. On any error it lets the app's normal flow run.
const fs = require('node:fs');
const path = require('node:path');
const core = require('./core');
const review = require('./review');
const lastReply = require('./last-reply');
const changes = require('./changes');

const TOOL = { copilot: 'exit_plan_mode', claude: 'ExitPlanMode', gemini: 'exit_plan_mode', codex: null };

function log(msg) {
  try { core.mkdirp(core.home()); fs.appendFileSync(path.join(core.home(), 'hook.log'), `${new Date().toISOString()} ${msg}\n`); } catch { /* ignore */ }
}

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(raw || '{}') || {}; } catch { return {}; }
}

// ---------- Plan extraction for each app ----------
function copilotPlan(ev) {
  const sid = ev.sessionId || ev.session_id;
  const args = parseArgs(ev.toolArgs ?? ev.tool_input);
  const dir = core.sessionFolder('copilot', sid);
  if (dir) {
    try { return fs.readFileSync(path.join(dir, 'plan.md'), 'utf8'); } catch { /* fall back to args */ }
  }
  return args.plan || args.summary || '';
}
function claudePlan(ev) { return parseArgs(ev.tool_input).plan || ''; }
function geminiPlan(ev) {
  const args = parseArgs(ev.tool_input);
  if (args.plan) return args.plan;
  const p = args.plan_path || args.planPath;
  if (p) { try { return fs.readFileSync(path.resolve(ev.cwd || '.', p), 'utf8'); } catch { /* none */ } }
  return '';
}
function codexPlan(ev) {
  if (ev.permission_mode !== 'plan') return '';
  const msg = String(ev.last_assistant_message || '');
  const m = msg.match(/<proposed_plan>([\s\S]*?)<\/proposed_plan>/);
  return m ? m[1].trim() : '';
}

// ---------- Core plan flow with re-entry ----------
/**
 * Returns one of:
 *  {type:'pass'}                          let the app continue its normal flow
 *  {type:'approved', text}
 *  {type:'feedback', text}
 *  {type:'wait', id, url}                 budget used; ask the agent to call again
 *  {type:'endturn', id, url}              too many retries; ask the agent to end its turn
 *  {type:'deferred', id, url}             no decision; stop waiting
 */
async function planFlow({ harness, session, cwd, plan, budgetSec }) {
  if (!plan || !plan.trim() || core.isOff(cwd)) return { type: 'pass' };
  if (!session) throw new Error('Plan review requires a session ID');
  core.cleanupOld();
  const cfg = core.loadConfig();
  const skey = core.sha(`${harness}\0${session || core.cwdKey(cwd)}`);
  const stateFile = path.join(core.sessionsDir(), `${skey}.json`);
  const lastPlanFile = path.join(core.sessionsDir(), `${skey}.plan.md`);
  const st = core.readJson(stateFile, {}) || {};
  const hash = core.sha(plan);
  let lastPlan;
  try { lastPlan = fs.readFileSync(lastPlanFile, 'utf8'); } catch { lastPlan = undefined; }

  let id;
  if (st.current && st.current.hash === hash) id = st.current.id;
  else {
    if (st.current) {
      await review.closeReview(st.current.id, 'The agent sent a newer version of the plan. It opened in a new tab.', true);
      lastPlan = st.current.plan ?? lastPlan;
    }
    id = core.newId('p');
    const lastResult = st.lastFeedbackId && review.getResult(st.lastFeedbackId);
    st.current = { id, hash, plan, previousReview: lastResult && lastResult.status === 'feedback' ? st.lastFeedbackId : undefined };
    st.retries = 0;
    core.writeJson(stateFile, st);
  }
  const planTitle = (plan.match(/^#\s+(.+)$/m) || [])[1] || 'Plan review';
  const opened = await review.openReview({ id, content: plan, title: planTitle, kind: 'plan', prev: lastPlan,
    previousReview: st.current.previousReview, session, harness, cwd });
  const res = opened.result || await review.waitForResult(id, budgetSec);

  if (res.status === 'approved' || res.status === 'feedback') {
    fs.writeFileSync(lastPlanFile, plan);
    core.writeJson(stateFile, { retries: 0, ...(res.status === 'feedback' ? { lastFeedbackId: id } : {}) });
    return { type: res.status, text: res.text };
  }
  if (res.status === 'closed') {
    core.writeJson(stateFile, { retries: 0 });
    return { type: 'pass' };
  }
  if (res.status === 'deferred') {
    st.retries = 0;
    core.writeJson(stateFile, st);
    return { type: 'deferred', id, url: opened.url };
  }
  st.retries = (st.retries || 0) + 1;
  if (st.retries >= cfg.maxRetries) { st.retries = 0; core.writeJson(stateFile, st); return { type: 'endturn', id, url: opened.url }; }
  core.writeJson(stateFile, st);
  return { type: 'wait', id, url: opened.url };
}

function messages(r, tool) {
  const call = tool ? `Call ${tool} again now with the same plan` : 'Repeat the same plan, unchanged, in your next reply';
  switch (r.type) {
    case 'wait':
      return `Wait, I need more time. I am still reviewing your plan in the browser (review ${r.id}: ${r.url}). Do not change the plan and do not do other work. ${call}.`;
    case 'endturn':
      return `The plan review is still open in the browser (review ${r.id}: ${r.url}). Do not call ${tool || 'any tool'} again now. End your turn and tell the user exactly: "Waiting for plan review. Say continue when done."`;
    case 'deferred':
      return `Review ${r.id} was deferred or its connection stopped; no decision was made. Do not implement the plan, revise it, or call ${tool || 'any tool'} again now. End your turn and tell the user the review can be reopened later with thinklink reopen ${r.id}.`;
    case 'feedback':
      return `${r.text}\n\nRevise the plan to address every item above. Keep the parts the user did not comment on. Then ${tool ? `call ${tool} again with the full revised plan` : 'present the full revised plan again'}.`;
    default:
      return r.text || '';
  }
}

// ---------- App reply formats ----------
const ADAPTERS = {
  // GitHub Copilot CLI, the Copilot desktop app and VS Code (Copilot harness) share this format.
  copilot: {
    plan: copilotPlan,
    session: ev => ev.sessionId || ev.session_id,
    isPlanEvent: ev => (ev.toolName || ev.tool_name) === 'exit_plan_mode',
    reply(r) {
      if (r.type === 'pass') return {};
      if (r.type === 'approved') return { permissionDecision: 'allow' };
      return { permissionDecision: 'deny', permissionDecisionReason: messages(r, TOOL.copilot) };
    },
  },
  claude: {
    plan: claudePlan,
    session: ev => ev.session_id,
    isPlanEvent: ev => ev.tool_name === 'ExitPlanMode',
    reply(r) {
      if (r.type === 'pass') return {};
      const out = { hookEventName: 'PreToolUse', permissionDecision: r.type === 'approved' ? 'allow' : 'deny' };
      if (r.type !== 'approved') out.permissionDecisionReason = messages(r, TOOL.claude);
      return { hookSpecificOutput: out };
    },
  },
  gemini: {
    plan: geminiPlan,
    session: ev => ev.session_id,
    isPlanEvent: ev => ev.tool_name === 'exit_plan_mode',
    reply(r) {
      if (r.type === 'pass') return {};
      if (r.type === 'approved') return { decision: 'allow' };
      return { decision: 'deny', reason: messages(r, TOOL.gemini) };
    },
  },
  // Codex has no plan-exit tool. A Stop hook in plan mode reviews the <proposed_plan> block.
  codex: {
    plan: codexPlan,
    session: ev => ev.session_id,
    isPlanEvent: ev => ev.permission_mode === 'plan' && (!ev.hook_event_name || ev.hook_event_name === 'Stop'),
    reply(r) {
      if (r.type === 'pass') return {};
      if (r.type === 'approved') return { systemMessage: 'Plan approved in the browser review. Switch out of plan mode to implement it.' };
      if (r.type === 'endturn') return {};
      if (r.type === 'deferred') return { systemMessage: messages(r, TOOL.codex) };
      return { decision: 'block', reason: messages(r, TOOL.codex) };
    },
  },
};

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch { return ''; }
}

async function runHook(harness, { budgetSec, input } = {}) {
  const a = ADAPTERS[harness];
  if (!a) throw new Error(`Unknown harness: ${harness}. Use one of: ${Object.keys(ADAPTERS).join(', ')}`);
  let reply = {};
  try {
    const ev = parseArgs(input ?? readStdin());
    try { lastReply.record(harness, ev); } catch (e) { log(`${harness} reply capture error: ${e && e.message || e}`); }
    try { changes.track(harness, a.session(ev), ev); } catch (e) { log(`${harness} change tracking error: ${e && e.message || e}`); }
    const args = parseArgs(ev.toolArgs ?? ev.tool_input);
    const command = typeof args.command === 'string' ? args.command : '';
    const match = command.match(/thinklink\.js["']?\s+(?:path|last)\s+--request\s+["']?([a-f0-9-]{16,64})(?=["'\s;]|$)/i);
    if (match && a.session(ev)) {
      core.writeJson(path.join(core.home(), 'inbox', `thinklink-${match[1]}.md.context.json`), {
        session: a.session(ev), harness, cwd: ev.cwd || process.cwd(),
      });
    }
    if (a.isPlanEvent(ev)) {
      const r = await planFlow({
        harness, session: a.session(ev), cwd: ev.cwd || process.cwd(), plan: a.plan(ev),
        budgetSec: budgetSec || core.loadConfig().hookBudgetSec,
      });
      reply = a.reply(r);
      log(`${harness} ${r.type}${r.id ? ` ${r.id}` : ''}`);
    }
  } catch (e) {
    log(`${harness} error: ${e && e.stack || e}`);
    reply = {};
  }
  return reply;
}

module.exports = { runHook, planFlow, messages, ADAPTERS };
