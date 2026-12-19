import React, { useCallback, useEffect, useLayoutEffect, useRef } from "react";

import styles from "./app.module.css";

type Shared = {
  render: (markdown: string) => string;
  highlightSource: (text: string) => string;
  syncHighlight: (textarea: HTMLTextAreaElement, backdrop: HTMLElement) => void;
};

// index.html loads /shared.js, the review page's Markdown renderer. It escapes all source HTML.
const shared = (): Shared => {
  const api = (globalThis as typeof globalThis & { ThinkLinkShared?: Shared })
    .ThinkLinkShared;
  if (!api) {
    throw new Error("The Markdown renderer did not load.");
  }
  return api;
};

// A highlighted copy of the text sits behind the transparent textarea, like a code editor.
export function MarkdownTextarea({
  value,
  className,
  onScroll,
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const sync = useCallback(() => {
    if (input.current && backdrop.current) {
      shared().syncHighlight(input.current, backdrop.current);
    }
  }, []);
  useLayoutEffect(sync, [value, sync]);
  useEffect(() => {
    const textarea = input.current;
    const view = textarea?.ownerDocument.defaultView;
    if (!textarea || !view?.ResizeObserver) {
      return;
    }
    const observer = new view.ResizeObserver(sync);
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [sync]);
  return (
    <div className={styles.mdEdit}>
      <div
        ref={backdrop}
        aria-hidden="true"
        className={styles.mdBackdrop}
        dangerouslySetInnerHTML={{ __html: shared().highlightSource(value) }}
      />
      <textarea
        {...props}
        ref={input}
        value={value}
        className={[styles.mdInput, className].filter(Boolean).join(" ")}
        onScroll={(event) => {
          sync();
          onScroll?.(event);
        }}
      />
    </div>
  );
}

export function Markdown({
  text,
  className,
  label,
}: {
  text: string;
  className?: string;
  label?: string;
}) {
  return (
    <div
      className={[styles.markdown, className].filter(Boolean).join(" ")}
      aria-label={label}
      onClick={(event) => {
        if ((event.target as Element).closest?.("a[data-anchor-link]")) {
          event.preventDefault();
        }
      }}
      dangerouslySetInnerHTML={{ __html: shared().render(text) }}
    />
  );
}
