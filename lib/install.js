'use strict';
// Installs hooks and /thinklink commands for each app at user level.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const core = require('./core');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'thinklink.js').replace(/\\/g, '/');
const HOOK_TIMEOUT_SEC = 1500;
const CAPTURE_TIMEOUT_SEC = 30;

const hookCmd = harness => `node "${BIN}" hook ${harness} --budget ${HOOK_TIMEOUT_SEC - 10}`;
const isOurs = h => h && typeof h.command === 'string' && /(?:annotate|thinklink)\.js" hook\b/.test(h.command);

// Only for apps whose stop hook is verified to send the final reply text (see lib/last-reply.js).
const lastReplyStep = () => `\n     Before you repeat it, generate a UUID and run \`node "${BIN}" last --request <UUID>\`. Your stop hook saved your previous reply, so this opens it without repeating it. If the output says a review is open, tell the user the URL and go to step 5 with that review ID. If the output starts with \`UNAVAILABLE\`, repeat the reply as described here and continue with step 3.`;

function instructions(args, { lastReply = false } = {}) {
  const guide = path.join(ROOT, 'templates', 'explain-schema.md').replace(/\\/g, '/');
  return fs.readFileSync(path.join(ROOT, 'templates', 'instructions.md'), 'utf8')
    .replace(/{{LAST_REPLY_STEP}}/g, lastReply ? lastReplyStep() : '')
    .replace(/{{BIN}}/g, BIN).replace(/{{ARGS}}/g, args).replace(/{{EXPLAIN_GUIDE}}/g, guide);
}
const DESC = 'Review content in a browser, or use /thinklink explain to explore an editable diagram with evidence and agent feedback.';
const TYPED = 'the text the user typed after /thinklink (it may be empty)';

function homes(h) {
  const appData = process.env.APPDATA || path.join(h, 'AppData', 'Roaming');
  const docs = path.join(h, 'Documents');
  return {
    copilot: process.env.COPILOT_HOME && h === os.homedir() ? process.env.COPILOT_HOME : path.join(h, '.copilot'),
    claude: path.join(h, '.claude'),
    codex: process.env.CODEX_HOME && h === os.homedir() ? process.env.CODEX_HOME : path.join(h, '.codex'),
    gemini: path.join(h, '.gemini'),
    windsurf: path.join(h, '.codeium', 'windsurf'),
    cursor: path.join(h, '.cursor'),
    roo: path.join(h, '.roo'),
    cline: path.join(docs, 'Cline'),
    vscode: process.platform === 'win32' ? path.join(appData, 'Code', 'User')
      : process.platform === 'darwin' ? path.join(h, 'Library', 'Application Support', 'Code', 'User')
        : path.join(h, '.config', 'Code', 'User'),
  };
}

// ---------- file helpers ----------
function writeFile(file, text, changes) {
  core.mkdirp(path.dirname(file));
  fs.writeFileSync(file, text);
  changes.push(`wrote ${file}`);
}
function removeFile(file, changes) {
  if (fs.existsSync(file)) { fs.rmSync(file, { force: true }); changes.push(`removed ${file}`); }
}
function editJson(file, fn, changes) {
  let obj = {};
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8');
    try { obj = raw.trim() ? JSON.parse(raw) : {}; } catch { throw new Error(`${file} is not plain JSON (comments?). Edit it by hand; see README.`); }
    const bak = `${file}.thinklink-backup`;
    if (!fs.existsSync(bak)) fs.writeFileSync(bak, raw);
  }
  const before = JSON.stringify(obj);
  fn(obj);
  if (JSON.stringify(obj) !== before) { core.mkdirp(path.dirname(file)); fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n'); changes.push(`updated ${file}`); }
}
/** Claude/Codex/Gemini shape: hooks[event] = [{matcher, hooks:[{type, command, timeout}]}] */
function setGroupedHook(obj, event, matcher, hook, add) {
  obj.hooks = obj.hooks || {};
  const groups = (obj.hooks[event] || []).map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !isOurs(h)) })).filter(g => g.hooks.length);
  if (add) groups.push({ ...(matcher ? { matcher } : {}), hooks: [hook] });
  if (groups.length) obj.hooks[event] = groups; else delete obj.hooks[event];
  if (!Object.keys(obj.hooks).length) delete obj.hooks;
}

