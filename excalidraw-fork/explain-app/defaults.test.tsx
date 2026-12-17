import React from "react";

import { Excalidraw } from "../packages/excalidraw";
import { convertToExcalidrawElements } from "../packages/element/src";
import { render } from "../packages/excalidraw/tests/test-utils";

import { editorDefaults, withDiagramDefaults } from "./defaults";

it("uses Architect, Round and Small when the editor creates elements", async () => {
  await render(<Excalidraw initialData={{ appState: editorDefaults }} />);
  expect(window.h.state.currentItemRoughness).toBe(0);
  expect(window.h.state.currentItemRoundness).toBe("round");
  expect(window.h.state.currentItemFontSize).toBe(16);
});

it("defaults skeleton shapes and text without overriding explicit styles", () => {
  const skeleton = [
    {
      id: "box",
      type: "rectangle" as const,
      x: 0,
      y: 0,
      label: { text: "Default label" },
    },
    { id: "diamond", type: "diamond" as const, x: 200, y: 0 },
    { id: "note", type: "text" as const, x: 0, y: 200, text: "Default text" },
    {
      id: "custom",
      type: "rectangle" as const,
      x: 400,
      y: 0,
      roughness: 2,
      roundness: null,
      label: { text: "Custom label", fontSize: 28 },
    },
    {
      id: "heading",
      type: "text" as const,
      x: 0,
      y: 300,
      text: "Heading",
      fontSize: 36,
    },
  ];
  const before = structuredClone(skeleton);
  const elements = convertToExcalidrawElements(withDiagramDefaults(skeleton), {
    regenerateIds: false,
  });
  const box = elements.find((element) => element.id === "box")!;
  const diamond = elements.find((element) => element.id === "diamond")!;
  const custom = elements.find((element) => element.id === "custom")!;
  expect(box.roughness).toBe(0);
  expect(box.roundness).toEqual({ type: 3 });
  expect(diamond.roundness).toEqual({ type: 2 });
  expect(custom.roughness).toBe(2);
  expect(custom.roundness).toBeNull();
  for (const [id, containerId, fontSize] of [
    ["note", null, 16],
    [null, "box", 16],
    [null, "custom", 28],
    ["heading", null, 36],
  ]) {
    expect(
      elements.find(
        (element) =>
          element.type === "text" &&
          (id ? element.id === id : element.containerId === containerId),
      ),
    ).toMatchObject({ fontSize });
  }
  expect(skeleton).toEqual(before);
});
