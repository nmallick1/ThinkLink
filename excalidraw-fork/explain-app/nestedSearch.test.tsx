import React from "react";

import { CLASSES, KEYS } from "@excalidraw/common";

import { Excalidraw } from "../packages/excalidraw";
import { API } from "../packages/excalidraw/tests/helpers/api";
import { Keyboard } from "../packages/excalidraw/tests/helpers/ui";
import { updateTextEditor } from "../packages/excalidraw/tests/queries/dom";
import {
  fireEvent,
  render,
  waitFor,
} from "../packages/excalidraw/tests/test-utils";

it("finds nested text and frame names and navigates to their scenes", async () => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  const root = API.createElement({
    type: "text",
    text: "needle root",
    x: 0,
    y: 0,
  });
  const nested = API.createElement({
    type: "text",
    text: "needle detail",
    x: 0,
    y: 50,
  });
  const frame = {
    ...API.createElement({ type: "frame", x: 0, y: 100 }),
    name: "needle frame",
  };
  const onNavigate = vi.fn();
  const onResultsChange = vi.fn();
  await render(
    <Excalidraw
      handleKeyboardGlobally
      searchScope={{
        scenes: [
          { path: [], elements: [root] },
          { path: ["box"], elements: [nested, frame] },
        ],
        currentPath: [],
        focusIndex: null,
        onNavigate,
        onQueryChange: () => {},
        onResultsChange,
      }}
    />,
  );
  API.setElements([root]);
  Keyboard.withModifierKeys({ ctrl: true }, () => Keyboard.keyPress(KEYS.F));
  const input =
    window.h.app.excalidrawContainerValue.container?.querySelector<HTMLInputElement>(
      `.${CLASSES.SEARCH_MENU_INPUT_WRAPPER} input`,
    )!;
  await waitFor(() => expect(input).not.toBeNull());
  updateTextEditor(input, "needle");
  await waitFor(() => {
    expect(document.querySelectorAll(".layer-ui__result-item")).toHaveLength(3);
  });
  expect(window.h.app.state.searchMatches?.matches).toHaveLength(1);
  expect(onResultsChange).toHaveBeenLastCalledWith([["box"], [], ["box"]]);
  fireEvent.click(document.querySelectorAll(".layer-ui__result-item")[2]);
  expect(onNavigate).toHaveBeenCalledWith(["box"], 2);
  Keyboard.keyPress(KEYS.ENTER, input);
  expect(onNavigate).toHaveBeenCalledWith(["box"], 2);
});
