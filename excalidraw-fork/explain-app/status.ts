import type { ExcalidrawElement } from "../packages/element/src/types";

type SceneStatus = {
  path: readonly string[];
  userChanged?: boolean;
  agentChanged?: boolean;
};

const signatures = (elements: readonly ExcalidrawElement[]) => {
  const labels = new Map<string, ExcalidrawElement & { type: "text" }>();
  for (const element of elements) {
    if (element.type === "text" && element.containerId && !element.isDeleted) {
      labels.set(element.containerId, element);
    }
  }
  return elements
    .filter(
      (element) =>
        !element.isDeleted && !(element.type === "text" && element.containerId),
    )
    .map((element) => ({
      id: element.id,
      signature: JSON.stringify([
        element.type,
        element.type === "arrow" || element.type === "line"
          ? null
          : element.type === "text"
          ? [element.autoResize, element.autoResize ? null : element.width]
          : [element.width, element.height],
        element.angle,
        element.strokeColor,
        element.backgroundColor,
        element.fillStyle,
        element.strokeStyle,
        element.strokeWidth,
        element.roughness,
        element.opacity,
        element.groupIds,
        element.frameId,
        element.link,
        element.roundness,
        (() => {
          const text =
            element.type === "text" ? element : labels.get(element.id);
          return text
            ? [
                text.text,
                text.fontSize,
                text.fontFamily,
                text.textAlign,
                text.verticalAlign,
                text.strokeColor,
              ]
            : null;
        })(),
        element.type === "arrow" || element.type === "line"
          ? [
              element.startBinding?.elementId ?? null,
              element.endBinding?.elementId ?? null,
              element.startArrowhead,
              element.endArrowhead,
              element.startBinding && element.endBinding
                ? null
                : element.startBinding || element.endBinding
                ? (() => {
                    const point = element.startBinding
                      ? element.points[element.points.length - 1]
                      : element.points[0];
                    return [element.x + point[0], element.y + point[1]];
                  })()
                : element.points,
            ]
          : "points" in element
          ? element.points
          : null,
        "fileId" in element ? element.fileId : null,
      ]),
    }));
};

export function compareScenes(
  original: readonly ExcalidrawElement[],
  current: readonly ExcalidrawElement[],
) {
  const before = signatures(original);
  const after = signatures(current);
  const byId = new Map(before.map((item) => [item.id, item.signature]));
  return {
    changed:
      before.length !== after.length ||
      after.some((item) => byId.get(item.id) !== item.signature),
    changedIds: new Set(
      after
        .filter((item) => byId.get(item.id) !== item.signature)
        .map((item) => item.id),
    ),
  };
}

export function descendantChanges(
  scenes: readonly SceneStatus[],
  path: readonly string[],
  id: string,
) {
  const prefix = [...path, id];
  const descendants = scenes.filter(
    (scene) =>
      scene.path.length >= prefix.length &&
      prefix.every((part, index) => scene.path[index] === part),
  );
  return {
    agent: descendants.some((scene) => scene.agentChanged),
    user: descendants.some((scene) => scene.userChanged),
  };
}
