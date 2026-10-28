/**
 * Dictation (spec §6, §12): readers speak a free-text answer. On a free-text task bound to
 * an interactive processor of mode `transcribe`, the reader opens a session (a job of that
 * processor: no keys granted, since it reads nothing of the project; its statement signed), then
 * holds push-to-talk: the microphone's audio goes to the processor as it is captured, sealed
 * under the session key, and the text it hears so far comes back while they speak. Releasing
 * ends the utterance; its final text is a proposal the reader keeps (appended to the answer,
 * which autosaves like every answer) or discards.
 *
 * Audio lives only in page memory. On a task that keeps transcripts only (the default), samples
 * are sent and dropped; on one whose `voice` is `transcript-and-audio`, the utterance's samples
 * are held until the reader keeps or discards its text, and kept ones are stored encrypted with
 * the answer (`recordings.ts`). The session ends when the reader ends it, leaves the series or
 * the workspace, locks or signs out, and after the server's idle time.
 */
import { useQueryClient } from "@tanstack/react-query";
import type { Manifest } from "@yggdrasil/specs";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { beforeLock } from "../crypto/keys.ts";
import {
  InteractiveSession,
  type SessionMessage,
  type SessionStatus,
} from "../processors/session.ts";
import { isVisitor, type Project } from "../projects/data.ts";
import { type AssistProcessor, interactiveByTask, useVerifiedProcessors } from "./assist.ts";
import { Microphone, MicrophoneError } from "./microphone.ts";
import { MAX_UTTERANCE_SECONDS, pcmBytes, SAMPLE_RATE } from "./pcm.ts";
import { interactiveTasks } from "./visitorTools.ts";

/** What the workspace gives each free-text task's dictation. */
export interface DictationHost {
  readonly projectId: string;
  /** The open series, where sessions run (none: no dictation). */
  readonly seriesId: string | undefined;
  /** The transcription processors task `taskId` can use on the open series. */
  processorsFor(taskId: string): readonly AssistProcessor[];
  /**
   * Whether task `taskId` shows dictation without processors: a visitor of a demo project, whose
   * manifest binds one to it (the tool is there, and using it says visitors cannot).
   */
  refuses(taskId: string): boolean;
  /** One dictation at a time: claiming ends the one that held it. Returns the release. */
  claim(stop: () => void): () => void;
}

export interface DictationHostOptions {
  readonly project: Project;
  readonly manifest: Manifest | undefined;
  readonly series: { readonly id: string; readonly plugin: string } | undefined;
  /** The reader may write (annotate mode, not review). */
  readonly canWrite: boolean;
}

export function useDictationHost({
  project,
  manifest,
  series,
  canWrite,
}: DictationHostOptions): DictationHost {
  const canRun =
    canWrite &&
    project.status === "active" &&
    !!project.membership?.permissions.includes("jobs.run");
  const { processors, verified, verifiedKey } = useVerifiedProcessors(project.id, canRun);
  const byTask = useMemo(
    () =>
      canRun
        ? interactiveByTask(processors, manifest, verified, series?.plugin, "transcribe")
        : new Map<string, AssistProcessor[]>(),
    [canRun, processors, manifest, verifiedKey, series?.plugin],
  );
  // A visitor of a demo project sees the tool, and gets no AI (`visitorTools.ts`).
  const visitorTasks = useMemo(
    () => (canWrite && isVisitor(project) ? interactiveTasks(manifest) : new Set<string>()),
    [canWrite, project, manifest],
  );
  const holder = useRef<(() => void) | null>(null);
  return useMemo(
    () => ({
      projectId: project.id,
      seriesId: series?.id,
      processorsFor: (taskId: string) => byTask.get(taskId) ?? [],
      refuses: (taskId: string) => !byTask.has(taskId) && visitorTasks.has(taskId),
      claim: (stop: () => void) => {
        const previous = holder.current;
        holder.current = stop;
        if (previous && previous !== stop) previous();
        return () => {
          if (holder.current === stop) holder.current = null;
        };
      },
    }),
    [project.id, series?.id, byTask, visitorTasks],
  );
}

export const DictationContext = createContext<DictationHost | null>(null);

/** The final text of an utterance, with its samples when the task keeps voices. */
export interface DictationProposal {
  readonly utterance: number;
  readonly text: string;
  /** The utterance's samples (16 kHz), only on a task that keeps voices. */
  readonly samples: readonly Int16Array[] | null;
  readonly seconds: number;
}

export interface Dictation {
  /** The transcription processors bound to the task (none: no dictation). */
  readonly processors: readonly AssistProcessor[];
  /** A visitor's dictation: shown, and refused when used (`visitorTools.ts`). */
  readonly refused: boolean;
  /** The processor of the open session. */
  readonly processorId: string | null;
  readonly status: SessionStatus | null;
  /** The microphone is open: the reader holds push-to-talk. */
  readonly talking: boolean;
  /** Seconds of the current utterance. */
  readonly seconds: number;
  /** What the processor heard so far of the current utterance. */
  readonly partial: string;
  /** The reader released push-to-talk; the final text has not come yet. */
  readonly finishing: boolean;
  readonly proposal: DictationProposal | null;
  /** The processor's message, or a microphone problem (`mic-denied`, `mic-absent`, …). */
  readonly error: string | null;
  start(processorId: string): void;
  stop(): void;
  press(): void;
  release(): void;
  /** Drops the proposal (and its samples). */
  discard(): void;
}

