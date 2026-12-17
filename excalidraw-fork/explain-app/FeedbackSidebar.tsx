import React from "react";

import { DEFAULT_SIDEBAR } from "../packages/common/src";
import { DefaultSidebar, Sidebar } from "../packages/excalidraw";
import {
  messageCircleIcon,
  sidebarRightIcon,
} from "../packages/excalidraw/components/icons";

import styles from "./app.module.css";
import { SidebarResizeHandle } from "./SidebarResizeHandle";

export const FEEDBACK_TAB = "feedback";
export const feedbackSidebarState = {
  openSidebar: { name: DEFAULT_SIDEBAR.name, tab: FEEDBACK_TAB },
  defaultSidebarDockedPreference: true,
};

export function FeedbackSidebar({
  children,
  resize,
}: {
  children: React.ReactNode;
  resize: React.ComponentProps<typeof SidebarResizeHandle>;
}) {
  return (
    <>
      <DefaultSidebar.Trigger
        tab={FEEDBACK_TAB}
        icon={sidebarRightIcon}
        title="Feedback, search and library"
      />
      <DefaultSidebar className={styles.feedbackSidebar}>
        <SidebarResizeHandle {...resize} />
        <DefaultSidebar.TabTriggers>
          <Sidebar.TabTrigger
            tab={FEEDBACK_TAB}
            aria-label="Feedback"
            title="Feedback"
          >
            {messageCircleIcon}
          </Sidebar.TabTrigger>
        </DefaultSidebar.TabTriggers>
        <Sidebar.Tab
          tab={FEEDBACK_TAB}
          aria-label="Feedback"
          className={styles.feedback}
        >
          {children}
        </Sidebar.Tab>
      </DefaultSidebar>
    </>
  );
}
