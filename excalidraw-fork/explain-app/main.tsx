import React, {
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
  convertToExcalidrawElements,
  measureText,
} from "../packages/element/src";
import {
  getFontString,
  CANVAS_SEARCH_TAB,
  DEFAULT_SIDEBAR,
} from "../packages/common/src";
import { Fonts } from "../packages/excalidraw/fonts";
import { Button } from "../packages/excalidraw/components/Button";

import styles from "./app.module.css";
import { singleFlight } from "./singleFlight";
import { compareScenes, descendantChanges } from "./status";
import { editorDefaults, withDiagramDefaults } from "./defaults";
import { FeedbackSidebar, feedbackSidebarState } from "./FeedbackSidebar";
import { useSidebarWidth } from "./SidebarResizeHandle";
import { Markdown, MarkdownTextarea } from "./markdown";
import {
  acceptRedraw,
  availableRedraws,
  canAutoRedraw,
  redrawRemovals,
} from "./redraw";

import type { Scene, Request, State } from "./types";
import type { ExcalidrawElement } from "../packages/element/src/types";
import type {
  AppState,
  ExcalidrawImperativeAPI,
  ExcalidrawProps,
} from "../packages/excalidraw/types";

type PathItem = { id: string; title: string };
const key = (path: readonly string[]) => JSON.stringify(path);
const sceneIds = (path: PathItem[]) => path.map((item) => item.id);
const convertedScenes = new WeakMap<
  readonly ExcalidrawElement[],
  readonly ExcalidrawElement[]
>();
const sceneElements = (scene: Pick<Scene, "format" | "elements">) =>
  scene.format === "skeleton"
    ? convertedScenes.get(scene.elements) ||
      (() => {
        const elements = convertToExcalidrawElements(
          withDiagramDefaults(
            scene.elements as NonNullable<
              Parameters<typeof convertToExcalidrawElements>[0]
            >,
          ),
          { regenerateIds: false },
        );
        convertedScenes.set(scene.elements, elements);
        return elements;
      })()
    : scene.elements;
const hasUserChanges = (
  scene: Scene,
  elements: readonly ExcalidrawElement[] = sceneElements(scene),
) =>
  compareScenes(sceneElements(scene.origin), elements).changed ||
  JSON.stringify(scene.files) !== JSON.stringify(scene.origin.files);
const labelFor = (elements: readonly ExcalidrawElement[], id: string) => {
  const label = elements.find(
    (element) =>
      element.type === "text" &&
      element.containerId === id &&
      !element.isDeleted,
  );
  return label?.type === "text" ? label.text : id;
};
type Overlay = {
  id: string;
  title: string;
  left: number;
  top: number;
  agent: boolean;
  user: boolean;
};

function ChangeLabel({ item }: { item: Overlay }) {
  const description =
    item.agent && item.user ? "Agent and user" : item.agent ? "Agent" : "User";
  return (
    <span
      className={styles.changeLabel}
      style={{ left: item.left, top: item.top }}
      aria-label={`${description} changes below ${item.title}`}
      title={`${description} changes below ${item.title}`}
    >
      {item.agent && <span className={styles.agentLabel}>A</span>}
      {item.user && <span className={styles.userLabel}>U</span>}
    </span>
  );
}

