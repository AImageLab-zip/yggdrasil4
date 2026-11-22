/**
 * The annotation workspace (spec §12): a thin top bar, a collapsible worklist, the viewer on the
 * dark canvas under its toolbar and a collapsible task panel. `F` hides everything but the viewer
 * and a floating tool palette; on phones the viewer fills the screen and the panels open as bottom
 * sheets. The side bar at the end (`rail.tsx`) opens the page's panels beside the viewer: what is
 * open, the guidelines, the history. Annotation mode (the header's View | Annotate, `Shift+A`;
 * `Esc` leaves) puts the task panel where the worklist was and hides the worklist. Pop out moves
 * the task panel and the tool palette, or the viewer and the tool palette, to a window of their
 * own (`popout.tsx`): the task panel's floats above the page, the viewer's is an ordinary window.
 * The shell never assumes a rendering library: viewers come from modality plugins (`ViewerSlot`).
 */
import { Button, cn, Dialog, IconButton, Menu, MenuItem, MenuTrigger, Sheet } from "@yggdrasil/ui";
import {
  CircleHelp,
  Ellipsis,
  Keyboard,
  ListTree,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  PictureInPicture,
  PictureInPicture2,
  Redo2,
  SquareCheckBig,
  Undo2,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { UNSAFE_PortalProvider } from "react-aria";
import { Group, Toolbar } from "react-aria-components";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { CheatSheet } from "./CheatSheet.tsx";
import {
  ShellContext,
  type ShellContextValue,
  TOOLBAR_SECTIONS,
  type ToolbarSection,
  useShell,
  useShortcut,
  useUndo,
} from "./context.ts";
import { COMPACT_QUERY, matchesNow, NARROW_QUERY, useMediaQuery } from "./media.ts";
import { ANNOTATE_WIDTH, PanelHandle, usePanelWidth, WORKLIST_WIDTH } from "./panels.tsx";
import {
  canPopOut,
  forwardFollowedEvents,
  PopOutWindow,
  usePopOut,
  useZoneNode,
  Zone,
  ZoneSlot,
} from "./popout.tsx";
import { Rail, type RailProps } from "./rail.tsx";
import { ShortcutRegistry } from "./shortcuts.ts";
import { TOOLBAR_GROUP_CLASSES } from "./slots.tsx";
import { ToolAction } from "./ToolButton.tsx";
import { UndoStack } from "./undo.ts";

const messages = defineMessages({
  worklist: { id: "viewerShell.worklist", defaultMessage: "Worklist" },
  tasks: { id: "viewerShell.tasks", defaultMessage: "Tasks" },
  viewer: { id: "viewerShell.viewer", defaultMessage: "Viewer" },
  toolbar: { id: "viewerShell.toolbar", defaultMessage: "Viewer tools" },
  showWorklist: { id: "viewerShell.showWorklist", defaultMessage: "Show the worklist" },
  hideWorklist: { id: "viewerShell.hideWorklist", defaultMessage: "Hide the worklist" },
  showTasks: { id: "viewerShell.showTasks", defaultMessage: "Show the task panel" },
  hideTasks: { id: "viewerShell.hideTasks", defaultMessage: "Hide the task panel" },
  resizeWorklist: { id: "viewerShell.resizeWorklist", defaultMessage: "Worklist width" },
  popOutGroup: { id: "viewerShell.popOutGroup", defaultMessage: "Pop out" },
  popOutMenu: { id: "viewerShell.popOutMenu", defaultMessage: "Pop out" },
  resizeTasks: { id: "viewerShell.resizeTasks", defaultMessage: "Task panel width" },
  focusMode: { id: "viewerShell.focusMode", defaultMessage: "Focus mode" },
  more: { id: "viewerShell.more", defaultMessage: "More" },
  exitFocusMode: { id: "viewerShell.exitFocusMode", defaultMessage: "Exit focus mode" },
  shortcuts: { id: "viewerShell.shortcuts", defaultMessage: "Keyboard shortcuts" },
  guide: { id: "viewerShell.guide", defaultMessage: "Guide" },
  history: { id: "viewerShell.history", defaultMessage: "History" },
  undo: { id: "viewerShell.undo", defaultMessage: "Undo" },
  redo: { id: "viewerShell.redo", defaultMessage: "Redo" },
  workspaceGroup: { id: "viewerShell.group.workspace", defaultMessage: "Workspace" },
  toggleFocusMode: { id: "viewerShell.toggleFocusMode", defaultMessage: "Focus mode on or off" },
  showShortcuts: { id: "viewerShell.showShortcuts", defaultMessage: "Show keyboard shortcuts" },
  exitAnnotateLabel: {
    id: "viewerShell.exitAnnotateLabel",
    defaultMessage: "Exit annotation mode",
  },
  enterAnnotate: { id: "viewerShell.enterAnnotate", defaultMessage: "Enter annotation mode" },
  popOut: { id: "viewerShell.popOut", defaultMessage: "Pop out panel" },
  popIn: { id: "viewerShell.popIn", defaultMessage: "Dock panel" },
  popOutTitle: { id: "viewerShell.popOutTitle", defaultMessage: "Tasks and tools" },
  popOutViewer: { id: "viewerShell.popOutViewer", defaultMessage: "Pop out the viewer" },
  popInViewer: { id: "viewerShell.popInViewer", defaultMessage: "Put the viewer back" },
  viewerAway: {
    id: "viewerShell.viewerAway",
    defaultMessage: "Viewer is in the pop-out window.",
  },
  popOutBlocked: {
    id: "viewerShell.popOutBlocked",
    defaultMessage: "The browser blocked the window. Allow pop-ups for this site and try again.",
  },
});

const undoThis = defineMessage<{ label: string }>({
  id: "viewerShell.undoThis",
  defaultMessage: "Undo: {label}",
});
const redoThis = defineMessage<{ label: string }>({
  id: "viewerShell.redoThis",
  defaultMessage: "Redo: {label}",
});

export interface WorkspaceShellProps {
  /** The top bar's content: project, patient, progress. */
  header: ReactNode;
  /** A notice under the top bar, across the page (a demo project's to its visitors). */
  notice?: ReactNode;
  /** The worklist zone. */
  worklist: ReactNode;
  /**
   * The task panel: where the worklist was in annotation mode, in the task sheet on a phone.
   * Mounted throughout (hidden otherwise), so what it renders into the side bar (`RailPanel`)
   * comes from it too.
   */
  taskPanel: ReactNode;
  /** The side bar's items and the panel open (`rail.tsx`); none, no side bar. */
  rail?: RailProps;
  /**
   * Where the work stands (the sync state, the task progress), kept on screen in focus mode, in
   * the floating toolbar, when the top bar and the panels are hidden.
   */
  focusStatus?: ReactNode;
  /** The viewer area, on the dark canvas. */
  children: ReactNode;
  /** Starts the page's guide. Without it, the Guide button opens the keyboard shortcuts. */
  onGuide?: () => void;
  /** The page's tour is still to be taken: the Guide button shows a dot. */
  guideUntaken?: boolean;
  /**
   * Shows a short message to the user (the app's toasts): a pop-out window the browser blocked.
   * Without it, the message shows under the top bar.
   */
  onNotice?: (notice: { title: string; tone: "error" }) => void;
  /** The undo stack is cleared whenever this changes (for example, the item on screen). */
  undoScope?: string;
  /** The page's own undo stack, when code outside the shell pushes to it too; else the shell's. */
  undo?: UndoStack;
  /**
   * Inside another page (the setup wizard's preview): the shell fills its container rather
   * than the window, takes keys only while the focus is inside it, uses no landmarks (the page has
   * its own) and has no Guide button (the page's covers it).
   */
  embedded?: boolean;
  /**
   * Annotation mode (spec §12), where the page has one: whether it is on, and the way in and out.
   * Without it there is no Annotate button.
   */
  annotate?: {
    readonly active: boolean;
    readonly onChange: (active: boolean) => void;
    /**
     * Escape's last step before it leaves: puts down what the page has armed that no shortcut of
     * its own cancels (a brush). Returns whether it did, in which case Escape stays.
     */
    readonly cancel?: () => boolean;
    /** The tool of the page's tasks armed now, which holds the primary button; null for none. */
    readonly tool?: { readonly disarm: () => void } | null;
    /**
     * Nothing is open to annotate: the worklist shows beside the task panel until something is
     * (otherwise annotation mode shows it only when the reader asks).
     */
    readonly needsItem?: boolean;
    /**
     * Why annotation is closed now (a read-only or archived project), for a member who would
     * annotate otherwise: Annotate shows, unavailable, with this reason in its tooltip.
     */
    readonly closed?: string;
  };
}

/** Undo and redo buttons, the toolbar's first group. */
function History() {
  const intl = useIntl();
  const { stack, state } = useUndo();
  return (
    <Group aria-label={intl.formatMessage(messages.history)} className={TOOLBAR_GROUP_CLASSES}>
      <ToolAction
        icon={Undo2}
        label={
          state.undoLabel === undefined
            ? intl.formatMessage(messages.undo)
            : intl.formatMessage(undoThis, { label: state.undoLabel })
        }
        shortcut="shell.undo"
        isDisabled={!state.canUndo}
        onPress={() => stack.undo()}
        data-guide="undo"
      />
      <ToolAction
        icon={Redo2}
        label={
          state.redoLabel === undefined
            ? intl.formatMessage(messages.redo)
            : intl.formatMessage(redoThis, { label: state.redoLabel })
        }
        shortcut="shell.redo"
        isDisabled={!state.canRedo}
        onPress={() => stack.redo()}
        data-guide="redo"
      />
    </Group>
  );
}

/** The shell's own shortcuts. */
function ShellShortcuts({
  onCheatSheet,
  annotate,
  popOut,
}: {
  onCheatSheet: () => void;
  annotate: WorkspaceShellProps["annotate"];
  popOut: Window | null;
}) {
  const intl = useIntl();
  const { undo, focusMode, setFocusMode } = useShell();
  const group = intl.formatMessage(messages.workspaceGroup);
  // `A` alone shows the axial plane in the volume viewer: Shift+A (a capital A) annotates.
  useShortcut(
    annotate && !annotate.active && annotate.closed === undefined
      ? {
          id: "shell.annotate",
          keys: "shift+a",
          label: intl.formatMessage(messages.enterAnnotate),
          group,
          run: () => annotate.onChange(true),
        }
      : null,
  );
  // Escape cancels what the tools have in progress first (a shape, a selection); then it leaves.
  useShortcut(
    annotate?.active
      ? {
          id: "shell.exit-annotate",
          keys: "escape",
          label: intl.formatMessage(messages.exitAnnotateLabel),
          group,
          run: () => {
            // An open popover or dialog keeps Escape, even when the focus has left it.
            const dialogs = '[role="dialog"], [role="alertdialog"]';
            if (document.querySelector(dialogs) || popOut?.document.querySelector(dialogs)) {
              return false;
            }
            if (!annotate.cancel?.()) annotate.onChange(false);
          },
          fallback: true,
        }
      : null,
  );
  useShortcut({
    id: "shell.focus-mode",
    keys: "f",
    label: intl.formatMessage(messages.toggleFocusMode),
    group,
    run: () => setFocusMode(!focusMode),
  });
  useShortcut({
    id: "shell.shortcuts",
    keys: "?",
    label: intl.formatMessage(messages.showShortcuts),
    group,
    run: onCheatSheet,
  });
  useShortcut({
    id: "shell.undo",
    keys: "mod+z",
    label: intl.formatMessage(messages.undo),
    group,
    run: () => undo.undo(),
  });
  useShortcut({
    id: "shell.redo",
    keys: "mod+shift+z",
    label: intl.formatMessage(messages.redo),
    group,
    run: () => undo.redo(),
  });
  return null;
}

type SheetId = "worklist" | "tasks";

/** The viewer window's smallest opening size in CSS pixels (the user resizes it at will). */
const VIEWER_POP_OUT_MIN = { width: 480, height: 360 };
/** The height of the tool palette above the viewer in its window. */
const POP_OUT_TOOLBAR_HEIGHT = 44;

/**
 * Scrolls a control that takes focus wholly into view in a scrolling bar: browsers leave a partly
 * shown one where it is. A ref callback (with its cleanup).
 */
function revealFocused(element: HTMLElement | null) {
  if (!element) return;
  const reveal = (event: FocusEvent) => {
    if (event.target instanceof Element) {
      event.target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  };
  element.addEventListener("focusin", reveal);
  return () => element.removeEventListener("focusin", reveal);
}

export function WorkspaceShell({
  header,
  notice,
  worklist,
  taskPanel,
  children,
  onGuide,
  guideUntaken = false,
  undoScope,
  undo: pageUndo,
  embedded = false,
  annotate,
  rail,
  focusStatus,
  onNotice,
}: WorkspaceShellProps) {
  const intl = useIntl();
  const compact = useMediaQuery(COMPACT_QUERY);
  const [shortcuts] = useState(() => new ShortcutRegistry());
  const [ownUndo] = useState(() => new UndoStack());
  const undo = pageUndo ?? ownUndo;
  const [focusMode, setFocusMode] = useState(false);
  // On a tablet in portrait the worklist starts hidden: the viewer needs the width.
  const [worklistOpen, setWorklistOpen] = useState(() => !matchesNow(NARROW_QUERY));
  // In annotation mode the task panel takes the worklist's place; the reader can show the
  // worklist beside it (spec §12).
  const [annotateWorklist, setAnnotateWorklist] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(true);
  const [worklistWidth, setWorklistWidth] = usePanelWidth(WORKLIST_WIDTH);
  const [annotateWidth, setAnnotateWidth] = usePanelWidth(ANNOTATE_WIDTH);
  const [railBody, setRailBody] = useState<HTMLElement | null>(null);
  const [sheet, setSheet] = useState<SheetId | null>(null);
  const [cheatSheet, setCheatSheet] = useState(false);
  const [toolbar, setToolbar] = useState<Record<ToolbarSection, HTMLElement | null>>(
    () =>
      Object.fromEntries(TOOLBAR_SECTIONS.map((section) => [section, null])) as Record<
        ToolbarSection,
        HTMLElement | null
      >,
  );
  // One stable ref per section, so the slots are set once rather than on every render.
  const sectionRefs = useMemo(
    () =>
      Object.fromEntries(
        TOOLBAR_SECTIONS.map((section) => [
          section,
          (node: HTMLElement | null) =>
            setToolbar((before) =>
              before[section] === node ? before : { ...before, [section]: node },
            ),
        ]),
      ) as Record<ToolbarSection, (node: HTMLElement | null) => void>,
    [],
  );
  const [sidePanels, setSidePanels] = useState<HTMLElement | null>(null);
  const worklistId = useId();
  const tasksId = useId();
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [portalHost, setPortalHost] = useState<HTMLDivElement | null>(null);
  const [poppable] = useState(() => ({
    tasks: canPopOut("tasks"),
    viewer: canPopOut("viewer"),
  }));
  const popOut = usePopOut();
  // What went to the pop-out window with the tools: the task panel, or the viewer.
  const poppedKind = popOut.kind;
  const [blocked, setBlocked] = useState(false);
  const popped = popOut.window !== null;
  const tasksAway = popped && poppedKind === "tasks";
  const viewerAway = popped && poppedKind === "viewer";
  // The zones that can move to the pop-out window (`display: contents`: the layout is the page's).
  const toolbarNode = useZoneNode("contents");
  const tasksNode = useZoneNode("contents");
  const viewerNode = useZoneNode("relative min-h-0 flex-1 overflow-hidden");
  // The viewers' tools follow drags and keys on the page's document: the window's go there too.
  useEffect(() => {
    if (!viewerAway || !popOut.window) return;
    return forwardFollowedEvents(popOut.window.document, document);
  }, [viewerAway, popOut.window]);

  useEffect(() => {
    // Keys typed in the pop-out window reach the shortcuts too.
    const targets: (Window | HTMLElement | null)[] = embedded ? [root] : [window, popOut.window];
    const onKeyDown = (event: Event) => shortcuts.handle(event as KeyboardEvent);
    for (const target of targets) target?.addEventListener("keydown", onKeyDown);
    return () => {
      for (const target of targets) target?.removeEventListener("keydown", onKeyDown);
    };
  }, [shortcuts, embedded, root, popOut.window]);
  // Landmarks belong to the page around an embedded shell.
  const Main = embedded ? "section" : "main";
  const Aside = embedded ? "section" : "aside";
  const annotating = annotate?.active === true;
  const annotateWorklistShown = annotateWorklist || annotate?.needsItem === true;
  const worklistShown = !focusMode && (annotating ? annotateWorklistShown : worklistOpen);
  // In annotation mode the task panel takes the worklist's place; outside it, its parts are the
  // side bar's panels. A page without a side bar (the wizard's preview) shows it at the end.
  const tasksAtStart = annotating;
  const tasksShown = (annotating || !rail) && !focusMode && tasksOpen && !tasksAway;
  const railShown = !compact && !focusMode && rail !== undefined;
  const annotationTool = (annotating && annotate?.tool) || null;
  const railOpen = railShown && rail?.open ? { open: rail.open, body: railBody } : null;
  const onModeChange = annotate?.onChange;
  const closed = annotate?.closed;
  const mode = useMemo(
    () =>
      onModeChange ? { onChange: onModeChange, ...(closed !== undefined && { closed }) } : null,
    [onModeChange, closed],
  );

  // The task panel's pop-out window belongs to annotation mode: leaving it brings the panel back.
  useEffect(() => {
    if (!annotating && tasksAway) popOut.close();
  }, [annotating, tasksAway]);

  // A new scope (another item on screen) clears the stack.
  useEffect(() => undo.clear(), [undo, undoScope]);

  const value = useMemo<ShellContextValue>(
    () => ({
      shortcuts,
      undo,
      focusMode,
      setFocusMode,
      compact,
      annotating,
      dismissPanels: () => setSheet(null),
      toolbar,
      sidePanels,
      annotationTool,
      rail: railOpen,
      mode,
    }),
    [
      shortcuts,
      undo,
      focusMode,
      compact,
      annotating,
      toolbar,
      sidePanels,
      annotationTool,
      railOpen?.open,
      railOpen?.body,
      mode,
    ],
  );

  // Plugins' side panels (layers, presets, measurements): in the task sheet on a phone, else
  // under the side bar's first panel; hidden while annotating.
  const sidePanelSlot = <div ref={setSidePanels} hidden={annotating} className="flex flex-col" />;
  const taskZone = <div className="flex min-h-0 flex-1 flex-col">{taskPanel}</div>;

  const tasksAside = (
    <div
      hidden={!tasksShown}
      className="relative shrink-0"
      style={{ width: annotateWidth }}
      data-guide="task-panel-place"
    >
      <Aside
        id={tasksId}
        aria-label={intl.formatMessage(messages.tasks)}
        hidden={!tasksShown}
        className={cn(
          "flex h-full flex-col overflow-y-auto border-line bg-canvas",
          tasksAtStart ? "border-e" : "border-s",
        )}
        data-guide="workspace-task-panel"
      >
        {!tasksAway && <ZoneSlot node={tasksNode} className="contents" />}
      </Aside>
      {tasksShown && (
        <PanelHandle
          side={tasksAtStart ? "start" : "end"}
          label={intl.formatMessage(messages.resizeTasks)}
          controls={tasksId}
          bounds={ANNOTATE_WIDTH}
          width={annotateWidth}
          onWidth={setAnnotateWidth}
          data-guide="resize-tasks"
        />
      )}
    </div>
  );

  /** The browser refused the window: the app's toast, else the page's own line. */
  const onBlocked = () => {
    const title = intl.formatMessage(messages.popOutBlocked);
    if (onNotice) onNotice({ title, tone: "error" });
    else setBlocked(true);
  };
  /** Moves the task panel and the tools to a floating window of their own. */
  const popOutTasks = () => {
    setBlocked(false);
    popOut.open(
      "tasks",
      { width: annotateWidth, height: Math.min(window.innerHeight, 900) },
      intl.formatMessage(messages.popOutTitle),
      onBlocked,
    );
  };
  /**
   * Moves the viewer and the tools to an ordinary window, opened over the viewer at its size:
   * the user then moves it, resizes it, maximises it or puts it full screen.
   */
  const popOutViewer = () => {
    setBlocked(false);
    const box = viewerNode.getBoundingClientRect();
    // The page's chrome above its content (the address bar, the tabs), to place it over the viewer.
    const chrome = Math.max(0, window.outerHeight - window.innerHeight);
    popOut.open(
      "viewer",
      {
        width: Math.max(VIEWER_POP_OUT_MIN.width, box.width),
        height: Math.max(VIEWER_POP_OUT_MIN.height, box.height) + POP_OUT_TOOLBAR_HEIGHT,
        left: window.screenX + box.left,
        top: window.screenY + chrome + box.top - POP_OUT_TOOLBAR_HEIGHT,
      },
      intl.formatMessage(messages.viewer),
      onBlocked,
    );
  };
  const offersPopOut = (poppable.viewer || poppable.tasks) && !compact && !embedded;
  // The top bar's way to put back what went to the window (the window's toolbar has one too).
  const popIn = popped && (
    <ToolAction
      icon={viewerAway ? PictureInPicture : PictureInPicture2}
      label={intl.formatMessage(viewerAway ? messages.popInViewer : messages.popIn)}
      onPress={() => popOut.close()}
      data-guide="pop-in"
    />
  );
  // Pop out: the viewer, and in annotation mode the task panel and tools, from one menu.
  const popOutMenu = !popped && (
    <MenuTrigger>
      <ToolAction
        icon={PictureInPicture2}
        label={intl.formatMessage(messages.popOutMenu)}
        data-guide="pop-out-menu"
      />
      <Menu
        placement="bottom end"
        onAction={(key) => (key === "tasks" ? popOutTasks() : popOutViewer())}
      >
        {annotating && poppable.tasks && (
          <MenuItem id="tasks" data-guide="pop-out">
            <PictureInPicture2 aria-hidden />
            {intl.formatMessage(messages.popOut)}
          </MenuItem>
        )}
        {poppable.viewer && (
          <MenuItem id="viewer" data-guide="pop-out-viewer">
            <PictureInPicture aria-hidden />
            {intl.formatMessage(messages.popOutViewer)}
          </MenuItem>
        )}
      </Menu>
    </MenuTrigger>
  );

  return (
    <ShellContext.Provider value={value}>
      <UNSAFE_PortalProvider getContainer={() => portalHost ?? document.body}>
        <ShellShortcuts
          onCheatSheet={() => setCheatSheet(true)}
          annotate={annotate}
          popOut={popOut.window}
        />
        <div
          ref={setRoot}
          className={cn(
            "flex flex-col overflow-hidden bg-canvas text-fg",
            // The viewport less the web app's maintenance banner, when one shows above.
            embedded ? "h-full" : "h-[calc(100dvh-var(--ygg-banner-height,0px))]",
          )}
          // The reading room: the whole workspace is dark, whatever the app's theme.
          data-theme="dark"
          data-guide="workspace"
          data-focus-mode={focusMode || undefined}
          data-annotating={annotating || undefined}
          data-layout={compact ? "phone" : "desktop"}
        >
          <header
            hidden={focusMode}
            className="flex h-11 shrink-0 items-center gap-1 border-b border-line bg-surface ps-1.5 pe-2"
            data-guide="workspace-top-bar"
          >
            {/* The panel at the start: the worklist, or the task panel in annotation mode. */}
            {compact ? (
              <IconButton
                icon={ListTree}
                label={intl.formatMessage(messages.worklist)}
                onPress={() => setSheet("worklist")}
                data-guide="open-worklist"
              />
            ) : annotating ? (
              <>
                <ToolAction
                  icon={ListTree}
                  label={intl.formatMessage(
                    annotateWorklistShown ? messages.hideWorklist : messages.showWorklist,
                  )}
                  aria-expanded={annotateWorklistShown}
                  aria-controls={worklistId}
                  isDisabled={annotate?.needsItem === true}
                  onPress={() => setAnnotateWorklist((open) => !open)}
                  data-guide="toggle-worklist"
                />
                {!tasksAway && (
                  <ToolAction
                    icon={tasksOpen ? PanelLeftClose : PanelLeftOpen}
                    label={intl.formatMessage(tasksOpen ? messages.hideTasks : messages.showTasks)}
                    aria-expanded={tasksOpen}
                    aria-controls={tasksId}
                    onPress={() => setTasksOpen((open) => !open)}
                    data-guide="toggle-tasks"
                  />
                )}
              </>
            ) : (
              <ToolAction
                icon={worklistOpen ? PanelLeftClose : PanelLeftOpen}
                label={intl.formatMessage(
                  worklistOpen ? messages.hideWorklist : messages.showWorklist,
                )}
                aria-expanded={worklistOpen}
                aria-controls={worklistId}
                onPress={() => setWorklistOpen((open) => !open)}
                data-guide="toggle-worklist"
              />
            )}
            {/* What does not fit scrolls (a phone): a swipe brings a control into view, focus too. */}
            <div
              ref={revealFocused}
              className="flex h-full min-w-0 flex-1 items-center gap-1.5 overflow-x-auto overflow-y-hidden px-1 [scrollbar-width:none]"
              data-guide="workspace-top-bar-content"
            >
              {header}
            </div>
            <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-line" />
            {!compact && (
              <ToolAction
                icon={Keyboard}
                label={intl.formatMessage(messages.shortcuts)}
                shortcut="shell.shortcuts"
                onPress={() => setCheatSheet(true)}
                data-guide="open-shortcuts"
              />
            )}
            {compact ? (
              // A phone (or 200 % zoom): the bar's own actions in one menu, so the page's controls
              // keep their room and nothing lies over another.
              <MenuTrigger>
                <ToolAction
                  icon={Ellipsis}
                  label={intl.formatMessage(messages.more)}
                  dot={!embedded && guideUntaken}
                  data-guide="workspace-more"
                />
                <Menu
                  placement="bottom end"
                  onAction={(key) => {
                    if (key === "focus") setFocusMode(true);
                    else (onGuide ?? (() => setCheatSheet(true)))();
                  }}
                >
                  <MenuItem id="focus" data-guide="focus-mode">
                    <Maximize2 aria-hidden />
                    {intl.formatMessage(messages.focusMode)}
                  </MenuItem>
                  {!embedded && (
                    <MenuItem id="guide" data-guide="guide-button">
                      <CircleHelp aria-hidden />
                      {intl.formatMessage(messages.guide)}
                    </MenuItem>
                  )}
                </Menu>
              </MenuTrigger>
            ) : (
              <>
                <ToolAction
                  icon={Maximize2}
                  label={intl.formatMessage(messages.focusMode)}
                  shortcut="shell.focus-mode"
                  onPress={() => setFocusMode(true)}
                  data-guide="focus-mode"
                />
                {offersPopOut && (popIn || popOutMenu)}
                {!embedded && (
                  <ToolAction
                    icon={CircleHelp}
                    label={intl.formatMessage(messages.guide)}
                    onPress={onGuide ?? (() => setCheatSheet(true))}
                    dot={guideUntaken}
                    data-guide="guide-button"
                  />
                )}
              </>
            )}
            {compact && (
              <IconButton
                icon={SquareCheckBig}
                label={intl.formatMessage(messages.tasks)}
                onPress={() => setSheet("tasks")}
                data-guide="open-tasks"
              />
            )}
          </header>
          {notice && !focusMode && <div className="shrink-0">{notice}</div>}
          {blocked && (
            <p
              role="alert"
              className="shrink-0 border-b border-line bg-surface px-3 py-1.5 text-sm text-error-fg"
              data-guide="pop-out-blocked"
            >
              <FormattedMessage {...messages.popOutBlocked} />
            </p>
          )}
          <div className="flex min-h-0 flex-1">
            {!compact && (
              <div
                hidden={!worklistShown}
                className="relative shrink-0"
                style={{ width: worklistWidth }}
                data-guide="worklist-place"
              >
                <Aside
                  id={worklistId}
                  aria-label={intl.formatMessage(messages.worklist)}
                  hidden={!worklistShown}
                  className="flex h-full flex-col border-e border-line bg-canvas"
                  data-guide="workspace-worklist"
                >
                  {worklist}
                </Aside>
                {worklistShown && (
                  <PanelHandle
                    side="start"
                    label={intl.formatMessage(messages.resizeWorklist)}
                    controls={worklistId}
                    bounds={WORKLIST_WIDTH}
                    width={worklistWidth}
                    onWidth={setWorklistWidth}
                    data-guide="resize-worklist"
                  />
                )}
              </div>
            )}
            {/* Mounted at the start (hidden outside annotation mode) where there is a side bar. */}
            {!compact && (tasksAtStart || rail) && tasksAside}
            <Main
              aria-label={intl.formatMessage(messages.viewer)}
              className="relative flex min-w-0 flex-1 flex-col bg-bark-950"
              data-guide="workspace-viewer"
            >
              {!popped && <ZoneSlot node={toolbarNode} className="contents" />}
              {viewerAway ? (
                <div
                  className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-fg-muted"
                  data-guide="viewer-away"
                >
                  <p role="status">
                    <FormattedMessage {...messages.viewerAway} />
                  </p>
                  <Button onPress={() => popOut.close()}>
                    <PictureInPicture aria-hidden />
                    <FormattedMessage {...messages.popInViewer} />
                  </Button>
                </div>
              ) : (
                <ZoneSlot node={viewerNode} className="contents" />
              )}
            </Main>
            {!compact && !tasksAtStart && !rail && tasksAside}
            {railShown && rail && (
              <Rail
                {...rail}
                onBody={setRailBody}
                sidePanels={annotating ? undefined : sidePanelSlot}
              />
            )}
          </div>
        </div>
        {compact && (
          <>
            <Sheet
              isOpen={sheet === "worklist"}
              onOpenChange={(open) => !open && setSheet(null)}
              data-guide="worklist-sheet"
            >
              <Dialog title={intl.formatMessage(messages.worklist)} className="h-[70dvh]">
                <div className="flex min-h-0 flex-1 flex-col">{worklist}</div>
              </Dialog>
            </Sheet>
            <Sheet
              isOpen={sheet === "tasks"}
              onOpenChange={(open) => !open && setSheet(null)}
              data-guide="task-sheet"
            >
              <Dialog title={intl.formatMessage(messages.tasks)}>
                {taskZone}
                {sidePanelSlot}
              </Dialog>
            </Sheet>
          </>
        )}
        <Zone node={toolbarNode} popOut={popOut.window} host={portalHost}>
          <Toolbar
            aria-label={intl.formatMessage(messages.toolbar)}
            // What does not fit goes on another row, never out of sight behind a scroll.
            className={cn(
              "flex flex-wrap items-center gap-y-1",
              focusMode && !popped
                ? "absolute start-1/2 top-3 z-10 max-w-[90%] -translate-x-1/2 rounded-panel border border-line bg-surface p-1 shadow-overlay rtl:translate-x-1/2"
                : "min-h-11 shrink-0 border-b border-line bg-surface px-1.5 py-1.5",
            )}
            data-guide={focusMode && !popped ? "tool-palette" : "viewer-toolbar"}
          >
            <History />
            {/* Plugins' groups go here, by section, before the shell's last buttons, so Tab enters
                the toolbar on the first tool. */}
            {TOOLBAR_SECTIONS.map((section) => (
              <div key={section} ref={sectionRefs[section]} className="contents" />
            ))}
            {focusMode && !popped && (
              <Group
                aria-label={intl.formatMessage(messages.focusMode)}
                className={TOOLBAR_GROUP_CLASSES}
              >
                {focusStatus && (
                  <span className="flex items-center gap-1.5 px-1" data-guide="focus-status">
                    {focusStatus}
                  </span>
                )}
                <ToolAction
                  icon={Minimize2}
                  label={intl.formatMessage(messages.exitFocusMode)}
                  shortcut="shell.focus-mode"
                  onPress={() => setFocusMode(false)}
                  data-guide="exit-focus-mode"
                />
              </Group>
            )}
            {/* In the pop-out window: the way back, with the tools that went there. */}
            {popped && (
              <Group
                aria-label={intl.formatMessage(messages.popOutGroup)}
                className={TOOLBAR_GROUP_CLASSES}
              >
                <ToolAction
                  icon={viewerAway ? PictureInPicture : PictureInPicture2}
                  label={intl.formatMessage(viewerAway ? messages.popInViewer : messages.popIn)}
                  onPress={() => popOut.close()}
                  data-guide={viewerAway ? "pop-out-viewer" : "pop-out"}
                />
              </Group>
            )}
          </Toolbar>
        </Zone>
        {!compact && (
          <Zone node={tasksNode} popOut={tasksAway ? popOut.window : null} host={portalHost}>
            {taskZone}
          </Zone>
        )}
        <Zone node={viewerNode} popOut={viewerAway ? popOut.window : null} host={portalHost}>
          {children}
        </Zone>
        {popOut.window && (
          <PopOutWindow
            popOut={popOut.window}
            toolbar={toolbarNode}
            content={viewerAway ? viewerNode : tasksNode}
            kind={poppedKind}
            label={intl.formatMessage(viewerAway ? messages.viewer : messages.tasks)}
          />
        )}
        <CheatSheet isOpen={cheatSheet} onOpenChange={setCheatSheet} />
      </UNSAFE_PortalProvider>
      {/* Overlays of the workspace (popovers, menus, dialogs) open here: in its dark theme. */}
      <div ref={setPortalHost} data-theme="dark" className="contents text-fg" />
    </ShellContext.Provider>
  );
}
