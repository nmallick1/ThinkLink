import { convertToExcalidrawElements } from "../packages/element/src";
import { pointFrom } from "../packages/math/src";

import { compareScenes, descendantChanges } from "./status";

import type { LocalPoint } from "../packages/math/src";

describe("diagram change status", () => {
  const scene = () =>
    convertToExcalidrawElements(
      [
        {
          type: "rectangle",
          id: "box",
          x: 10,
          y: 20,
          width: 120,
          height: 80,
          label: { text: "Box" },
        },
        { type: "text", id: "note", x: 20, y: 160, text: "Note" },
      ],
      { regenerateIds: false },
    );

  it("detects edits, additions, deletions and bound label changes", () => {
    const original = scene();
    expect(compareScenes(original, scene()).changed).toBe(false);
    const moved = original.map((item) =>
      item.id === "box" ? { ...item, x: item.x + 10 } : item,
    );
    expect(compareScenes(original, moved).changed).toBe(false);
    expect(
      compareScenes(
        original,
        original.filter((item) => item.id !== "note"),
      ).changed,
    ).toBe(true);
    const changedLabel = original.map((item) =>
      item.type === "text" && item.containerId === "box"
        ? { ...item, text: "Changed" }
        : item,
    );
    expect(compareScenes(original, changedLabel).changedIds.has("box")).toBe(
      true,
    );
    expect(
      compareScenes(original, [
        ...original,
        ...scene()
          .filter((item) => item.id === "note")
          .map((item) => ({ ...item, id: "new" })),
      ]).changed,
    ).toBe(true);
  });

  it("ignores arrow movement but detects text changes", () => {
    const original = convertToExcalidrawElements(
      [
        { type: "arrow", id: "arrow", x: 10, y: 20 },
        { type: "text", id: "note", x: 10, y: 120, text: "Original" },
      ],
      { regenerateIds: false },
    );
    const movedArrow = original.map((item) =>
      item.id === "arrow" ? { ...item, y: item.y + 10 } : item,
    );
    expect(compareScenes(original, movedArrow).changed).toBe(false);
    const editedNote = original.map((item) =>
      item.type === "text" ? { ...item, text: "Changed" } : item,
    );
    expect(compareScenes(original, editedNote).changed).toBe(true);
  });

  it("ignores measured text dimensions but detects user-chosen text width", () => {
    const original = scene();
    const remeasured = original.map((item) =>
      item.id === "note"
        ? { ...item, width: item.width - 0.26, height: item.height + 1 }
        : item,
    );
    expect(compareScenes(original, remeasured).changed).toBe(false);
    const fixedWidth = original.map((item) =>
      item.id === "note" && item.type === "text"
        ? { ...item, autoResize: false }
        : item,
    );
    expect(compareScenes(original, fixedWidth).changed).toBe(true);
    const resized = fixedWidth.map((item) =>
      item.id === "note" ? { ...item, width: item.width + 20 } : item,
    );
    expect(compareScenes(fixedWidth, resized).changed).toBe(true);
  });

  it("ignores rerouting from a moved bound box but detects a changed connection", () => {
    const original = convertToExcalidrawElements(
      [
        { type: "rectangle", id: "a", x: 10, y: 20 },
        { type: "rectangle", id: "b", x: 200, y: 20 },
        { type: "rectangle", id: "c", x: 400, y: 20 },
        {
          type: "arrow",
          id: "edge",
          x: 110,
          y: 70,
          start: { id: "a" },
          end: { id: "b" },
        },
      ],
      { regenerateIds: false },
    );
    const rerouted = original.map((item) =>
      item.id === "a"
        ? { ...item, x: item.x + 50 }
        : item.type === "arrow"
        ? {
            ...item,
            x: item.x + 50,
            width: item.width - 50,
            startBinding: item.startBinding && {
              ...item.startBinding,
              fixedPoint: [0.8, 0.4] as [number, number],
            },
          }
        : item,
    );
    expect(compareScenes(original, rerouted).changed).toBe(false);
    const rebound = original.map((item) =>
      item.type === "arrow" && item.endBinding
        ? { ...item, endBinding: { ...item.endBinding, elementId: "c" } }
        : item,
    );
    expect(compareScenes(original, rebound).changed).toBe(true);
  });

  it("detects edits to free endpoints and unbound lines", () => {
    const original = convertToExcalidrawElements(
      [
        { type: "rectangle", id: "a", x: 10, y: 20 },
        { type: "arrow", id: "edge", x: 110, y: 70, start: { id: "a" } },
        { type: "line", id: "line", x: 10, y: 200 },
      ],
      { regenerateIds: false },
    );
    const arrow = original.find((item) => item.type === "arrow")!;
    if (arrow.type !== "arrow") {
      throw new Error("Missing arrow");
    }
    const last = arrow.points[arrow.points.length - 1];
    const rerouted = original.map((item) =>
      item.id === "a"
        ? { ...item, x: item.x + 10 }
        : item.type === "arrow"
        ? {
            ...item,
            x: item.x + 10,
            points: [
              item.points[0],
              pointFrom<LocalPoint>(last[0] - 10, last[1]),
            ],
          }
        : item,
    );
    expect(compareScenes(original, rerouted).changed).toBe(false);
    const movedFreeEnd = original.map((item) =>
      item.type === "arrow"
        ? {
            ...item,
            points: [
              item.points[0],
              pointFrom<LocalPoint>(last[0] + 20, last[1]),
            ],
          }
        : item,
    );
    expect(compareScenes(original, movedFreeEnd).changed).toBe(true);
    const editedLine = original.map((item) =>
      item.type === "line"
        ? {
            ...item,
            points: [
              pointFrom<LocalPoint>(0, 0),
              pointFrom<LocalPoint>(200, 30),
            ],
          }
        : item,
    );
    expect(compareScenes(original, editedLine).changed).toBe(true);
  });

  it("aggregates agent and user changes only from matching descendants", () => {
    const scenes = [
      { path: ["parent"], agentChanged: true },
      { path: ["parent", "child"], userChanged: true },
      { path: ["other"], agentChanged: true, userChanged: true },
    ];
    expect(descendantChanges(scenes, [], "parent")).toEqual({
      agent: true,
      user: true,
    });
    expect(descendantChanges(scenes, ["parent"], "child")).toEqual({
      agent: false,
      user: true,
    });
    expect(descendantChanges(scenes, [], "unrelated")).toEqual({
      agent: false,
      user: false,
    });
  });
});
