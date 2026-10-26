/** What each type of this package records, and an example of when to use it (plugin API 1.4.0). */
import { defineMessages } from "react-intl";

export const help = defineMessages({
  interval: {
    id: "annotationType.temporal.interval.description",
    defaultMessage: "Labelled time intervals of a video.",
  },
  intervalExample: {
    id: "annotationType.temporal.interval.example",
    defaultMessage: "Surgical phases in a procedure video.",
  },
  frameTag: {
    id: "annotationType.temporal.frameTag.description",
    defaultMessage: "Labels on single video frames.",
  },
  frameTagExample: {
    id: "annotationType.temporal.frameTag.example",
    defaultMessage: "The frame where an instrument first appears.",
  },
  phases: {
    id: "annotationType.temporal.phases.description",
    defaultMessage: "Consecutive phases of a video or a signal, each starting where the last ends.",
  },
  phasesExample: {
    id: "annotationType.temporal.phases.example",
    defaultMessage: "The phases of a laparoscopic cholecystectomy, or sleep stages.",
  },
  signalInterval: {
    id: "annotationType.temporal.signalInterval.description",
    defaultMessage: "Labelled time intervals of a signal.",
  },
  signalIntervalExample: {
    id: "annotationType.temporal.signalInterval.example",
    defaultMessage: "Episodes of atrial fibrillation on an ECG.",
  },
  signalEvent: {
    id: "annotationType.temporal.signalEvent.description",
    defaultMessage: "Labelled instants of a signal.",
  },
  signalEventExample: {
    id: "annotationType.temporal.signalEvent.example",
    defaultMessage: "Seizure onsets on an EEG.",
  },
});
