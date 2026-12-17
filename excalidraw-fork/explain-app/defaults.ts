import { FONT_SIZES, ROUGHNESS, ROUNDNESS } from "../packages/common/src";
import {
  isUsingAdaptiveRadius,
  isUsingProportionalRadius,
} from "../packages/element/src/typeChecks";

import type { AppState } from "../packages/excalidraw/types";
import type { ExcalidrawElementSkeleton } from "../packages/element/src";

export const editorDefaults: Pick<
  AppState,
  "currentItemRoughness" | "currentItemRoundness" | "currentItemFontSize"
> = {
  currentItemRoughness: ROUGHNESS.architect,
  currentItemRoundness: "round",
  currentItemFontSize: FONT_SIZES.sm,
};

export const withDiagramDefaults = (
  elements: readonly ExcalidrawElementSkeleton[],
): ExcalidrawElementSkeleton[] =>
  elements.map((element) => ({
    ...element,
    roughness: element.roughness ?? editorDefaults.currentItemRoughness,
    roundness:
      element.roundness !== undefined
        ? element.roundness
        : isUsingAdaptiveRadius(element.type)
        ? { type: ROUNDNESS.ADAPTIVE_RADIUS }
        : isUsingProportionalRadius(element.type)
        ? { type: ROUNDNESS.PROPORTIONAL_RADIUS }
        : null,
    ...(element.type === "text"
      ? { fontSize: element.fontSize ?? editorDefaults.currentItemFontSize }
      : {}),
    ...("label" in element && element.label
      ? {
          label: {
            ...element.label,
            fontSize:
              element.label.fontSize ?? editorDefaults.currentItemFontSize,
          },
        }
      : {}),
  }));
