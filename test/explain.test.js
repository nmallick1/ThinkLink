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

test('redraw replies are staged, scoped to the requested scene, and applied with revisions', () => {
  const state = explain.initialState(diagram());
  const original = structuredClone(state.scenes[0]);
  const request = explain.addRequest(state, { kind: 'question', path: [], targetId: null, question: 'Redraw this diagram vertically.' });
  const replacement = { ...diagram().scenes[0], elements: [{ id: 'box', type: 'rectangle', x: 0, y: 200 }] };
  assert.throws(() => explain.reply(state, request.id, { answer: 'Redrawn', redraw: { ...replacement, path: ['box'] } }), /path does not match/);
  explain.reply(state, request.id, { answer: 'Redrawn', redraw: replacement });
  assert.deepEqual(state.scenes[0], original);
  assert.equal(request.redraw.status, 'pending');
  explain.applyRedraw(state, request.id, { revision: 0 });
  assert.equal(state.scenes[0].elements[0].y, 200);
  assert.equal(state.scenes[0].revision, 1);
  assert.equal(state.scenes[0].redrawId, request.id);
  assert.equal(state.scenes[0].agentChanged, true);
  assert.equal(state.scenes[0].userChanged, false);
  assert.equal(request.redraw.status, 'applied');
  assert.equal(request.question, 'Redraw this diagram vertically.');
  assert.throws(() => explain.updateScene(state, { ...original, format: 'excalidraw', userChanged: true }), /another tab/);
  assert.throws(() => explain.updateScene(state, { ...original, revision: 1, format: 'excalidraw', userChanged: true }), /diagram was redrawn/);
  explain.updateScene(state, { ...state.scenes[0], format: 'excalidraw', userChanged: false });
  assert.equal(state.scenes[0].redrawId, request.id);
  assert.throws(() => explain.applyRedraw(state, request.id, { revision: 2 }), /No pending redraw/);
});

test('redraws preserve newer edits until an explicit, current-revision replacement', () => {
  const state = explain.initialState(diagram());
  const request = explain.addRequest(state, { kind: 'question', path: [], targetId: 'box', question: 'Redraw it.' });
  explain.updateScene(state, { ...state.scenes[0], format: 'excalidraw', userChanged: true });
  explain.reply(state, request.id, { answer: 'Ready', redraw: diagram().scenes[0] });
  assert.throws(() => explain.applyRedraw(state, request.id, { revision: 1 }), /need confirmation/);
  assert.throws(() => explain.applyRedraw(state, request.id, { revision: 0, replace: true, removedScenes: [] }), /diagram changed/);
  assert.equal(state.scenes[0].userChanged, true);
  assert.equal(request.redraw.status, 'pending');
  explain.applyRedraw(state, request.id, { revision: 1, replace: true, removedScenes: [] });
  assert.equal(state.scenes[0].revision, 2);
});

test('redraws retain compatible details and require confirmation for removed branches and concurrent nested edits', () => {
  const input = diagram();
  input.scenes[0].elements.push({ id: 'keep', type: 'rectangle', x: 200, y: 0 });
  input.scenes.push(
    { path: ['box'], format: 'skeleton', elements: [{ id: 'nested', type: 'rectangle', x: 0, y: 0 }] },
    { path: ['box', 'nested'], format: 'skeleton', elements: [] },
    { path: ['keep'], format: 'skeleton', elements: [] },
  );
  const state = explain.initialState(input);
  const kept = state.scenes[3];
  const request = explain.addRequest(state, { kind: 'question', path: [], targetId: null, question: 'Remove the first branch and redraw.' });
  const replacement = { path: [], format: 'skeleton', elements: [{ id: 'keep', type: 'rectangle', x: 100, y: 100 }] };
  explain.reply(state, request.id, { answer: 'Ready', redraw: replacement });
  assert.throws(() => explain.applyRedraw(state, request.id, { revision: 0 }), /need confirmation/);
  const removedScenes = state.scenes.slice(1, 3).map(scene => ({ path: scene.path, revision: scene.revision }));
  explain.updateScene(state, { ...state.scenes[2], format: 'excalidraw', userChanged: true });
  assert.throws(() => explain.applyRedraw(state, request.id, { revision: 0, replace: true, removedScenes }), /nested diagrams changed/);
  removedScenes[1].revision = 1;
  explain.applyRedraw(state, request.id, { revision: 0, replace: true, removedScenes });
  assert.equal(state.scenes.length, 2);
  assert.equal(state.scenes[1], kept);
  assert.deepEqual(request.redraw.removedPaths, [['box'], ['box', 'nested']]);
});

test('drill-down replies cannot redraw a parent scene', () => {
  const state = explain.initialState(diagram());
  const request = explain.addRequest(state, { kind: 'drill-down', path: [], targetId: 'box' });
  assert.throws(() => explain.reply(state, request.id, { answer: 'No', redraw: diagram().scenes[0] }), /Only a question reply/);
  assert.equal(request.status, 'pending');
  assert.equal(request.redraw, undefined);
});
