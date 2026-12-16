import React, {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";

import {
  Excalidraw,
  hashElementsVersion,
  sceneCoordsToViewportCoords,
} from "../packages/excalidraw";

import {
  detailElements,
  initialElements,
  PARENT_ID,
  sceneKey,
} from "./diagram";
import styles from "./prototype.module.css";

import type { ErrorInfo, ReactNode } from "react";
import type {
  ExcalidrawElement,
  BinaryFiles,
} from "../packages/element/src/types";
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "../packages/excalidraw/types";

type PathItem = { id: string; title: string };
type SceneRecord = {
  path: PathItem[];
  elements: readonly ExcalidrawElement[];
  files: BinaryFiles;
  version: number;
};
type Badge = { id: string; title: string; left: number; top: number };
type Draft = { question: string; targetId: string | null };

class PrototypeBoundary extends Component<
  { children: ReactNode },
  { error: string | null }
> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Explain prototype failed", error, info);
  }
  render() {
    return this.state.error ? (
      <p role="alert">The editor failed: {this.state.error}</p>
    ) : (
      this.props.children
    );
  }
}

const labelFor = (elements: readonly ExcalidrawElement[], id: string) => {
  const label = elements.find(
    (element) =>
      element.type === "text" &&
      element.containerId === id &&
      !element.isDeleted,
  );
  return label?.type === "text" ? label.text : "Untitled box";
};

function DiagramEditor({
  path,
  record,
  prepared,
  onSave,
  onOpen,
  records,
  drafts,
  ownerDocument,
}: {
  path: PathItem[];
  record: SceneRecord;
  prepared: ReadonlySet<string>;
  onSave: (record: SceneRecord) => void;
  onOpen: (item: PathItem) => void;
  records: React.RefObject<Map<string, SceneRecord>>;
  drafts: React.RefObject<Map<string, Draft>>;
  ownerDocument: Document;
}) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [initialData] = useState(() => ({
    elements: record.elements,
    files: record.files,
  }));
  const [badges, setBadges] = useState<Badge[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(
    () =>
      drafts.current.get(sceneKey(path.map((item) => item.id)))?.targetId ??
      null,
  );
  const [question, setQuestion] = useState(
    () =>
      drafts.current.get(sceneKey(path.map((item) => item.id)))?.question ?? "",
  );
  const [request, setRequest] = useState("");
  const [error, setError] = useState("");
  const [showEvidence, setShowEvidence] = useState(false);
  const canvas = useRef<HTMLDivElement>(null);
  const ids = useMemo(() => path.map((item) => item.id), [path]);
  const liveElements = api?.getSceneElements();
  const labelElements = liveElements?.length ? liveElements : record.elements;

  const refreshBadges = useCallback(
    (elements: readonly ExcalidrawElement[], state: AppState) => {
      const bounds = canvas.current?.getBoundingClientRect();
      if (!bounds) {
        return;
      }
      const next = elements.flatMap((element) => {
        if (
          element.isDeleted ||
          !prepared.has(sceneKey([...ids, element.id]))
        ) {
          return [];
        }
        const position = sceneCoordsToViewportCoords(
          { sceneX: element.x + element.width, sceneY: element.y },
          state,
        );
        return [
          {
            id: element.id,
            title: labelFor(elements, element.id),
            left: position.x - bounds.left,
            top: position.y - bounds.top,
          },
        ];
      });
      setBadges((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
      );
    },
    [prepared, ids],
  );

  useEffect(() => {
    if (api) {
      refreshBadges(api.getSceneElements(), api.getAppState());
    }
  }, [api, refreshBadges]);

  const captureRequest = () => {
    if (!api || !question.trim()) {
      setError("Enter a question before creating a request.");
      return;
    }
    if (
      selectedId &&
      !api.getSceneElements().some((element) => element.id === selectedId)
    ) {
      setError(
        "The feedback target was deleted. Select another box or use the diagram.",
      );
      return;
    }
    const detail = {
      kind: "explain-question",
      path,
      targetId: selectedId,
      question: question.trim(),
      scenes: [...records.current.values()],
    };
    const view = ownerDocument.defaultView;
    if (!view) {
      setError("The browser window is not available.");
      return;
    }
    ownerDocument.dispatchEvent(
      new view.CustomEvent("annotate-explain-request", { detail }),
    );
    setRequest(JSON.stringify(detail, null, 2));
    setError("");
  };

  return (
    <div className={styles.main}>
      <div className={styles.canvas} ref={canvas}>
        <Excalidraw
          initialData={initialData}
          onExcalidrawAPI={setApi}
          ownerDocument={ownerDocument}
          onDrillDown={(element) =>
            onOpen({
              id: element.id,
              title: labelFor(api?.getSceneElements() ?? [], element.id),
            })
          }
          onChange={(elements, state, files) => {
            const version = hashElementsVersion(elements);
            onSave({ path, elements, files, version });
            const selected = Object.keys(state.selectedElementIds).filter(
              (id) => state.selectedElementIds[id],
            );
            if (selected.length === 1) {
              const element = elements.find((item) => item.id === selected[0]);
              const targetId =
                element?.type === "text" && element.containerId
                  ? element.containerId
                  : selected[0];
              if (targetId !== selectedId) {
                drafts.current.set(sceneKey(ids), { question, targetId });
                setSelectedId(targetId);
              }
            }
            refreshBadges(elements, state);
          }}
        />
        {badges.map((badge) => (
          <button
            type="button"
            className={styles.badge}
            style={{ left: badge.left, top: badge.top }}
            key={badge.id}
            aria-label={`Open details for ${badge.title}`}
            onClick={() => onOpen({ id: badge.id, title: badge.title })}
          >
            +
          </button>
        ))}
      </div>
      <aside className={styles.sidebar}>
        <h2>Feedback</h2>
        <button type="button" onClick={() => setShowEvidence(true)}>
          Evidence
        </button>
        <p>
          Right-click a box for Drill down. This is sample data; no agent is
          connected.
        </p>
        {selectedId && (
          <button
            type="button"
            onClick={() => {
              drafts.current.set(sceneKey(ids), { question, targetId: null });
              setSelectedId(null);
              api?.selection.clear();
            }}
          >
            Use diagram as target
          </button>
        )}
        <p>
          Target:{" "}
          {selectedId ? labelFor(labelElements, selectedId) : "This diagram"}
        </p>
        <label htmlFor={`question-${sceneKey(ids)}`}>
          Question or requested change
        </label>
        <textarea
          id={`question-${sceneKey(ids)}`}
          value={question}
          onChange={(event) => {
            drafts.current.set(sceneKey(ids), {
              question: event.target.value,
              targetId: selectedId,
            });
            setQuestion(event.target.value);
          }}
        />
        <button type="button" onClick={captureRequest} disabled={!api}>
          Capture request
        </button>
        {error && <p role="alert">{error}</p>}
        {request && (
          <>
            <label htmlFor={`request-${sceneKey(ids)}`}>
              Captured request (JSON)
            </label>
            <textarea
              id={`request-${sceneKey(ids)}`}
              readOnly
              value={request}
            />
          </>
        )}
      </aside>
      {showEvidence && (
        <EvidenceDialog onClose={() => setShowEvidence(false)} />
      )}
    </div>
  );
}

function EvidenceDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} onClose={onClose} aria-label="Evidence">
      <h2>Evidence</h2>
      <p>These sample diagrams have no real citations.</p>
      <button type="button" onClick={onClose}>
        Close
      </button>
    </dialog>
  );
}

