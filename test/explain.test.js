'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const explain = require('../lib/explain');

const diagram = () => ({
  version: 1, title: 'Flow',
  scenes: [{ path: [], format: 'skeleton', elements: [{ id: 'box', type: 'rectangle', x: 0, y: 0 }],
    evidence: { box: [{ label: 'Source', ref: 'src\\flow.js:1' }] } }],
});

test('explain validates paths and retains box evidence', () => {
  const state = explain.initialState(diagram());
  assert.equal(state.scenes[0].evidence.box[0].ref, 'src\\flow.js:1');
  const invalid = diagram();
  invalid.scenes.push({ path: ['missing'], format: 'skeleton', elements: [] });
  assert.throws(() => explain.initialState(invalid), /parent scene/);
  const badShape = diagram();
  badShape.scenes[0].elements[0].x = null;
  assert.throws(() => explain.initialState(badShape), /position/);
});

test('scene saves detect stale edits and do not replace evidence', () => {
  const state = explain.initialState(diagram());
  const scene = { ...state.scenes[0], format: 'excalidraw', evidence: {}, userChanged: true };
  assert.equal(explain.updateScene(state, scene).revision, 1);
  assert.equal(state.scenes[0].userChanged, true);
  assert.equal(state.scenes[0].evidence.box.length, 1);
  assert.throws(() => explain.updateScene(state, scene), /another tab/);
});

test('drill-down requests are durable until answered and cannot overwrite a detail', () => {
  const state = explain.initialState(diagram());
  const request = explain.addRequest(state, { kind: 'drill-down', path: [], targetId: 'box' });
  assert.throws(() => explain.addRequest(state, { kind: 'drill-down', path: [], targetId: 'box' }), /already requested/);
  assert.throws(() => explain.reply(state, request.id, { answer: 'Details', scene: { path: ['other'], format: 'skeleton', elements: [] } }), /does not match/);
  explain.reply(state, request.id, { answer: 'Details', scene: { path: ['box'], format: 'skeleton', elements: [] } });
  assert.equal(request.status, 'answered');
  assert.equal(state.scenes.length, 2);
  assert.equal(state.scenes[1].agentChanged, true);
  explain.updateScene(state, { ...state.scenes[1], format: 'excalidraw', userChanged: true });
  assert.equal(state.scenes[1].agentChanged, true);
  assert.equal(state.scenes[1].userChanged, true);
  assert.throws(() => explain.reply(state, request.id, { answer: 'Again' }), /already has a reply/);
});

test('question replies cannot overwrite an edited scene', () => {
  const state = explain.initialState(diagram());
  const request = explain.addRequest(state, { kind: 'question', path: [], targetId: 'box', question: 'Why?' });
  assert.throws(() => explain.reply(state, request.id, { answer: 'Answer', scene: state.scenes[0] }), /cannot replace/);
  assert.equal(state.scenes[0].revision, 0);
  explain.reply(state, request.id, { answer: 'Because.' });
  assert.equal(request.answer, 'Because.');
});
