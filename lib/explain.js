'use strict';
const fs = require('node:fs');
const path = require('node:path');
const core = require('./core');

const samePath = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const validId = id => typeof id === 'string' && /^[\w.-]{1,128}$/.test(id);
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

function validateScene(scene) {
  if (!scene || !Array.isArray(scene.path) || scene.path.length > 16 || !scene.path.every(validId)) fail('Invalid scene path.');
  if (!Array.isArray(scene.elements) || scene.elements.length > 1000) fail('A scene must contain at most 1000 elements.');
  const ids = new Set();
  for (const element of scene.elements) {
    if (!element || !validId(element.id) || ids.has(element.id) || typeof element.type !== 'string') fail('Scene elements need unique IDs and types.');
    ids.add(element.id);
    if (scene.format === 'skeleton') {
      if (!['rectangle', 'ellipse', 'diamond', 'text', 'arrow', 'line'].includes(element.type) ||
        !Number.isFinite(element.x) || !Number.isFinite(element.y)) fail('Invalid skeleton element type or position.');
      if (['width', 'height'].some(k => element[k] !== undefined &&
        (!Number.isFinite(element[k]) || element[k] < 0 || (['rectangle', 'ellipse', 'diamond'].includes(element.type) && element[k] === 0)))) fail('Invalid element dimensions.');
      if (element.type === 'text' && typeof element.text !== 'string') fail('Text elements need text.');
      if (element.label !== undefined && (!element.label || typeof element.label.text !== 'string')) fail('Invalid box label.');
      if (['arrow', 'line'].includes(element.type) && (!Array.isArray(element.points) || element.points.length < 2 ||
        element.points.some(point => !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)))) fail('Arrows and lines need valid points.');
    }
  }
  if (!['skeleton', 'excalidraw'].includes(scene.format)) fail('Invalid scene format.');
  if (scene.files !== undefined && (!scene.files || typeof scene.files !== 'object' || Array.isArray(scene.files))) fail('Invalid scene files.');
  if (scene.evidence !== undefined && (!scene.evidence || typeof scene.evidence !== 'object' || Array.isArray(scene.evidence))) fail('Invalid evidence.');
  for (const [id, items] of Object.entries(scene.evidence || {})) {
    if (!ids.has(id) || !Array.isArray(items) || items.length > 100 ||
      items.some(item => !item || typeof item.label !== 'string' || typeof item.ref !== 'string' ||
        item.label.length > 1000 || item.ref.length > 4000)) fail('Invalid evidence entry.');
  }
  if (scene.format === 'skeleton') {
    for (const element of scene.elements) {
      for (const binding of [element.start, element.end]) {
        if (binding && (!validId(binding.id) || !ids.has(binding.id))) fail('Arrow bindings must refer to elements in the same scene.');
      }
    }
  }
  return { path: scene.path, format: scene.format, elements: scene.elements,
    files: scene.files || {}, evidence: scene.evidence || {}, revision: 0,
    origin: { format: scene.format, elements: scene.elements, files: scene.files || {} },
    userChanged: false, agentChanged: false };
}

function initialState(input) {
  if (!input || input.version !== 1 || typeof input.title !== 'string' || !input.title.trim() ||
    input.title.length > 500 || !Array.isArray(input.scenes) || !input.scenes.length || input.scenes.length > 200) {
    fail('Expected version 1, a title and 1–200 scenes.');
  }
  const scenes = input.scenes.map(validateScene);
  if (scenes.some(scene => scene.format !== 'skeleton')) fail('Agent scenes must use skeleton format.');
  if (!scenes.some(scene => scene.path.length === 0)) fail('An overview scene is required.');
  const keys = new Set();
  for (const scene of scenes) {
    const key = JSON.stringify(scene.path);
    if (keys.has(key)) fail('Duplicate scene path.');
    keys.add(key);
    if (scene.path.length) {
      const parent = scenes.find(item => samePath(item.path, scene.path.slice(0, -1)));
      const target = scene.path.at(-1);
      if (!parent || !parent.elements.some(element => element.id === target && !element.isDeleted && ['rectangle', 'diamond', 'ellipse'].includes(element.type))) fail('A scene path must refer to a box in its parent scene.');
    }
  }
  const state = { version: 1, title: input.title, scenes, requests: [] };
  if (Buffer.byteLength(JSON.stringify(state)) > core.LIMITS.bodyBytes) fail('Explain state exceeds the 10 MB limit.', 413);
  return state;
}

