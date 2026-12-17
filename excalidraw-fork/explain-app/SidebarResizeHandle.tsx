import React, { useEffect, useRef, useState } from "react";

import styles from "./app.module.css";

import type { RefObject } from "react";

export function useSidebarWidth(
  container: RefObject<HTMLDivElement | null>,
  preferred: number,
) {
  const [maximum, setMaximum] = useState(800);
  useEffect(() => {
    const node = container.current;
    const view = node?.ownerDocument.defaultView;
    if (!node || !view) {
      throw new Error("The sidebar's browser window is unavailable.");
    }
    const measure = () => {
      const available = node.getBoundingClientRect().width;
      if (available > 0) {
        setMaximum(
          Math.max(
            0,
            Math.min(800, available - 24, Math.max(260, available - 320)),
          ),
        );
      }
    };
    const observer = new view.ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [container]);
  const minimum = Math.min(260, maximum);
  return {
    minimum,
    maximum,
    width: Math.min(maximum, Math.max(minimum, preferred)),
  };
}

export function SidebarResizeHandle({
  width,
  minimum,
  maximum,
  onResize,
}: {
  width: number;
  minimum: number;
  maximum: number;
  onResize: (width: number) => void;
}) {
  const drag = useRef<{
    pointerId: number;
    startX: number;
    width: number;
    direction: number;
  } | null>(null);
  const resize = (next: number) =>
    onResize(Math.min(maximum, Math.max(minimum, Math.round(next))));
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-valuemin={Math.round(minimum)}
      aria-valuemax={Math.round(maximum)}
      aria-valuenow={Math.round(width)}
      aria-valuetext={`${Math.round(width)} pixels`}
      title="Drag to resize. Use Left and Right arrow keys."
      className={styles.sidebarResize}
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        const view = event.currentTarget.ownerDocument.defaultView;
        if (!view) {
          throw new Error("The sidebar's browser window is unavailable.");
        }
        drag.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          width,
          direction:
            view.getComputedStyle(event.currentTarget).direction === "rtl"
              ? -1
              : 1,
        };
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current?.pointerId !== event.pointerId) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        resize(
          drag.current.width +
            (drag.current.startX - event.clientX) * drag.current.direction,
        );
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointerId !== event.pointerId) {
          return;
        }
        drag.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => {
        if (drag.current) {
          resize(drag.current.width);
          drag.current = null;
        }
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        const view = event.currentTarget.ownerDocument.defaultView;
        if (!view) {
          throw new Error("The sidebar's browser window is unavailable.");
        }
        const direction =
          view.getComputedStyle(event.currentTarget).direction === "rtl"
            ? -1
            : 1;
        const step = event.shiftKey ? 50 : 10;
        const next =
          event.key === "ArrowLeft"
            ? width + step * direction
            : event.key === "ArrowRight"
            ? width - step * direction
            : event.key === "Home"
            ? minimum
            : event.key === "End"
            ? maximum
            : null;
        if (next !== null) {
          event.preventDefault();
          event.stopPropagation();
          resize(next);
        }
      }}
    />
  );
}
