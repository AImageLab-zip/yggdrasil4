import { useQuery } from "@tanstack/react-query";
import { Button, cn, Menu, MenuItem, MenuTrigger, Tooltip } from "@yggdrasil/ui";
import {
  CircleHelp,
  Info,
  MessageCircleQuestion,
  MessageSquarePlus,
  Route,
  Sparkles,
} from "lucide-react";
import { useState } from "react";
import type { Key } from "react-aria-components";
import { defineMessages, FormattedMessage, useIntl } from "react-intl";
import { HelpDialog, useHelpAssistant } from "../assistant/HelpDialog.tsx";
import { meQuery } from "../auth/session.ts";
import { FeedbackDialog, type FeedbackDraft } from "../feedback/FeedbackDialog.tsx";
import {
  GuideDot,
  useGuideUntaken,
  useStartGuide,
  useStartWhatsNew,
} from "../guides/GuideContext.tsx";
import { AboutModal } from "./AboutDialog.tsx";

const messages = defineMessages({
  help: { id: "shell.help", defaultMessage: "Help" },
  guide: { id: "shell.help.guide", defaultMessage: "Guide to this page" },
  ask: { id: "shell.help.ask", defaultMessage: "Ask the assistant" },
  whatsNew: { id: "shell.help.whatsNew", defaultMessage: "What's new" },
  feedback: { id: "shell.help.feedback", defaultMessage: "Suggest a change…" },
  about: { id: "shell.help.about", defaultMessage: "About Yggdrasil" },
});

/**
 * The rail's Help menu: the page's guide, the documentation assistant (when the instance has one
 * and the account may ask it), the latest "what's new" tours again, "Suggest a change" (feedback
 * to the superadmins) and the About dialog with the version, the licence and the legal texts.
 */
export function HelpMenu({ collapsed = false }: { collapsed?: boolean }) {
  const intl = useIntl();
  const { data: me } = useQuery(meQuery);
  const assistant = useHelpAssistant(me);
  const startGuide = useStartGuide();
  const startNews = useStartWhatsNew();
  // The page's tour not taken yet (a declined offer lives on here only): a dot until it is.
  const untaken = useGuideUntaken();
  const [asking, setAsking] = useState(false);
  const [about, setAbout] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  // The draft outlives the dialog: closing it keeps the text until it is sent.
  const [draft, setDraft] = useState<FeedbackDraft>({ kind: "idea", text: "" });

  const onAction = (key: Key) => {
    if (key === "guide") startGuide();
    if (key === "ask") setAsking(true);
    if (key === "whats-new") startNews();
    if (key === "feedback") setSuggesting(true);
    if (key === "about") setAbout(true);
  };

  return (
    <>
      <MenuTrigger>
        <Tooltip
          content={intl.formatMessage(messages.help)}
          placement="end"
          isDisabled={!collapsed}
        >
          <Button
            variant="ghost"
            className={cn(
              "relative w-full justify-start gap-2.5 px-2.5",
              collapsed && "justify-center px-0",
            )}
            data-guide="guide-button"
          >
            {untaken && <GuideDot className="absolute top-1 start-1.5" />}
            <CircleHelp aria-hidden />
            <span className={collapsed ? "sr-only" : undefined}>
              <FormattedMessage {...messages.help} />
            </span>
          </Button>
        </Tooltip>
        <Menu
          placement="top start"
          aria-label={intl.formatMessage(messages.help)}
          onAction={onAction}
        >
          <MenuItem id="guide" data-guide="menu-guide">
            <Route aria-hidden />
            <FormattedMessage {...messages.guide} />
            {untaken && <GuideDot className="ms-auto" />}
          </MenuItem>
          {assistant && (
            <MenuItem id="ask" data-guide="nav-help">
              <MessageCircleQuestion aria-hidden />
              <FormattedMessage {...messages.ask} />
            </MenuItem>
          )}
          <MenuItem id="whats-new" data-guide="menu-whats-new">
            <Sparkles aria-hidden />
            <FormattedMessage {...messages.whatsNew} />
          </MenuItem>
          {me && (
            <MenuItem id="feedback" data-guide="menu-feedback">
              <MessageSquarePlus aria-hidden />
              <FormattedMessage {...messages.feedback} />
            </MenuItem>
          )}
          <MenuItem id="about" data-guide="about">
            <Info aria-hidden />
            <FormattedMessage {...messages.about} />
          </MenuItem>
        </Menu>
      </MenuTrigger>
      {asking && me && assistant && (
        <HelpDialog userId={me.id} model={assistant.model} onClose={() => setAsking(false)} />
      )}
      {me && (
        <FeedbackDialog
          isOpen={suggesting}
          onOpenChange={setSuggesting}
          draft={draft}
          onDraft={setDraft}
        />
      )}
      <AboutModal isOpen={about} onOpenChange={setAbout} />
    </>
  );
}
