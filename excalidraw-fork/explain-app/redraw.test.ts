import { convertToExcalidrawElements } from "../packages/element/src";

import {
  acceptRedraw,
  availableRedraws,
  canAutoRedraw,
  redrawRemovals,
} from "./redraw";

import type { Request, Scene, State } from "./types";

const scene = (path: string[] = [], id = "box"): Scene => {
  const elements = convertToExcalidrawElements(
    [{ id, type: "rectangle", x: 0, y: 0 }],
    { regenerateIds: false },
  );
  return {
    path,
    format: "excalidraw",
    elements,
    files: {},
    evidence: {},
    revision: 3,
    origin: { format: "excalidraw", elements, files: {} },
  };
};
const request = (): Request => ({
  id: "redraw",
  kind: "question",
  path: [],
  targetId: null,
  question: "Redraw vertically",
  sceneRevision: 3,
  status: "answered",
  redraw: { status: "pending", scene: scene() },
});
const state = (): State => ({
  title: "Test",
  scenes: [scene()],
  requests: [request()],
});

it("auto-loads only when no newer saved or unsaved edits exist", () => {
  const local = state();
  const remote = state();
  expect(canAutoRedraw(local, remote, remote.requests[0], new Set())).toBe(
    true,
  );
  expect(
    canAutoRedraw(local, remote, remote.requests[0], new Set(["[]"])),
  ).toBe(false);
  remote.scenes[0].revision++;
  expect(canAutoRedraw(local, remote, remote.requests[0], new Set())).toBe(
    false,
  );
  remote.scenes[0].revision--;
  local.scenes[0].revision++;
  expect(canAutoRedraw(local, remote, remote.requests[0], new Set())).toBe(
    false,
  );
});

it("preserves compatible nested scenes and requires confirmation for removed branches", () => {
  const local = state();
  local.scenes.push(scene(["box"], "child"), scene(["box", "child"]));
  const remote = structuredClone(local);
  expect(canAutoRedraw(local, remote, remote.requests[0], new Set())).toBe(
    true,
  );
  remote.requests[0].redraw!.scene = scene([], "replacement");
  expect(
    redrawRemovals(local.scenes, remote.requests[0].redraw!.scene),
  ).toHaveLength(2);
  expect(canAutoRedraw(local, remote, remote.requests[0], new Set())).toBe(
    false,
  );
});

it("does not adopt another tab's redraw over dirty descendants or a newer local scene", () => {
  const local = state();
  local.scenes.push(scene(["box"]));
  const remote = state();
  remote.scenes[0] = {
    ...scene([], "replacement"),
    redrawId: "redraw",
    revision: 4,
  };
  remote.requests[0].redraw!.status = "applied";
  expect(canAutoRedraw(local, remote, remote.requests[0], new Set())).toBe(
    true,
  );
  expect(
    canAutoRedraw(local, remote, remote.requests[0], new Set(['["box"]'])),
  ).toBe(false);
  local.scenes[0].revision = 4;
  expect(canAutoRedraw(local, remote, remote.requests[0], new Set())).toBe(
    false,
  );
});

it("accepts only the requested redraw and clears dirty state only for replaced or removed scenes", () => {
  const local = state();
  local.scenes.push(scene(["box"], "child"), scene(["other"]));
  const remote = state();
  remote.scenes[0] = { ...scene([], "other"), redrawId: "redraw", revision: 4 };
  remote.scenes.push(scene(["other"]));
  remote.requests[0].redraw!.status = "applied";
  const dirty = new Set(["[]", '["box"]', '["other"]']);
  const next = acceptRedraw(local, remote, "redraw", dirty);
  expect(next.scenes.find((item) => item.path.length === 0)).toBe(
    remote.scenes[0],
  );
  expect(next.scenes.find((item) => item.path[0] === "other")).toBe(
    local.scenes[2],
  );
  expect(next.scenes.some((item) => item.path[0] === "box")).toBe(false);
  expect([...dirty]).toEqual(['["other"]']);
  expect(next.requests).toBe(remote.requests);
  expect(availableRedraws(next, remote)).toEqual([]);
  expect(() => acceptRedraw(local, remote, "missing", dirty)).toThrow(
    /no longer current/,
  );
});

it("does not offer an obsolete applied redraw after a newer redraw is active", () => {
  const local = state();
  const remote = state();
  remote.requests[0].redraw!.status = "applied";
  remote.scenes[0].redrawId = "newer";
  expect(availableRedraws(local, remote)).toEqual([]);
});
