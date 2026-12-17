import type { Request, Scene, State } from "./types";

const key = (path: readonly string[]) => JSON.stringify(path);

export function availableRedraws(local: State, remote: State) {
  return remote.requests.filter((request) => {
    const current = local.scenes.find(
      (scene) => key(scene.path) === key(request.path),
    );
    return (
      current &&
      request.redraw &&
      (request.redraw.status === "pending" ||
        (current.redrawId !== request.id &&
          remote.scenes.some((scene) => scene.redrawId === request.id)))
    );
  });
}

export function redrawRemovals(scenes: readonly Scene[], replacement: Scene) {
  const boxes = new Set(
    replacement.elements
      .filter(
        (element) =>
          !element.isDeleted &&
          ["rectangle", "diamond", "ellipse"].includes(element.type),
      )
      .map((element) => element.id),
  );
  return scenes.filter(
    (scene) =>
      scene.path.length > replacement.path.length &&
      replacement.path.every((id, index) => scene.path[index] === id) &&
      !boxes.has(scene.path[replacement.path.length]),
  );
}

export function canAutoRedraw(
  local: State,
  remote: State,
  request: Request,
  dirty: ReadonlySet<string>,
) {
  const current = local.scenes.find(
    (scene) => key(scene.path) === key(request.path),
  );
  const saved = remote.scenes.find(
    (scene) => key(scene.path) === key(request.path),
  );
  if (
    !current ||
    !saved ||
    !request.redraw ||
    dirty.has(key(request.path)) ||
    current.revision > request.sceneRevision
  ) {
    return false;
  }
  if (request.redraw.status === "pending") {
    return (
      saved.revision === request.sceneRevision &&
      redrawRemovals(remote.scenes, request.redraw.scene).length === 0 &&
      redrawRemovals(local.scenes, request.redraw.scene).length === 0
    );
  }
  return (
    saved.redrawId === request.id &&
    !redrawRemovals(local.scenes, saved).some((scene) =>
      dirty.has(key(scene.path)),
    )
  );
}

export function acceptRedraw(
  local: State,
  remote: State,
  requestId: string,
  dirty: Set<string>,
) {
  const request = remote.requests.find((item) => item.id === requestId);
  const scene = remote.scenes.find((item) => item.redrawId === requestId);
  if (!request || request.redraw?.status !== "applied" || !scene) {
    throw new Error(
      "This redraw is no longer current. Review the latest reply.",
    );
  }
  const removed = new Set(
    redrawRemovals(local.scenes, scene).map((item) => key(item.path)),
  );
  removed.add(key(scene.path));
  for (const sceneKey of removed) {
    dirty.delete(sceneKey);
  }
  return {
    ...local,
    scenes: [
      ...local.scenes.filter((item) => !removed.has(key(item.path))),
      scene,
      ...remote.scenes.filter(
        (item) =>
          !removed.has(key(item.path)) &&
          !local.scenes.some(
            (existing) => key(existing.path) === key(item.path),
          ),
      ),
    ],
    requests: remote.requests,
  };
}
