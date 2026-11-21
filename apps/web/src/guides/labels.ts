/**
 * The walkthrough's own controls and the offers of first-run and "what's new" tours: what every
 * page needs. The tours' texts are in `messages.ts` (for the catalog and the tests); at run time
 * they are read from the catalog by ID (`resolve.ts`), so the first screen does not load them
 * (audit X-49).
 */
import { defineMessage, defineMessages } from "react-intl";

/** The walkthrough's own controls and the offers of first-run and "what's new" tours. */
export const guideMessages = defineMessages({
  guide: { id: "guide.button", defaultMessage: "Guide" },
  next: { id: "guide.next", defaultMessage: "Next" },
  previous: { id: "guide.previous", defaultMessage: "Previous" },
  done: { id: "guide.done", defaultMessage: "Done" },
  close: { id: "guide.close", defaultMessage: "Close the guide" },
  firstRun: { id: "guide.offer.firstRun", defaultMessage: "New here?" },
  take: { id: "guide.offer.take", defaultMessage: "Take the tour" },
  whatsNew: { id: "guide.offer.whatsNew", defaultMessage: "What's new" },
  show: { id: "guide.offer.show", defaultMessage: "Show me" },
  dismiss: { id: "guide.offer.dismiss", defaultMessage: "No thanks" },
});

/** The walkthrough's progress, with Driver.js's placeholders as values. */
export const progressMessage = defineMessage<{ current: string; total: string }>({
  id: "guide.progress",
  defaultMessage: "{current} of {total}",
});
