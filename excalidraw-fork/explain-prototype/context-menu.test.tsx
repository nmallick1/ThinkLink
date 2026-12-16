import React from "react";
import { vi } from "vitest";

import { Excalidraw } from "../packages/excalidraw";
import { Pointer, UI } from "../packages/excalidraw/tests/helpers/ui";
import {
  fireEvent,
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
} from "../packages/excalidraw/tests/test-utils";

describe("drill-down context menu", () => {
  beforeAll(() => mockBoundingClientRect());
  afterAll(() => restoreOriginalGetBoundingClientRect());

  it("passes the clicked box to the host without hiding existing actions", async () => {
    const onDrillDown = vi.fn();
    await render(<Excalidraw onDrillDown={onDrillDown} />);
    const rectangle = UI.createElement("rectangle", { x: 10, y: 10, size: 50 });
    const mouse = new Pointer("mouse");
    mouse.rightClickAt(10, 30);
    const menu = UI.queryContextMenu();
    const drill = menu?.querySelector('[data-testid="drillDown"]');
    expect(drill).toBeTruthy();
    expect(menu?.querySelector('[data-testid="copy"]')).toBeTruthy();
    fireEvent.click(drill!);
    expect(onDrillDown).toHaveBeenCalledWith(
      expect.objectContaining({ id: rectangle.id }),
    );
  });

  it("does not add the action without a host callback", async () => {
    await render(<Excalidraw />);
    UI.createElement("rectangle", { x: 10, y: 10, size: 50 });
    new Pointer("mouse").rightClickAt(10, 30);
    expect(
      UI.queryContextMenu()?.querySelector('[data-testid="drillDown"]'),
    ).toBeNull();
  });
});