function stateFile(dir) { return path.join(dir, 'explain.json'); }
function read(dir) {
  const state = JSON.parse(fs.readFileSync(stateFile(dir), 'utf8'));
  if (!state || state.version !== 1) fail('Invalid explain state.');
  for (const scene of state.scenes) {
    if (scene.agentChanged === undefined) {
      scene.agentChanged = state.requests.some(request => request.kind === 'drill-down' &&
        request.status === 'answered' && samePath(scene.path, [...request.path, request.targetId]));
    }
  }
  return state;
}
function write(dir, state) {
  if (Buffer.byteLength(JSON.stringify(state)) > core.LIMITS.bodyBytes) fail('Explain state exceeds the 10 MB limit.', 413);
  core.writeJson(stateFile(dir), state);
}
function findScene(state, scenePath) {
  if (!Array.isArray(scenePath) || scenePath.length > 16 || !scenePath.every(validId)) fail('Invalid scene path.');
  const scene = state.scenes.find(item => samePath(item.path, scenePath));
  if (!scene) fail('Scene not found.', 404);
  return scene;
}
function updateScene(state, body) {
  const current = findScene(state, body.path);
  if (!Number.isInteger(body.revision) || body.revision !== current.revision) fail('This scene changed in another tab. Your edits were not saved.', 409);
  if (body.redrawId !== current.redrawId) fail('This diagram was redrawn. Reload it before saving edits.', 409);
  const next = validateScene({ ...body, evidence: current.evidence });
  if (next.format !== 'excalidraw') fail('Saved scenes must use Excalidraw format.');
  if (typeof body.userChanged !== 'boolean') fail('A user-change status is required.');
  next.origin = current.origin;
  next.userChanged = body.userChanged;
  next.agentChanged = !!current.agentChanged;
  if (current.redrawId) next.redrawId = current.redrawId;
  next.revision = current.revision + 1;
  state.scenes[state.scenes.indexOf(current)] = next;
  return next;
}
function addRequest(state, body) {
  if (state.requests.length >= 100) fail('This exploration has reached the 100-request limit.', 413);
  if (!['drill-down', 'question'].includes(body.kind)) fail('Invalid request type.');
  const scene = findScene(state, body.path);
  if (body.targetId !== null && (!validId(body.targetId) || !scene.elements.some(element => element.id === body.targetId && !element.isDeleted))) fail('The target no longer exists.');
  if (body.kind === 'drill-down' && !body.targetId) fail('Select a box to drill down.');
  if (body.kind === 'drill-down' && body.path.length >= 16) fail('The maximum diagram depth is 16 levels.');
  if (body.kind === 'drill-down' && !scene.elements.some(element => element.id === body.targetId && ['rectangle', 'diamond', 'ellipse'].includes(element.type))) fail('Drill down requires a box.');
  if (body.kind === 'question' && (typeof body.question !== 'string' || !body.question.trim() || body.question.length > 20000)) fail('A question is required.');
  if (body.kind === 'drill-down' && state.scenes.some(s => samePath(s.path, [...body.path, body.targetId]))) fail('This detail already exists.', 409);
  if (state.requests.some(r => r.status === 'pending' && r.kind === 'drill-down' &&
    body.kind === 'drill-down' && samePath(r.path, body.path) && r.targetId === body.targetId)) fail('This detail is already requested.', 409);
  const request = { id: core.newId('q'), kind: body.kind, path: body.path, targetId: body.targetId,
    question: body.kind === 'question' ? body.question.trim() : '', sceneRevision: scene.revision,
    scene: structuredClone(scene),
    status: 'pending', createdAt: new Date().toISOString() };
  state.requests.push(request);
  return request;
}
function reply(state, requestId, body) {
  const request = state.requests.find(item => item.id === requestId);
  if (!request) fail('Request not found.', 404);
  if (request.status !== 'pending') fail('This request already has a reply.', 409);
  if (!body || typeof body.answer !== 'string' || !body.answer.trim() || body.answer.length > 50000) fail('A reply is required.');
  if (body.redraw !== undefined) {
    if (request.kind !== 'question' || body.scene !== undefined) fail('Only a question reply can propose a redraw, without a detail scene.');
    const scene = validateScene(body.redraw);
    if (scene.format !== 'skeleton') fail('Agent scenes must use skeleton format.');
    if (!samePath(scene.path, request.path)) fail('The redraw path does not match the request.');
    findScene(state, request.path);
    request.redraw = { status: 'pending', scene };
  }
  if (request.kind === 'drill-down') {
    if (body.scene !== undefined && body.scene !== null) {
      const parent = findScene(state, request.path);
      if (!parent.elements.some(element => element.id === request.targetId && !element.isDeleted)) fail('The target was deleted. The detail was not added.', 409);
      if (parent.revision !== request.sceneRevision) fail('The parent scene changed while the agent was working. The detail was not added.', 409);
      const scene = validateScene(body.scene);
      if (scene.format !== 'skeleton') fail('Agent scenes must use skeleton format.');
      if (!samePath(scene.path, [...request.path, request.targetId])) fail('The detail path does not match the request.');
      if (state.scenes.some(item => samePath(item.path, scene.path))) fail('This detail already exists.', 409);
      scene.agentChanged = true;
      state.scenes.push(scene);
    }
  } else if (body.scene !== undefined) {
    fail('A question reply cannot replace a scene. User edits are preserved.');
  }
  request.answer = body.answer.trim();
  request.status = 'answered';
  request.answeredAt = new Date().toISOString();
  return request;
}

