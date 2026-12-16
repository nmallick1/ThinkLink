import { convertToExcalidrawElements } from "../packages/element/src";
import { pointFrom } from "../packages/math/src";

export const PARENT_ID = "process";

export const initialElements = () =>
  convertToExcalidrawElements(
    [
      {
        type: "rectangle",
        id: "input",
        x: 30,
        y: 170,
        width: 180,
        height: 110,
        label: { text: "Question" },
      },
      {
        type: "rectangle",
        id: PARENT_ID,
        x: 340,
        y: 155,
        width: 290,
        height: 140,
        label: { text: "Explain feature" },
      },
      {
        type: "rectangle",
        id: "output",
        x: 760,
        y: 170,
        width: 190,
        height: 110,
        label: { text: "Diagram" },
      },
      {
        type: "arrow",
        id: "input-arrow",
        x: 210,
        y: 225,
        points: [pointFrom(0, 0), pointFrom(130, 0)],
        start: { id: "input" },
        end: { id: PARENT_ID },
      },
      {
        type: "arrow",
        id: "output-arrow",
        x: 630,
        y: 225,
        points: [pointFrom(0, 0), pointFrom(130, 0)],
        start: { id: PARENT_ID },
        end: { id: "output" },
      },
    ],
    { regenerateIds: false },
  );

export const detailElements = (parentId: string) =>
  convertToExcalidrawElements(
    [
      {
        type: "rectangle",
        id: "detail-a",
        x: 80,
        y: 100,
        width: 240,
        height: 100,
        label: {
          text: parentId === PARENT_ID ? "Find evidence" : "Sample step A",
        },
      },
      {
        type: "rectangle",
        id: "detail-b",
        x: 510,
        y: 100,
        width: 240,
        height: 100,
        label: {
          text: parentId === PARENT_ID ? "Draw the flow" : "Sample step B",
        },
      },
      {
        type: "arrow",
        id: "detail-arrow",
        x: 320,
        y: 150,
        points: [pointFrom(0, 0), pointFrom(190, 0)],
        start: { id: "detail-a" },
        end: { id: "detail-b" },
      },
    ],
    { regenerateIds: false },
  );

export const sceneKey = (ids: readonly string[]) => JSON.stringify(ids);
