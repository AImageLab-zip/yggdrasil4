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
  specsSchema,
} from "@yggdrasil/plugin-api";
import type {
  TemporalFrameTagBody,
  TemporalFrameTagConfig,
  TemporalIntervalBody,
  TemporalIntervalConfig,
} from "@yggdrasil/specs";
import { FrameTagInput, IntervalInput } from "./inputs.tsx";

const selector = { required: false };

const labelIds = (config: { labels: readonly { id: string }[] }) =>
  new Set(config.labels.map((label) => label.id));

/** `ygg.temporal.interval@1`: labelled runs of frames (phases, events). */
export const temporalInterval: AnnotationTypePlugin<TemporalIntervalBody, TemporalIntervalConfig> =
  {
    id: "ygg.temporal.interval",
    version: "1.0.0",
    name: "Interval",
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
    },
    guidelines: itemGuidelines("labels"),
    aggregation: "none",
    input: FrameTagInput,
    configEditor: LabelsConfigEditor,
  };

export const temporalTypes = [temporalInterval, temporalFrameTag] as const;
export { FrameTagInput, IntervalInput, sortIntervals, sortTags, withEnd } from "./inputs.tsx";