function redrawRemovals(state, replacement) {
  const boxes = new Set(replacement.elements.filter(element =>
    !element.isDeleted && ['rectangle', 'diamond', 'ellipse'].includes(element.type)).map(element => element.id));
  return state.scenes.filter(scene => scene.path.length > replacement.path.length &&
    replacement.path.every((id, index) => scene.path[index] === id) &&
    !boxes.has(scene.path[replacement.path.length]));
}

function applyRedraw(state, requestId, body) {
  const request = state.requests.find(item => item.id === requestId);
  if (!request || request.redraw?.status !== 'pending') fail('No pending redraw was found.', 409);
  const current = findScene(state, request.path);
  if (!Number.isInteger(body.revision) || body.revision !== current.revision) fail('This diagram changed. Reload the redraw notice and try again.', 409);
  const removed = redrawRemovals(state, request.redraw.scene);
  if (body.replace !== true && (current.revision !== request.sceneRevision || removed.length)) {
    fail('Newer edits or nested diagrams need confirmation before reloading.', 409);
  }
  const removals = removed.map(scene => ({ path: scene.path, revision: scene.revision }));
  if (body.replace === true && JSON.stringify(body.removedScenes) !== JSON.stringify(removals)) {
    fail('The nested diagrams changed. Review the redraw again before replacing them.', 409);
  }
  const scene = validateScene(request.redraw.scene);
  scene.revision = current.revision + 1;
  scene.agentChanged = true;
  scene.redrawId = request.id;
  state.scenes = state.scenes.filter(item => !removed.includes(item));
  state.scenes[state.scenes.indexOf(current)] = scene;
  request.redraw.status = 'applied';
  request.redraw.removedPaths = removed.map(item => item.path);
  request.redraw.appliedAt = new Date().toISOString();
  return state;
}

module.exports = { initialState, read, write, findScene, updateScene, addRequest, reply, applyRedraw, stateFile };