function Editor({
  path,
  scene,
  scenes,
  requests,
  save,
  open,
  send,
  ownerDocument,
  draftPrefix,
  closed,
  active,
  searchSources,
  searchNavigation,
  searchPaths,
  navigate,
  onQueryChange,
  onResultsChange,
  redrawIds,
  redrawBusy,
  reloadRedraw,
  sidebarWidth,
  onSidebarResize,
  theme,
  onThemeChange,
}: {
  path: PathItem[];
  scene: Scene;
  scenes: Scene[];
  requests: Request[];
  save: (scene: Scene) => void;
  open: (item: PathItem) => void;
  send: (
    kind: "question" | "drill-down",
    targetId: string | null,
    question?: string,
  ) => Promise<void>;
  ownerDocument: Document;
  draftPrefix: string;
  closed: boolean;
  active: boolean;
  searchSources: readonly {
    path: readonly string[];
    elements: readonly ExcalidrawElement[];
  }[];
  searchNavigation: { path: readonly string[]; index: number } | null;
  searchPaths: readonly (readonly string[])[];
  navigate: (path: readonly string[], index: number) => void;
  onQueryChange: (query: string) => void;
  onResultsChange: (paths: readonly (readonly string[])[]) => void;
  redrawIds: readonly string[];
  redrawBusy: boolean;
  reloadRedraw: (id: string) => void;
  sidebarWidth: number;
  onSidebarResize: (width: number) => void;
  theme: AppState["theme"];
  onThemeChange: NonNullable<ExcalidrawProps["onThemeChange"]>;
}) {
  const view = ownerDocument.defaultView;
  if (!view) {
    throw new Error("The browser window is unavailable.");
  }
  const ids = sceneIds(path);
  const idsKey = key(ids);
  const focusIndex =
    searchNavigation && key(searchNavigation.path) === idsKey
      ? searchNavigation.index
      : null;
  const searchScope = useMemo(
    () => ({
      scenes: searchSources,
      currentPath: JSON.parse(idsKey) as string[],
      focusIndex,
      onNavigate: navigate,
      onQueryChange,
      onResultsChange,
    }),
    [
      searchSources,
      idsKey,
      focusIndex,
      navigate,
      onQueryChange,
      onResultsChange,
    ],
  );
  const draftKey = `${draftPrefix}:${key(ids)}`;
  const previousDraftKey = draftKey.replace(
    /^thinklink-explain:/,
    "annotate-explain:",
  );
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [question, setQuestion] = useState(
    () =>
      view.localStorage.getItem(draftKey) ??
      view.localStorage.getItem(previousDraftKey) ??
      "",
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [evidenceTarget, setEvidenceTarget] = useState<string | null>(null);
  const [badges, setBadges] = useState<
    { id: string; title: string; left: number; top: number }[]
  >([]);
  const [changeOverlays, setChangeOverlays] = useState<Overlay[]>([]);
  const [evidenceBadges, setEvidenceBadges] = useState<
    { id: string; title: string; left: number; top: number; count: number }[]
  >([]);
  const canvas = useRef<HTMLDivElement>(null);
  const sidebar = useSidebarWidth(canvas, sidebarWidth);
  useEffect(() => {
    // Excalidraw copies selected canvas elements on Ctrl+C. Let selected sidebar text copy instead.
    const copyText = (event: ClipboardEvent) => {
      const selection = view.getSelection();
      const node = selection?.isCollapsed ? null : selection?.anchorNode;
      const element =
        node && (node.nodeType === 1 ? (node as Element) : node.parentElement);
      if (element?.closest(`.${styles.feedback}`)) {
        event.stopImmediatePropagation();
      }
    };
    view.addEventListener("copy", copyText, true);
    view.addEventListener("cut", copyText, true);
    return () => {
      view.removeEventListener("copy", copyText, true);
      view.removeEventListener("cut", copyText, true);
    };
  }, [view]);
  const evidenceDialog = useRef<HTMLDialogElement>(null);
  const [initialElements] = useState(() => sceneElements(scene));
  const [initialData] = useState(() => async () => {
    await Fonts.loadElementsFonts(initialElements, ownerDocument);
    const elements =
      scene.format === "skeleton"
        ? sceneElements(scene)
        : initialElements.map((element) => {
            if (
              element.type !== "text" ||
              element.containerId ||
              !element.autoResize
            ) {
              return element;
            }
            const width = measureText(
              element.text,
              getFontString(element),
              element.lineHeight,
            ).width;
            return width > element.width ? { ...element, width } : element;
          });
    return {
      elements,
      files: scene.files,
      appState: {
        ...editorDefaults,
        ...feedbackSidebarState,
        currentItemStrokeColor: "#d9480f",
        ...(focusIndex !== null
          ? {
              openSidebar: {
                name: DEFAULT_SIDEBAR.name,
                tab: CANVAS_SEARCH_TAB,
              },
            }
          : {}),
      },
    };
  });
  const [original] = useState(() =>
    structuredClone(sceneElements(scene.origin)),
  );
  const prepared = new Set(scenes.map((item) => key(item.path)));
  const [searchAncestors, setSearchAncestors] = useState<
    {
      id: string;
      left: number;
      top: number;
      width: number;
      height: number;
      angle: number;
    }[]
  >([]);

  const refreshBadges = (
    elements: readonly ExcalidrawElement[],
    state: AppState,
  ) => {
    const bounds = canvas.current?.getBoundingClientRect();
    if (!bounds) {
      return;
    }
    const ancestorIds = new Set(
      searchPaths.flatMap((matchPath) =>
        matchPath.length > ids.length &&
        ids.every((id, index) => id === matchPath[index])
          ? [matchPath[ids.length]]
          : [],
      ),
    );
    const ancestors = elements.flatMap((element) => {
      if (element.isDeleted || !ancestorIds.has(element.id)) {
        return [];
      }
      const position = sceneCoordsToViewportCoords(
        { sceneX: element.x, sceneY: element.y },
        state,
      );
      return [
        {
          id: element.id,
          left: position.x - bounds.left,
          top: position.y - bounds.top,
          width: element.width * state.zoom.value,
          height: element.height * state.zoom.value,
          angle: element.angle,
        },
      ];
    });
    setSearchAncestors((previous) =>
      JSON.stringify(previous) === JSON.stringify(ancestors)
        ? previous
        : ancestors,
    );
    const next = elements.flatMap((element) => {
      if (element.isDeleted || !prepared.has(key([...ids, element.id]))) {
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
    const changed = elements.flatMap((element) => {
      if (
        element.isDeleted ||
        !["rectangle", "diamond", "ellipse"].includes(element.type)
      ) {
        return [];
      }
      const descendants = descendantChanges(scenes, ids, element.id);
      const agent = descendants.agent;
      const user = descendants.user;
      if (!agent && !user) {
        return [];
      }
      const position = sceneCoordsToViewportCoords(
        { sceneX: element.x, sceneY: element.y },
        state,
      );
      return [
        {
          id: element.id,
          title: labelFor(elements, element.id),
          left: position.x - bounds.left,
          top: position.y - bounds.top,
          agent,
          user,
        },
      ];
    });
    setChangeOverlays((previous) =>
      JSON.stringify(previous) === JSON.stringify(changed) ? previous : changed,
    );
    const evidence = elements.flatMap((element) => {
      const count = scene.evidence[element.id]?.length || 0;
      if (element.isDeleted || !count) {
        return [];
      }
      const position = sceneCoordsToViewportCoords(
        {
          sceneX: element.x + element.width,
          sceneY: element.y + element.height,
        },
        state,
      );
      return [
        {
          id: element.id,
          title: labelFor(elements, element.id),
          left: position.x - bounds.left,
          top: position.y - bounds.top,
          count,
        },
      ];
    });
    setEvidenceBadges((previous) =>
      JSON.stringify(previous) === JSON.stringify(evidence)
        ? previous
        : evidence,
    );
  };

  useEffect(() => {
    if (api) {
      refreshBadges(api.getSceneElements(), api.getAppState());
    }
  });
  useEffect(() => {
    if (!api) {
      return;
    }
    const sidebar = api.getAppState().openSidebar;
    if (
      !active &&
      sidebar?.name === DEFAULT_SIDEBAR.name &&
      sidebar.tab === CANVAS_SEARCH_TAB
    ) {
      api.updateScene({
        appState: { openSidebar: feedbackSidebarState.openSidebar },
      });
    } else if (
      active &&
      focusIndex !== null &&
      (sidebar?.name !== DEFAULT_SIDEBAR.name ||
        sidebar.tab !== CANVAS_SEARCH_TAB)
    ) {
      api.updateScene({
        appState: {
          openSidebar: { name: DEFAULT_SIDEBAR.name, tab: CANVAS_SEARCH_TAB },
        },
      });
    }
  }, [active, api, focusIndex]);
  useEffect(() => {
    if (evidenceTarget) {
      evidenceDialog.current?.showModal();
    }
  }, [evidenceTarget]);

  const submit = async () => {
    setBusy(true);
    try {
      await send("question", selected, question);
      setQuestion("");
      view.localStorage.removeItem(draftKey);
      view.localStorage.removeItem(previousDraftKey);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const evidence = evidenceTarget ? scene.evidence[evidenceTarget] || [] : [];
  return (
    <div className={styles.main}>
      <div className={styles.canvas} ref={canvas}>
        <Excalidraw
          initialData={initialData}
          initialState={{
            viewport: {
              target: initialElements,
              fit: "scale-down",
              offsets: { ui: true },
            },
          }}
          onExcalidrawAPI={setApi}
          searchScope={searchScope}
          ownerDocument={ownerDocument}
          sidebarWidth={sidebar.width}
          theme={theme}
          onThemeChange={onThemeChange}
          viewModeEnabled={closed || redrawBusy}
          onDrillDown={(element) =>
            open({
              id: element.id,
              title: labelFor(api?.getSceneElements() ?? [], element.id),
            })
          }
          onChange={(elements, state, files) => {
            if (!closed && !redrawBusy) {
              save({
                ...scene,
                format: "excalidraw",
                elements,
                files,
                userChanged:
                  compareScenes(original, elements).changed ||
                  JSON.stringify(files) !== JSON.stringify(scene.origin.files),
              });
            }
            const selection = Object.keys(state.selectedElementIds).filter(
              (id) => state.selectedElementIds[id],
            );
            const element =
              selection.length === 1
                ? elements.find((item) => item.id === selection[0])
                : null;
            setSelected(
              element?.type === "text" && element.containerId
                ? element.containerId
                : element?.id ?? null,
            );
            refreshBadges(elements, state);
          }}
        >
          <FeedbackSidebar resize={{ ...sidebar, onResize: onSidebarResize }}>
            <h2>Feedback</h2>
            <p>
              Select an item to give feedback about it. Click the canvas to give
              feedback about this diagram. Right-click a box and choose Drill
              down to see details.
            </p>
            <p>
              <span className={styles.legendAgent}>A</span> Agent update
              {"  "}
              <span className={styles.legendUser}>U</span> Your edit. Both may
              appear on a parent box.
            </p>
            <p>
              Your feedback is about:{" "}
              <strong className={styles.feedbackTarget}>
                {selected
                  ? labelFor(
                      api?.getSceneElements() || scene.elements,
                      selected,
                    )
                  : "This diagram"}
              </strong>
            </p>
            <label htmlFor={`question-${key(ids)}`}>
              Question or requested change
            </label>
            <MarkdownTextarea
              id={`question-${key(ids)}`}
              wrap="soft"
              value={question}
              disabled={closed || redrawBusy}
              onChange={(event) => {
                setQuestion(event.target.value);
                try {
                  view.localStorage.setItem(draftKey, event.target.value);
                } catch (e) {
                  setError(
                    `Could not save your draft: ${
                      e instanceof Error ? e.message : String(e)
                    }`,
                  );
                }
              }}
            />
            <Button
              className={styles.sendFeedback}
              onSelect={submit}
              disabled={closed || redrawBusy || busy || !question.trim()}
            >
              Send to agent
            </Button>
            {!closed &&
              requests.some(
                (request) =>
                  request.status === "pending" &&
                  key(request.path) === key(ids),
              ) && (
                <div className={styles.waitingStatus} role="status">
                  <p>Waiting for agent.</p>
                  <div
                    className={styles.waitingBar}
                    role="progressbar"
                    aria-label="Waiting for agent"
                  />
                </div>
              )}
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            {requests
              .filter((request) => key(request.path) === key(ids))
              .reverse()
              .map((request, index) => {
                const requestStatus =
                  !closed &&
                  request.status === "pending" &&
                  request.kind === "drill-down" &&
                  request.targetId
                    ? `Requested details for ${labelFor(
                        api?.getSceneElements() ?? sceneElements(scene),
                        request.targetId,
                      ).replace(/\s+/g, " ")}.`
                    : "";
                return (
                  <div className={styles.answers} key={request.id}>
                    {index === 1 && <hr className={styles.answerSeparator} />}
                    {requestStatus && (
                      <p className={styles.requestStatus} title={requestStatus}>
                        {requestStatus}
                      </p>
                    )}
                    {request.kind === "question" ? (
                      <Markdown
                        className={styles.requestText}
                        text={request.question}
                      />
                    ) : (
                      <strong>{`Drill down: ${request.targetId}`}</strong>
                    )}
                    {(request.status !== "pending" || closed) && (
                      <Markdown
                        text={request.answer || "No reply was received."}
                      />
                    )}
                    {redrawIds.includes(request.id) && (
                      <div className={styles.redrawNotice} role="status">
                        <p>
                          Redraw ready. Reload replaces this diagram's current
                          content. You will be warned before nested diagrams are
                          removed.
                        </p>
                        <Button
                          className={styles.sendFeedback}
                          onSelect={() => reloadRedraw(request.id)}
                          disabled={closed || redrawBusy}
                        >
                          Reload diagram
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
          </FeedbackSidebar>
        </Excalidraw>
        {searchAncestors.map((item) => (
          <div
            key={item.id}
            className={styles.searchAncestor}
            data-search-ancestor={item.id}
            style={{
              left: item.left,
              top: item.top,
              width: item.width,
              height: item.height,
              transform: `rotate(${item.angle}rad)`,
            }}
            aria-hidden="true"
          />
        ))}
        {badges.map((badge) => (
          <button
            type="button"
            className={styles.badge}
            key={badge.id}
            style={{ left: badge.left, top: badge.top }}
            aria-label={`Open details for ${badge.title}`}
            onClick={() => open({ id: badge.id, title: badge.title })}
          >
            +
          </button>
        ))}
        {changeOverlays.map((item) => (
          <ChangeLabel key={item.id} item={item} />
        ))}
        {evidenceBadges.map((badge) => (
          <button
            key={badge.id}
            type="button"
            className={styles.evidenceBadge}
            style={{ left: badge.left, top: badge.top }}
            aria-label={`Evidence for ${badge.title} (${badge.count})`}
            onClick={() => setEvidenceTarget(badge.id)}
          >
            <span aria-hidden="true">i</span>
            <span>{badge.count}</span>
          </button>
        ))}
      </div>
      {evidenceTarget && (
        <dialog
          className={styles.evidenceDialog}
          ref={evidenceDialog}
          onClose={() => setEvidenceTarget(null)}
          aria-label="Evidence"
        >
          <header className={styles.evidenceHeader}>
            <div>
              <h2>Evidence</h2>
              <p>
                {labelFor(
                  api?.getSceneElements() || scene.elements,
                  evidenceTarget,
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEvidenceTarget(null)}
              aria-label="Close evidence"
            >
              Close
            </button>
          </header>
          {evidence.length ? (
            <ul className={styles.evidenceList}>
              {evidence.map((entry, index) => (
                <li key={index}>
                  <strong>{entry.label}</strong>
                  <code>{entry.ref}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p>No evidence was supplied for this box.</p>
          )}
        </dialog>
      )}
    </div>
  );
}

function App({ ownerDocument }: { ownerDocument: Document }) {
  const view = ownerDocument.defaultView;
  if (!view) {
    throw new Error("The browser window is unavailable.");
  }
  const fragment = new URLSearchParams(view.location.hash.slice(1));
  const token = fragment.get("t") || "";
  const [reviewId, setReviewId] = useState(fragment.get("review") || "");
  const review = useRef(reviewId);
  const [state, setState] = useState<State | null>(null);
  const stateRef = useRef<State | null>(null);
  const [path, setPath] = useState<PathItem[]>([]);
  const [message, setMessage] = useState("");
  const [finished, setFinished] = useState(false);
  const [closed, setClosed] = useState(false);
  const explorationFinished = useRef(false);
  const statusSequence = useRef(0);
  const syncStatus = useCallback((result: { status: string } | null) => {
    statusSequence.current++;
    explorationFinished.current = !!result;
    setFinished(!!result);
    setClosed(!!result && result.status !== "done");
  }, []);
  const [sidebarWidth, setSidebarWidth] = useState(302);
  const [theme, setTheme] = useState<AppState["theme"]>("light");
  const onThemeChange = useCallback<
    NonNullable<ExcalidrawProps["onThemeChange"]>
  >(
    (nextTheme) =>
      setTheme(
        nextTheme === "system"
          ? view.matchMedia("(prefers-color-scheme: dark)").matches
            ? "dark"
            : "light"
          : nextTheme,
      ),
    [view],
  );
  const [redrawIds, setRedrawIds] = useState<string[]>([]);
  const [redrawBusy, setRedrawBusy] = useState(false);
  const applyingRedraw = useRef(false);
  const refreshSequence = useRef(0);
  const [query, setQuery] = useState("");
  const [searchPaths, setSearchPaths] = useState<
    readonly (readonly string[])[]
  >([]);
  const [searchNavigation, setSearchNavigation] = useState<{
    path: readonly string[];
    index: number;
  } | null>(null);
  const dirty = useRef(new Set<string>());
  const staleStatus = useRef(new Set<string>());
  const flushing = useRef(false);
  const timer = useRef<number | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const client = useRef(view.crypto.randomUUID());

  const api = useCallback(
    async (route: string, body?: unknown) => {
      const response = await view.fetch(route, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "x-thinklink-token": token,
          ...(review.current ? { "x-thinklink-review": review.current } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || `HTTP ${response.status}`);
      }
      return data;
    },
    [token, view],
  );
  const commitState = useCallback((next: State) => {
    stateRef.current = next;
    setState({ ...next });
    setPath((current) => {
      let nextPath = current;
      const scenePaths = new Set(next.scenes.map((scene) => key(scene.path)));
      while (nextPath.length && !scenePaths.has(key(sceneIds(nextPath)))) {
        nextPath = nextPath.slice(0, -1);
      }
      return nextPath;
    });
  }, []);
  const flush = useMemo(
    () =>
      singleFlight(async () => {
        flushing.current = true;
        try {
          while (dirty.current.size && !applyingRedraw.current) {
            const sceneKey = [...dirty.current][0];
            const current = stateRef.current?.scenes.find(
              (item) => key(item.path) === sceneKey,
            );
            if (!current) {
              throw new Error("Could not find the edited scene.");
            }
            const captured = structuredClone(current);
            const saved: Scene = await api("/api/explain/scene", captured);
            const latest = stateRef.current?.scenes.find(
              (item) => key(item.path) === sceneKey,
            );
            if (!latest) {
              throw new Error("Could not find the edited scene.");
            }
            latest.revision = saved.revision;
            if (
              hashElementsVersion(latest.elements) ===
                hashElementsVersion(captured.elements) &&
              JSON.stringify(latest.files) === JSON.stringify(captured.files) &&
              latest.userChanged === captured.userChanged
            ) {
              dirty.current.delete(sceneKey);
            }
          }
        } finally {
          flushing.current = false;
        }
      }),
    [api],
  );
  const save = (next: Scene) => {
    if (applyingRedraw.current) {
      return;
    }
    const current = stateRef.current?.scenes.find(
      (item) => key(item.path) === key(next.path),
    );
    if (!current) {
      return;
    }
    if (current.redrawId !== next.redrawId) {
      setMessage(
        "The diagram was redrawn. Changes from the older view were not saved.",
      );
      return;
    }
    if (
      current.format === "excalidraw" &&
      hashElementsVersion(current.elements) ===
        hashElementsVersion(next.elements) &&
      JSON.stringify(current.files) === JSON.stringify(next.files) &&
      current.userChanged === next.userChanged &&
      !staleStatus.current.has(key(next.path))
    ) {
      return;
    }
    Object.assign(
      current,
      structuredClone({ ...next, revision: current.revision }),
    );
    if (query.trim() && stateRef.current) {
      setState({ ...stateRef.current });
    }
    dirty.current.add(key(next.path));
    staleStatus.current.delete(key(next.path));
    if (timer.current) {
      view.clearTimeout(timer.current);
    }
    timer.current = view.setTimeout(() => {
      flush().catch((e) => setMessage(`Could not save: ${e.message}`));
    }, 500);
  };
  const adoptRedraw = useCallback(
    (remote: State, id: string) => {
      const local = stateRef.current;
      if (!local) {
        throw new Error("The current diagram is unavailable.");
      }
      const next = acceptRedraw(local, remote, id, dirty.current);
      commitState(next);
      setRedrawIds(availableRedraws(next, remote).map((item) => item.id));
    },
    [commitState],
  );
  const reloadRedraw = useCallback(
    async (id: string, manual: boolean) => {
      if (applyingRedraw.current) {
        return;
      }
      applyingRedraw.current = true;
      refreshSequence.current++;
      setRedrawBusy(true);
      try {
        await flush();
        if (explorationFinished.current && !manual) {
          return;
        }
        let remote: State = await api("/api/explain/state");
        const request = remote.requests.find((item) => item.id === id);
        const local = stateRef.current;
        if (!request?.redraw || !local) {
          throw new Error("The redraw is no longer available.");
        }
        if (!manual && !canAutoRedraw(local, remote, request, dirty.current)) {
          return;
        }
        const replacement =
          request.redraw.status === "pending"
            ? request.redraw.scene
            : remote.scenes.find((scene) => scene.redrawId === id);
        if (!replacement) {
          throw new Error(
            "This redraw was superseded. Review the latest reply.",
          );
        }
        const removed = redrawRemovals(remote.scenes, replacement);
        const localRemoved = redrawRemovals(local.scenes, replacement);
        const removedCount = new Set(
          [...removed, ...localRemoved].map((scene) => key(scene.path)),
        ).size;
        if (
          manual &&
          !view.confirm(
            `Reload this redraw? This replaces the diagram's current content, including newer edits.${
              removedCount
                ? ` It also removes ${removedCount} nested diagram(s) and their edits.`
                : ""
            } Comments and replies are kept.`,
          )
        ) {
          return;
        }
        if (explorationFinished.current) {
          await api("/api/explain/resume", {});
          syncStatus(null);
        }
        if (request.redraw.status === "pending") {
          const current = remote.scenes.find(
            (scene) => key(scene.path) === key(request.path),
          );
          if (!current) {
            throw new Error("The diagram no longer exists.");
          }
          remote = await api("/api/explain/redraw", {
            id,
            revision: current.revision,
            replace: manual,
            removedScenes: removed.map((scene) => ({
              path: scene.path,
              revision: scene.revision,
            })),
          });
        }
        adoptRedraw(remote, id);
        setMessage("");
      } finally {
        applyingRedraw.current = false;
        setRedrawBusy(false);
        if (dirty.current.size) {
          timer.current = view.setTimeout(() => {
            void flush().catch((e) =>
              setMessage(`Could not save: ${e.message}`),
            );
          }, 500);
        }
      }
    },
    [adoptRedraw, api, flush, syncStatus, view],
  );
  const refresh = useCallback(async () => {
    if (applyingRedraw.current) {
      return;
    }
    const sequence = ++refreshSequence.current;
    const remote: State = await api("/api/explain/state");
    if (applyingRedraw.current || sequence !== refreshSequence.current) {
      return;
    }
    let local = stateRef.current;
    const normalize = (scene: Scene) => {
      const actual = hasUserChanges(scene);
      if (!!scene.userChanged !== actual) {
        scene.userChanged = actual;
        staleStatus.current.add(key(scene.path));
      }
    };
    if (!local) {
      remote.scenes.forEach(normalize);
      commitState(remote);
      return;
    }
    for (const scene of remote.scenes) {
      if (!local.scenes.some((item) => key(item.path) === key(scene.path))) {
        normalize(scene);
        local.scenes.push(scene);
      }
    }
    local.requests = remote.requests;
    for (const request of availableRedraws(local, remote)) {
      if (
        request.redraw?.status === "applied" &&
        !flushing.current &&
        canAutoRedraw(local, remote, request, dirty.current)
      ) {
        local = acceptRedraw(local, remote, request.id, dirty.current);
      }
    }
    commitState(local);
    const available = availableRedraws(local, remote);
    setRedrawIds(available.map((request) => request.id));
    const automatic = available.find(
      (request) =>
        !explorationFinished.current &&
        request.redraw?.status === "pending" &&
        !flushing.current &&
        canAutoRedraw(local, remote, request, dirty.current),
    );
    if (automatic) {
      await reloadRedraw(automatic.id, false);
    }
  }, [api, commitState, reloadRedraw]);

  useEffect(() => {
    if (!token) {
      setMessage("This link has no access token.");
      return;
    }
    let active = true;
    let controller: AbortController | null = null;
    const start = async () => {
      try {
        const meta = await api("/api/doc");
        if (!active) {
          return;
        }
        if (meta.kind !== "explain") {
          throw new Error("This is not an explain review.");
        }
        review.current = meta.id;
        setReviewId(meta.id);
        syncStatus(meta.result || null);
        await refresh();
        const presence = async () => {
          while (active) {
            try {
              controller = new AbortController();
              const response = await view.fetch(
                `/api/presence?client=${encodeURIComponent(client.current)}`,
                {
                  headers: {
                    "x-thinklink-token": token,
                    "x-thinklink-review": review.current,
                  },
                  signal: controller.signal,
                },
              );
              if (!response.ok || !response.body) {
                throw new Error(`Presence HTTP ${response.status}`);
              }
              const reader = response.body.getReader();
              while (active && !(await reader.read()).done) {
                /* keep the stream open */
              }
            } catch (e) {
              if (active) {
                setMessage(
                  `Connection lost: ${
                    e instanceof Error ? e.message : String(e)
                  }`,
                );
              }
            }
            if (active) {
              await new Promise((resolve) => view.setTimeout(resolve, 2000));
            }
          }
        };
        void presence();
      } catch (e) {
        if (active) {
          setMessage(e instanceof Error ? e.message : String(e));
        }
      }
    };
    void start();
    const interval = view.setInterval(() => {
      if (review.current) {
        const sequence = statusSequence.current;
        void api("/api/heartbeat", { client: client.current })
          .then((result) => {
            if (sequence === statusSequence.current) {
              syncStatus(result.result || null);
            }
          })
          .catch((e) => setMessage(`Connection lost: ${e.message}`));
        void refresh().catch((e) =>
          setMessage(`Could not refresh: ${e.message}`),
        );
      }
    }, 2000);
    return () => {
      active = false;
      controller?.abort();
      view.clearInterval(interval);
    };
  }, [api, refresh, syncStatus, token, view]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty.current.size || flushing.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    view.addEventListener("beforeunload", warn);
    return () => view.removeEventListener("beforeunload", warn);
  }, [view]);
  const hasDetail = path.length > 0;
  useEffect(() => {
    if (hasDetail) {
      dialog.current?.showModal();
    }
  }, [hasDetail]);

  const send = async (
    editorPath: PathItem[],
    kind: "question" | "drill-down",
    targetId: string | null,
    question = "",
  ) => {
    if (applyingRedraw.current) {
      throw new Error(
        "Wait for the diagram to reload before sending feedback.",
      );
    }
    const wasFinished = explorationFinished.current;
    await flush();
    await api("/api/explain/request", {
      kind,
      path: sceneIds(editorPath),
      targetId,
      question,
    });
    syncStatus(null);
    await refresh();
    setMessage(
      wasFinished
        ? "Question saved. Run /thinklink explain in the agent session to resume replies."
        : "",
    );
  };
  const open = async (base: PathItem[], item: PathItem) => {
    try {
      await flush();
      if (
        stateRef.current?.scenes.some(
          (scene) => key(scene.path) === key([...sceneIds(base), item.id]),
        )
      ) {
        setPath([...base, item]);
        setMessage("");
      } else if (closed) {
        setMessage("Exploration is closed. New details cannot be requested.");
      } else {
        const wasFinished = explorationFinished.current;
        await send(base, "drill-down", item.id);
        setMessage(
          wasFinished
            ? "Run /thinklink explain in the agent session to resume replies."
            : "",
        );
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };
  const done = async () => {
    try {
      await flush();
      const result = await api("/api/explain/done", {});
      syncStatus(result);
      setMessage(
        "Exploration paused. You can keep editing. Run /thinklink explain to resume the agent. This did not approve implementation.",
      );
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };
  const root = state?.scenes.find((item) => item.path.length === 0);
  const current = state?.scenes.find(
    (item) => key(item.path) === key(sceneIds(path)),
  );
  const searchSources = useMemo(
    () =>
      (state?.scenes || []).map((scene) => ({
        path: scene.path,
        elements: sceneElements(scene),
      })),
    [state],
  );
  const currentPathKey = key(sceneIds(path));
  const navigate = useCallback(
    (targetPath: readonly string[], index: number) => {
      const go = async () => {
        if (key(targetPath) !== currentPathKey) {
          await flush();
        }
        const currentState = stateRef.current;
        if (
          !currentState?.scenes.some(
            (scene) => key(scene.path) === key(targetPath),
          )
        ) {
          throw new Error("The matching diagram no longer exists.");
        }
        const nextPath: PathItem[] = [];
        for (const id of targetPath) {
          const parent = currentState.scenes.find(
            (scene) => key(scene.path) === key(sceneIds(nextPath)),
          );
          nextPath.push({
            id,
            title: parent ? labelFor(sceneElements(parent), id) : id,
          });
        }
        setPath(nextPath);
        setSearchNavigation({ path: targetPath, index });
      };
      void go().catch((error) =>
        setMessage(
          `Could not open search result: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
    },
    [currentPathKey, flush],
  );
  const onQueryChange = useCallback((value: string) => {
    setQuery(value);
    setSearchNavigation(null);
  }, []);
  const onResultsChange = useCallback(
    (paths: readonly (readonly string[])[]) => {
      const unique = [...new Set(paths.map(key))]
        .sort()
        .map((value) => JSON.parse(value) as string[]);
      setSearchPaths((previous) =>
        JSON.stringify(previous) === JSON.stringify(unique) ? previous : unique,
      );
    },
    [],
  );
  const editor = (scene: Scene, editorPath: PathItem[]) => (
    <Editor
      key={`${key(scene.path)}:${scene.redrawId || ""}`}
      scene={scene}
      path={editorPath}
      scenes={state?.scenes || []}
      requests={state?.requests || []}
      save={save}
      open={(item) => {
        void open(editorPath, item);
      }}
      send={(kind, targetId, question) =>
        send(editorPath, kind, targetId, question)
      }
      ownerDocument={ownerDocument}
      draftPrefix={`thinklink-explain:${reviewId}`}
      closed={closed}
      active={key(sceneIds(editorPath)) === key(sceneIds(path))}
      searchSources={searchSources}
      searchNavigation={searchNavigation}
      searchPaths={searchPaths}
      navigate={navigate}
      onQueryChange={onQueryChange}
      onResultsChange={onResultsChange}
      redrawIds={redrawIds}
      redrawBusy={redrawBusy}
      sidebarWidth={sidebarWidth}
      onSidebarResize={setSidebarWidth}
      theme={theme}
      onThemeChange={onThemeChange}
      reloadRedraw={(id) => {
        void reloadRedraw(id, true).catch((error) =>
          setMessage(`Could not reload diagram: ${error.message}`),
        );
      }}
    />
  );
  return (
    <div
      className={`excalidraw ${styles.app}${
        theme === "dark" ? " theme--dark" : ""
      }`}
    >
      <header className={styles.header}>
        <strong>{state?.title || "Explain"}</strong>
        <span>Exploration only; Done does not approve implementation.</span>
        <Button
          className={styles.doneButton}
          disabled={finished || redrawBusy || !root}
          onSelect={() => {
            void done();
          }}
        >
          Done
        </Button>
      </header>
      {message && (
        <p className={styles.error} role="status">
          {message}
        </p>
      )}
      {root && editor(root, [])}
      {path.length > 0 && current && (
        <dialog
          className={styles.dialog}
          ref={dialog}
          onClose={() => setPath([])}
          aria-label="Diagram detail"
        >
          <header className={styles.modalHeader}>
            <nav aria-label="Diagram breadcrumb">
              <button type="button" onClick={() => setPath([])}>
                Overview
              </button>
              {path.map((item, index) => (
                <React.Fragment key={key(sceneIds(path.slice(0, index + 1)))}>
                  <span> / </span>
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
          {editor(current, path)}
        </dialog>
      )}
    </div>
  );
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing root element.");
}
createRoot(rootElement).render(
  <App ownerDocument={rootElement.ownerDocument} />,
);