// ---------- one target per app ----------
const TARGETS = {
  copilot: {
    label: 'GitHub Copilot CLI + Copilot app + VS Code (Copilot harness: plan hook and /thinklink skill)',
    apply(H, add, ch) {
      const hookFile = path.join(H.copilot, 'hooks', 'thinklink.json');
      const oldHook = path.join(H.copilot, 'hooks', 'annotate.json');
      if (fs.existsSync(oldHook)) {
        const previous = core.readJson(oldHook);
        const events = previous && previous.hooks;
        const hooks = events && events.preToolUse;
        if (events && Object.keys(events).length === 1 && Array.isArray(hooks) && hooks.length &&
          hooks.every(isOurs)) removeFile(oldHook, ch);
        else ch.push(`warning: inspect ${oldHook}; it was not removed because it may contain other hooks.`);
      }
      const skill = path.join(H.copilot, 'skills', 'thinklink', 'SKILL.md');
      if (!add) { removeFile(hookFile, ch); removeFile(skill, ch); return; }
      writeFile(hookFile, JSON.stringify({
        version: 1,
        hooks: { preToolUse: [{ type: 'command', matcher: '.*', command: hookCmd('copilot'), timeoutSec: HOOK_TIMEOUT_SEC }] },
      }, null, 2) + '\n', ch);
      writeFile(skill, `---\nname: thinklink\ndescription: ${DESC}\ndisable-model-invocation: true\n---\n${instructions(TYPED)}`, ch);
    },
  },
  vscode: {
    label: 'VS Code prompt file /thinklink (the plan hook comes from the copilot target)',
    apply(H, add, ch) {
      const file = path.join(H.vscode, 'prompts', 'thinklink.prompt.md');
      if (!add) return removeFile(file, ch);
      writeFile(file, `---\ndescription: ${DESC}\nagent: agent\n---\n${instructions(TYPED)}`, ch);
    },
  },
  claude: {
    label: 'Claude Code (ExitPlanMode hook, reply capture and /thinklink command)',
    apply(H, add, ch) {
      editJson(path.join(H.claude, 'settings.json'), o => {
        setGroupedHook(o, 'PreToolUse', '.*', { type: 'command', command: hookCmd('claude'), timeout: HOOK_TIMEOUT_SEC }, add);
        for (const event of ['UserPromptSubmit', 'Stop']) setGroupedHook(o, event, null, { type: 'command', command: hookCmd('claude'), timeout: CAPTURE_TIMEOUT_SEC }, add);
      }, ch);
      const file = path.join(H.claude, 'commands', 'thinklink.md');
      if (!add) return removeFile(file, ch);
      writeFile(file, `---\ndescription: ${DESC}\nargument-hint: [request | on | off | status]\n---\n${instructions('$ARGUMENTS', { lastReply: true })}`, ch);
    },
  },
  codex: {
    label: 'OpenAI Codex (Stop hook in plan mode, reply capture and /prompts:thinklink)',
    apply(H, add, ch) {
      editJson(path.join(H.codex, 'hooks.json'), o => {
        setGroupedHook(o, 'Stop', null, { type: 'command', command: hookCmd('codex'), timeout: HOOK_TIMEOUT_SEC }, add);
        for (const event of ['PreToolUse', 'UserPromptSubmit']) setGroupedHook(o, event, null, { type: 'command', command: hookCmd('codex'), timeout: CAPTURE_TIMEOUT_SEC }, add);
      }, ch);
      const file = path.join(H.codex, 'prompts', 'thinklink.md');
      if (!add) return removeFile(file, ch);
      writeFile(file, `---\ndescription: ${DESC}\nargument-hint: [request | on | off | status]\n---\n${instructions('$ARGUMENTS', { lastReply: true })}`, ch);
      ch.push('note: Codex hooks may need `[features] codex_hooks = true` in config.toml.');
    },
  },
  gemini: {
    label: 'Gemini CLI (exit_plan_mode hook and /thinklink command)',
    apply(H, add, ch) {
      editJson(path.join(H.gemini, 'settings.json'), o => setGroupedHook(o, 'BeforeTool', '.*', { name: 'thinklink', type: 'command', command: hookCmd('gemini'), timeout: HOOK_TIMEOUT_SEC * 1000 }, add), ch);
      const file = path.join(H.gemini, 'commands', 'thinklink.toml');
      if (!add) return removeFile(file, ch);
      const body = instructions('{{args}}').replace(/"""/g, '\\"\\"\\"');
      writeFile(file, `description = ${JSON.stringify(DESC)}\nprompt = """\n${body}"""\n`, ch);
    },
  },
  windsurf: {
    label: 'Windsurf global workflow /thinklink (no plan hook possible)',
    apply(H, add, ch) {
      const file = path.join(H.windsurf, 'global_workflows', 'thinklink.md');
      if (!add) return removeFile(file, ch);
      writeFile(file, `---\ndescription: ${DESC}\n---\n${instructions(TYPED)}`, ch);
    },
  },
  cline: {
    label: 'Cline workflow /thinklink.md (no plan hook)',
    apply(H, add, ch) {
      const file = path.join(H.cline, 'Workflows', 'thinklink.md');
      if (!add) return removeFile(file, ch);
      writeFile(file, instructions(TYPED), ch);
    },
  },
  roo: {
    label: 'Roo Code command /thinklink (no plan hook)',
    apply(H, add, ch) {
      const file = path.join(H.roo, 'commands', 'thinklink.md');
      if (!add) return removeFile(file, ch);
      writeFile(file, `---\ndescription: ${DESC}\nargument-hint: request | on | off | status\n---\n${instructions('$ARGUMENTS')}`, ch);
    },
  },
  cursor: {
    label: 'Cursor command /thinklink (no plan hook; opt-in required).',
    needsConsent: true,
    apply(H, add, ch) {
      const file = path.join(H.cursor, 'commands', 'thinklink.md');
      if (!add) return removeFile(file, ch);
      writeFile(file, instructions(TYPED), ch);
    },
  },
};

/** Apps found on this machine (by their config folder). Copilot is always included. */
function detect(H) {
  return Object.keys(TARGETS).filter(k => k === 'copilot' || fs.existsSync(H[k]));
}

function run({ add, harness = 'all', home = os.homedir(), allowCursor = false }) {
  const H = homes(home);
  let names = harness === 'all' ? detect(H) : harness.split(',').map(s => s.trim()).filter(Boolean);
  const unknown = names.filter(n => !TARGETS[n]);
  if (unknown.length) throw new Error(`Unknown app: ${unknown.join(', ')}. Use: ${Object.keys(TARGETS).join(', ')}`);
  const lines = [];
  if (add && names.includes('cursor') && !allowCursor) {
    names = names.filter(n => n !== 'cursor');
    lines.push('skipped cursor: add --allow-cursor to install it.');
  }
  for (const n of names) {
    const ch = [];
    TARGETS[n].apply(H, add, ch);
    lines.push(`[${n}] ${TARGETS[n].label}`, ...ch.map(c => `  ${c}`));
  }
  return lines.join('\n');
}

module.exports = { run, TARGETS, homes, hookCmd, BIN };
