/**
 * Temporal annotation types (spec §6 "Temporal", WP-87): intervals of a video and tagged frames.
 * One annotation per reader and target holds all their intervals (or tags) of the task, so the
 * one-annotation-per-slot rule holds and they autosave like any answer; the positions are frames
 * in presentation order with their times, marked at the frame the video player shows.
 */

import { LabelsConfigEditor } from "@yggdrasil/annotation-geometry";
import {
  type AnnotationTypePlugin,
  itemGuidelines,
  type PayloadProblem,
  renamed,
  specsSchema,
  typeHelp,
} from "@yggdrasil/plugin-api";
import type {
  SignalEventBody,
  SignalEventConfig,
  SignalIntervalBody,
  SignalIntervalConfig,
  TemporalFrameTagBody,
  TemporalFrameTagConfig,
  TemporalIntervalBody,
  TemporalIntervalConfig,
} from "@yggdrasil/specs";
import { help } from "./help.ts";
import { FrameTagInput, IntervalInput } from "./inputs.tsx";
import { SignalEventInput, SignalIntervalInput } from "./signal.tsx";

const selector = { required: false };

const labelIds = (config: { labels: readonly { id: string }[] }) =>
  new Set(config.labels.map((label) => label.id));

/** `ygg.temporal.interval@1`: labelled runs of frames (phases, events). */
export const temporalInterval: AnnotationTypePlugin<TemporalIntervalBody, TemporalIntervalConfig> =
  {
    id: "ygg.temporal.interval",
    version: "1.0.0",
    name: "Interval",
    ...typeHelp(help.interval, help.intervalExample),
    body: specsSchema("urn:ygg:schema:types:ygg.temporal.interval:body:1"),
    config: specsSchema("urn:ygg:schema:types:ygg.temporal.interval:config:1"),
    levels: ["series", "asset"],
    selector,
    validate: (body, config) => {
      const known = labelIds(config);
      return body.intervals.flatMap((interval, index): PayloadProblem[] => {
        const pointer = `/intervals/${index}`;
        if (!known.has(interval.label))
          return [{ pointer: `${pointer}/label`, code: "unknown-label" }];
        if (interval.end < interval.start || interval.endTime < interval.startTime) {
          return [{ pointer: `${pointer}/end`, code: "end-before-start" }];
        }
        return [];
      });
    },
    references: {
      defined: (config) => config.labels.map((label) => label.id),
      used: (body) => [...new Set(body.intervals.map((interval) => interval.label))],
      rename: (body, map) => ({
        ...body,
        intervals: body.intervals.map((interval) => ({
          ...interval,
          label: renamed(interval.label, map),
        })) as typeof body.intervals,
      }),
    },
    guidelines: itemGuidelines("labels"),
    aggregation: "none",
    input: IntervalInput,
    configEditor: LabelsConfigEditor,
  };

/** `ygg.temporal.frame-tag@1`: labelled single frames (events, key frames). */
export const temporalFrameTag: AnnotationTypePlugin<TemporalFrameTagBody, TemporalFrameTagConfig> =
  {
    id: "ygg.temporal.frame-tag",
    version: "1.0.0",
    name: "Frame tag",
    ...typeHelp(help.frameTag, help.frameTagExample),
    body: specsSchema("urn:ygg:schema:types:ygg.temporal.frame-tag:body:1"),
    config: specsSchema("urn:ygg:schema:types:ygg.temporal.frame-tag:config:1"),
    levels: ["series", "asset"],
    selector,
    validate: (body, config) => {
      const known = labelIds(config);
      const seen = new Set<string>();
      return body.tags.flatMap((tag, index): PayloadProblem[] => {
        const pointer = `/tags/${index}`;
        if (!known.has(tag.label)) return [{ pointer: `${pointer}/label`, code: "unknown-label" }];
        const key = `${tag.label}@${tag.frame}`;
        if (seen.has(key)) return [{ pointer, code: "duplicate-tag" }];
        seen.add(key);
        return [];
      });
    },
    references: {
      defined: (config) => config.labels.map((label) => label.id),
      used: (body) => [...new Set(body.tags.map((tag) => tag.label))],
      rename: (body, map) => ({
        ...body,
        tags: body.tags.map((tag) => ({
          ...tag,
          label: renamed(tag.label, map),
        })) as typeof body.tags,
      }),
    },
    guidelines: itemGuidelines("labels"),
    aggregation: "none",
    input: FrameTagInput,
    configEditor: LabelsConfigEditor,
  };

