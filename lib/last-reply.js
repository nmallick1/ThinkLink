'use strict';
// Saves the final reply that a harness's stop hook sends, so `/thinklink` can open it without
// the agent copying it. Only harnesses whose stop-hook payload is known to contain the reply text
// are supported; others keep the agent-copy flow. Transcripts are never read.
const path = require('node:path');
const core = require('./core');

const REPLY_FIELD = { claude: 'last_assistant_message', codex: 'last_assistant_message' };

function supported(harness) { return Object.hasOwn(REPLY_FIELD, harness); }
function repliesDir() { return path.join(core.home(), 'replies'); }
function stateFile(harness, session) { return path.join(repliesDir(), `${core.sha(`${harness}\0${session}`, 32)}.json`); }
function load(harness, session) {
  const st = core.readJson(stateFile(harness, session), null);
  return st && st.harness === harness && st.session === session ? st : { harness, session, prompts: 0, reply: null };
}

/** Records a hook event. Returns true when the event belonged to the reply flow. */
function record(harness, ev) {
  if (!supported(harness) || !ev || typeof ev !== 'object') return false;
  const session = ev.session_id;
  if (typeof session !== 'string' || !session) return false;
  const st = load(harness, session);
  if (ev.hook_event_name === 'UserPromptSubmit') {
    st.prompts += 1;
  } else if (ev.hook_event_name === 'Stop') {
    const text = ev[REPLY_FIELD[harness]];
    st.reply = { text: typeof text === 'string' && text.trim() ? text : null, prompt: st.prompts, at: new Date().toISOString() };
  } else return false;
  core.writeJson(stateFile(harness, session), st);
  return true;
}

/**
 * Returns { text } for the reply to the prompt just before the current one,
 * or { reason } when it is not known for certain.
 */
function lastReply(harness, session) {
  if (!supported(harness)) return { reason: `The ${harness || 'unknown'} harness does not send the reply text to hooks.` };
  if (typeof session !== 'string' || !session) return { reason: 'The session ID is unknown.' };
  const st = load(harness, session);
  if (!st.reply) return { reason: 'No reply was saved for this session.' };
  if (st.reply.prompt !== st.prompts - 1) return { reason: 'The saved reply is not from the previous turn.' };
  if (!st.reply.text) return { reason: 'The previous turn ended without reply text.' };
  return { text: st.reply.text };
}

module.exports = { supported, record, lastReply, repliesDir };