/**
 * The dictation of one free-text task. `keepAudio`: the task keeps voices, so each utterance's
 * samples are held for its proposal.
 */
export function useDictation(taskId: string, keepAudio: boolean): Dictation {
  const host = useContext(DictationContext);
  const queryClient = useQueryClient();
  const processors = host?.processorsFor(taskId) ?? [];
  const [processorId, setProcessorId] = useState<string | null>(null);
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const [talking, setTalking] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [partial, setPartial] = useState("");
  const [finishing, setFinishing] = useState(false);
  const [proposal, setProposal] = useState<DictationProposal | null>(null);
  const [error, setError] = useState<string | null>(null);

  const session = useRef<InteractiveSession | null>(null);
  const release = useRef<(() => void) | null>(null);
  const microphone = useRef<Promise<Microphone | null> | null>(null);
  /** The utterance being spoken or finished, its samples and count, its chunks sent. */
  const utterance = useRef(0);
  const held = useRef<Int16Array[]>([]);
  const heard = useRef(0);
  const chunks = useRef(0);
  const keep = useRef(keepAudio);
  keep.current = keepAudio;

  const closeMicrophone = async (): Promise<void> => {
    const opening = microphone.current;
    microphone.current = null;
    setTalking(false);
    const mic = await opening;
    await mic?.close();
  };

  const stop = () => {
    void closeMicrophone();
    session.current?.close();
    session.current = null;
    release.current?.();
    release.current = null;
    held.current = [];
    setProcessorId(null);
    setStatus(null);
    setPartial("");
    setFinishing(false);
    setProposal(null);
    setError(null);
    setSeconds(0);
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;

  // The session ends with the panel, another series, and before the keys lock.
  useEffect(() => () => stopRef.current(), []);
  const seriesId = host?.seriesId;
  useEffect(() => {
    stopRef.current();
  }, [seriesId]);
  useEffect(
    () =>
      beforeLock(async () => {
        stopRef.current();
      }),
    [],
  );

  const onMessage = (message: SessionMessage) => {
    const { header } = message;
    const about = typeof header.utterance === "number" ? header.utterance : null;
    if (header.type === "partial" && about === utterance.current) {
      if (typeof header.text === "string") setPartial(header.text);
    } else if (header.type === "final" && about === utterance.current) {
      const text = typeof header.text === "string" ? header.text.trim() : "";
      setFinishing(false);
      setPartial("");
      setProposal(
        text === ""
          ? null
          : {
              utterance: about,
              text,
              samples: keep.current ? held.current : null,
              seconds: heard.current / SAMPLE_RATE,
            },
      );
      held.current = [];
    } else if (header.type === "error" && (about === null || about === utterance.current)) {
      setFinishing(false);
      setError(typeof header.message === "string" ? header.message : "error");
    }
  };

  const send = (message: SessionMessage) => {
    void session.current?.send(message);
  };

  const onChunk = (samples: Int16Array, number: number) => {
    if (number !== utterance.current) return;
    if (heard.current >= MAX_UTTERANCE_SECONDS * SAMPLE_RATE) return;
    heard.current += samples.length;
    if (keep.current) held.current.push(samples);
    send({
      header: { type: "audio", utterance: number, chunk: chunks.current++ },
      body: pcmBytes(samples),
    });
    setSeconds(heard.current / SAMPLE_RATE);
    // Five minutes at most: the utterance ends as if the reader released the button.
    if (heard.current >= MAX_UTTERANCE_SECONDS * SAMPLE_RATE) releaseTalk();
  };

  const releaseTalk = () => {
    if (!microphone.current) return;
    const number = utterance.current;
    setFinishing(true);
    void closeMicrophone().then(() =>
      send({ header: { type: "end", utterance: number }, body: new Uint8Array() }),
    );
  };

  const ready = status?.kind === "ready";
  return {
    refused: host?.refuses(taskId) ?? false,
    processors,
    processorId,
    status,
    talking,
    seconds,
    partial,
    finishing,
    proposal,
    error,
    start: (id) => {
      const choice = processors.find((p) => p.processor.id === id);
      if (!choice || !host?.seriesId) return;
      stop();
      const opened = new InteractiveSession(
        queryClient,
        host.projectId,
        choice.processor,
        { kind: "series", id: host.seriesId },
        {
          status: (next) => {
            if (session.current !== opened) return;
            setStatus(next);
            if (next.kind === "ended") void closeMicrophone();
          },
          message: (message) => {
            if (session.current === opened) onMessage(message);
          },
        },
      );
      session.current = opened;
      release.current = host.claim(() => stopRef.current());
      utterance.current = 0;
      setProcessorId(id);
      setStatus(opened.status);
      opened.start({}).catch(() => {});
    },
    stop,
    press: () => {
      if (!ready || microphone.current || finishing || proposal) return;
      const number = ++utterance.current;
      held.current = [];
      heard.current = 0;
      chunks.current = 0;
      setError(null);
      setPartial("");
      setSeconds(0);
      setTalking(true);
      const opening = Microphone.open({ onChunk: (samples) => onChunk(samples, number) }).catch(
        (failure: unknown) => {
          const code = failure instanceof MicrophoneError ? failure.code : "failed";
          if (microphone.current === opening) microphone.current = null;
          setTalking(false);
          setError(`mic-${code}`);
          return null;
        },
      );
      microphone.current = opening;
    },
    release: releaseTalk,
    discard: () => {
      held.current = [];
      setProposal(null);
    },
  };
}