function DetailDialog({
  children,
  onClose,
}: {
  children: ReactNode;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      className={styles.dialog}
      ref={dialog}
      onClose={onClose}
      aria-label="Diagram detail"
    >
      {children}
    </dialog>
  );
}

function Prototype({ ownerDocument }: { ownerDocument: Document }) {
  const [path, setPath] = useState<PathItem[]>([]);
  const [prepared, setPrepared] = useState(
    () => new Set([sceneKey([PARENT_ID])]),
  );
  const records = useRef(new Map<string, SceneRecord>());
  const drafts = useRef(new Map<string, Draft>());
  const [root] = useState(() => {
    const elements = initialElements();
    const record = {
      path: [],
      elements,
      files: {},
      version: hashElementsVersion(elements),
    };
    records.current.set(sceneKey([]), record);
    return record;
  });
  const save = useCallback((record: SceneRecord) => {
    const key = sceneKey(record.path.map((item) => item.id));
    const existing = records.current.get(key);
    if (
      !existing ||
      existing.version !== record.version ||
      existing.elements.length !== record.elements.length ||
      existing.elements.some(
        (element, index) =>
          element.id !== record.elements[index].id ||
          element.versionNonce !== record.elements[index].versionNonce ||
          element.isDeleted !== record.elements[index].isDeleted,
      ) ||
      Object.keys(existing.files).length !== Object.keys(record.files).length
    ) {
      records.current.set(key, structuredClone(record));
    }
  }, []);
  const open = useCallback((base: PathItem[], item: PathItem) => {
    const next = [...base, item];
    const key = sceneKey(next.map((part) => part.id));
    if (!records.current.has(key)) {
      const elements = detailElements(item.id);
      records.current.set(key, {
        path: next,
        elements,
        files: {},
        version: hashElementsVersion(elements),
      });
    }
    setPrepared((previous) => new Set([...previous, key]));
    setPath(next);
  }, []);
  const currentKey = sceneKey(path.map((item) => item.id));
  const current = records.current.get(currentKey);

  return (
    <div className={styles.app}>
      <header className={styles.header}>
        <strong>Explain prototype</strong>
        <span>Sample diagrams. Edits last only until reload.</span>
      </header>
      <DiagramEditor
        path={[]}
        record={root}
        prepared={prepared}
        onSave={save}
        onOpen={(item) => open([], item)}
        records={records}
        drafts={drafts}
        ownerDocument={ownerDocument}
      />
      {path.length > 0 && current && (
        <DetailDialog onClose={() => setPath([])}>
          <header className={styles.modalHeader}>
            <nav aria-label="Diagram breadcrumb">
              <button type="button" onClick={() => setPath([])}>
                Overview
              </button>
              {path.map((item, index) => (
                <React.Fragment
                  key={sceneKey(
                    path.slice(0, index + 1).map((part) => part.id),
                  )}
                >
                  <span aria-hidden="true"> / </span>
                  {index === path.length - 1 ? (
                    <strong>{item.title}</strong>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setPath(path.slice(0, index + 1))}
                    >
                      {item.title}
                    </button>
                  )}
                </React.Fragment>
              ))}
            </nav>
            <button type="button" onClick={() => setPath([])}>
              Close
            </button>
          </header>
          <DiagramEditor
            key={currentKey}
            path={path}
            record={current}
            prepared={prepared}
            onSave={save}
            onOpen={(item) => open(path, item)}
            records={records}
            drafts={drafts}
            ownerDocument={ownerDocument}
          />
        </DetailDialog>
      )}
    </div>
  );
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing prototype root.");
}
createRoot(rootElement).render(
  <PrototypeBoundary>
    <Prototype ownerDocument={rootElement.ownerDocument} />
  </PrototypeBoundary>,
);