/** Channels ascending without repeats, as the contract says. */
const channelProblems = (
  channels: readonly number[] | undefined,
  pointer: string,
): PayloadProblem[] =>
  channels?.some((channel, i) => i > 0 && channel <= (channels[i - 1] ?? -1))
    ? [{ pointer: `${pointer}/channels`, code: "channels-unordered" }]
    : [];

/** `ygg.signal.interval@1` (WP-91): labelled time ranges of a recording (waves, seizures). */
export const signalInterval: AnnotationTypePlugin<SignalIntervalBody, SignalIntervalConfig> = {
  id: "ygg.signal.interval",
  version: "1.0.0",
  name: "Signal interval",
  ...typeHelp(help.signalInterval, help.signalIntervalExample),
  body: specsSchema("urn:ygg:schema:types:ygg.signal.interval:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.signal.interval:config:1"),
  levels: ["series"],
  selector,
  validate: (body, config) => {
    const known = labelIds(config);
    return body.intervals.flatMap((interval, index): PayloadProblem[] => {
      const pointer = `/intervals/${index}`;
      if (!known.has(interval.label))
        return [{ pointer: `${pointer}/label`, code: "unknown-label" }];
      if (interval.end < interval.start)
        return [{ pointer: `${pointer}/end`, code: "end-before-start" }];
      return channelProblems(interval.channels, pointer);
    });
  },
  references: {
    defined: (config) => config.labels.map((label) => label.id),
    used: (body) => [...new Set(body.intervals.map((interval) => interval.label))],
    rename: (body, map) => ({
      ...body,
      intervals: body.intervals.map((interval) => ({
        ...interval,
        label: renamed(interval.label, map),
      })) as typeof body.intervals,
    }),
  },
  guidelines: itemGuidelines("labels"),
  aggregation: "none",
  input: SignalIntervalInput,
  configEditor: LabelsConfigEditor,
};

/** `ygg.signal.event@1` (WP-91): labelled times of a recording (R peaks, spikes, artefacts). */
export const signalEvent: AnnotationTypePlugin<SignalEventBody, SignalEventConfig> = {
  id: "ygg.signal.event",
  version: "1.0.0",
  name: "Signal event",
  ...typeHelp(help.signalEvent, help.signalEventExample),
  body: specsSchema("urn:ygg:schema:types:ygg.signal.event:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.signal.event:config:1"),
  levels: ["series"],
  selector,
  validate: (body, config) => {
    const known = labelIds(config);
    const seen = new Set<string>();
    return body.events.flatMap((event, index): PayloadProblem[] => {
      const pointer = `/events/${index}`;
      if (!known.has(event.label)) return [{ pointer: `${pointer}/label`, code: "unknown-label" }];
      const key = `${event.label}@${event.time}@${event.channels?.join(",") ?? ""}`;
      if (seen.has(key)) return [{ pointer, code: "duplicate-event" }];
      seen.add(key);
      return channelProblems(event.channels, pointer);
    });
  },
  references: {
    defined: (config) => config.labels.map((label) => label.id),
    used: (body) => [...new Set(body.events.map((event) => event.label))],
    rename: (body, map) => ({
      ...body,
      events: body.events.map((event) => ({
        ...event,
        label: renamed(event.label, map),
      })) as typeof body.events,
    }),
  },
  guidelines: itemGuidelines("labels"),
  aggregation: "none",
  input: SignalEventInput,
  configEditor: LabelsConfigEditor,
};

export const temporalTypes = [
  temporalInterval,
  temporalFrameTag,
  signalInterval,
  signalEvent,
] as const;
export { FrameTagInput, IntervalInput, sortIntervals, sortTags, withEnd } from "./inputs.tsx";
export {
  roundTime,
  SignalEventInput,
  SignalIntervalInput,
  sortSignalEvents,
  sortSignalIntervals,
} from "./signal.tsx";
