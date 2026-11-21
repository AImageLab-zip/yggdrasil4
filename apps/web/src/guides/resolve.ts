/** Tours (data) to the walkthrough's steps (text), in the reader's language. */
import type { Tour, TourText } from "@yggdrasil/specs";
import type { GuideLabels, GuideStep } from "@yggdrasil/ui";
import type { IntlShape, MessageDescriptor } from "react-intl";
import { guideMessages, progressMessage } from "./labels.ts";

/** A tour text: a catalog message with its values, or the project's own text as written. */
export function tourText(intl: IntlShape, text: TourText): string {
  if ("text" in text) return text.text;
  // Tours name catalog messages (`messages.ts`, extracted into the catalog), read here by ID.
  // `tours.test.ts` keeps unknown IDs out of the built-in tours; show the ID rather than nothing.
  if (!(text.message in intl.messages)) return text.message;
  const descriptor: MessageDescriptor = { id: text.message };
  return intl.formatMessage(descriptor, text.values);
}

export function resolveTour(intl: IntlShape, tour: Tour): GuideStep[] {
  return tour.steps.map((step) => ({
    anchor: step.anchor,
    ...(step.within && { within: step.within }),
    ...(step.title && { title: tourText(intl, step.title) }),
    body: step.body.map((text) => tourText(intl, text)),
    ...(step.side && { side: step.side }),
    ...(step.align && { align: step.align }),
  }));
}

export function guideLabels(intl: IntlShape): GuideLabels {
  return {
    next: intl.formatMessage(guideMessages.next),
    previous: intl.formatMessage(guideMessages.previous),
    done: intl.formatMessage(guideMessages.done),
    close: intl.formatMessage(guideMessages.close),
    name: intl.formatMessage(guideMessages.guide),
    progress: intl.formatMessage(progressMessage, {
      current: "{{current}}",
      total: "{{total}}",
    }),
  };
}

/** Several tours as one, in order (a "what's new" tour of every entry not seen yet). */
export function concatTours(id: string, tours: readonly Tour[]): Tour | null {
  const steps = tours.flatMap((tour) => tour.steps);
  const [first, ...rest] = steps;
  return first ? { id, steps: [first, ...rest] } : null;
}
