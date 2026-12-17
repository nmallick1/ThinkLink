import type {
  BinaryFiles,
  ExcalidrawElement,
} from "../packages/element/src/types";

type Evidence = Record<string, { label: string; ref: string }[]>;
export type Scene = {
  path: string[];
  format: "skeleton" | "excalidraw";
  elements: readonly ExcalidrawElement[];
  files: BinaryFiles;
  evidence: Evidence;
  revision: number;
  redrawId?: string;
  userChanged?: boolean;
  agentChanged?: boolean;
  origin: {
    format: "skeleton" | "excalidraw";
    elements: readonly ExcalidrawElement[];
    files: BinaryFiles;
  };
};
export type Request = {
  id: string;
  kind: string;
  path: string[];
  targetId: string | null;
  question: string;
  status: string;
  sceneRevision: number;
  answer?: string;
  redraw?: {
    status: "pending" | "applied";
    scene: Scene;
    removedPaths?: string[][];
  };
};
export type State = { title: string; scenes: Scene[]; requests: Request[] };
