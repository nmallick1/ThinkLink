import React, { useState } from "react";

import { Excalidraw } from "../packages/excalidraw";
import {
  fireEvent,
  render,
  waitFor,
  withExcalidrawDimensions,
} from "../packages/excalidraw/tests/test-utils";

import { FeedbackSidebar, feedbackSidebarState } from "./FeedbackSidebar";

function Editor({ viewModeEnabled = false }: { viewModeEnabled?: boolean }) {
  const [draft, setDraft] = useState("");
  const [width, setWidth] = useState(302);
  return (
    <Excalidraw
      initialData={{ appState: feedbackSidebarState }}
      sidebarWidth={width}
      viewModeEnabled={viewModeEnabled}
    >
      <FeedbackSidebar
        resize={{ width, minimum: 260, maximum: 800, onResize: setWidth }}
      >
        <label>
          Question
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
      </FeedbackSidebar>
    </Excalidraw>
  );
}

it("opens Feedback in the native docked sidebar and reopens it with the native trigger", async () => {
  const ui = await render(<Editor />);
  await withExcalidrawDimensions({ width: 1920, height: 1080 }, async () => {
    const feedback = await ui.findByRole("tab", { name: "Feedback" });
    expect(feedback).toHaveAttribute("aria-selected", "true");
    expect(ui.getAllByRole("tab")).toHaveLength(3);
    expect(ui.getByTestId("sidebar-dock")).toHaveClass("selected");
    fireEvent.click(ui.getByTestId("sidebar-close"));
    await waitFor(() => expect(ui.queryByRole("tabpanel")).toBeNull());
    fireEvent.click(
      ui.getByRole("button", { name: "Feedback, search and library" }),
    );
    await waitFor(() =>
      expect(ui.getByRole("tab", { name: "Feedback" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    fireEvent.click(ui.getByTestId("sidebar-dock"));
    await waitFor(() =>
      expect(ui.getByTestId("sidebar-dock")).not.toHaveClass("selected"),
    );
  });
});

it("preserves the feedback draft when switching tabs and closing the sidebar", async () => {
  const ui = await render(<Editor />);
  const question = await ui.findByRole("textbox", { name: "Question" });
  fireEvent.change(question, { target: { value: "Keep my feedback" } });
  fireEvent.mouseDown(ui.getAllByRole("tab")[1], { button: 0, ctrlKey: false });
  await waitFor(() =>
    expect(ui.queryByRole("textbox", { name: "Question" })).toBeNull(),
  );
  fireEvent.mouseDown(ui.getByRole("tab", { name: "Feedback" }), {
    button: 0,
    ctrlKey: false,
  });

  expect(ui.getByRole("textbox", { name: "Question" })).toHaveValue(
    "Keep my feedback",
  );
  fireEvent.click(ui.getByTestId("sidebar-close"));
  fireEvent.click(
    await ui.findByRole("button", { name: "Feedback, search and library" }),
  );
  expect(await ui.findByRole("textbox", { name: "Question" })).toHaveValue(
    "Keep my feedback",
  );
});

it("resizes the native sidebar with arrow keys within its width limits", async () => {
  const ui = await render(<Editor />);
  const handle = await ui.findByRole("separator", { name: "Resize sidebar" });
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(handle).toHaveAttribute("aria-valuenow", "312");
  expect(
    ui.container
      .querySelector<HTMLElement>(".excalidraw")!
      .style.getPropertyValue("--right-sidebar-width"),
  ).toBe("312px");
  fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
  expect(handle).toHaveAttribute("aria-valuenow", "262");
  fireEvent.keyDown(handle, { key: "Home" });
  expect(handle).toHaveAttribute("aria-valuenow", "260");
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(handle).toHaveAttribute("aria-valuenow", "260");
  fireEvent.keyDown(handle, { key: "End" });
  expect(handle).toHaveAttribute("aria-valuenow", "800");
});

it("captures pointer drags, clamps the width and stops resizing on release", async () => {
  const ui = await render(<Editor />);
  const handle = await ui.findByRole("separator", { name: "Resize sidebar" });
  handle.setPointerCapture = vi.fn();
  Object.defineProperty(handle, "releasePointerCapture", { value: vi.fn() });
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500 });
  expect(handle.setPointerCapture).toHaveBeenCalledWith(1);
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 600 });
  expect(handle).toHaveAttribute("aria-valuenow", "260");
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: -500 });
  expect(handle).toHaveAttribute("aria-valuenow", "800");
  fireEvent.pointerUp(handle, { pointerId: 1 });
  expect(handle.releasePointerCapture).toHaveBeenCalledWith(1);
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 500 });
  expect(handle).toHaveAttribute("aria-valuenow", "800");
});

it("keeps the native reopen icon after closing a read-only sidebar", async () => {
  const ui = await render(<Editor viewModeEnabled />);
  await ui.findByRole("tab", { name: "Feedback" });
  fireEvent.click(ui.getByTestId("sidebar-close"));
  const trigger = await ui.findByRole("button", {
    name: "Feedback, search and library",
  });
  fireEvent.click(trigger);
  expect(await ui.findByRole("tab", { name: "Feedback" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(window.h.state.viewModeEnabled).toBe(true);
});

it("keeps the editor's fallback Library trigger hidden in read-only mode", async () => {
  const ui = await render(<Excalidraw viewModeEnabled />);
  expect(
    ui.container.querySelector(".sidebar-trigger__label-element"),
  ).toBeNull();
});
