/**
 * Dictation (spec §6, §12): readers speak a free-text answer. On a free-text task bound to
 * an interactive processor of mode `transcribe`, one button does it all: the first press opens
 * the microphone and, if none is open, a session (a job of that processor: no keys granted, since
 * it reads nothing of the project; its statement signed) at the same time; what is said while the
 * session starts is held and sent once it is ready (`dictationTake.ts`). The audio goes to the
 * processor as it is captured, sealed under the session key, and the text heard so far comes
 * back into the answer's box while the reader speaks. The second press stops the microphone;
 * each utterance's final text goes into the answer (which autosaves, and undoes, like any change).
 * Long takes are cut into utterances the protocol accepts without the reader noticing.
 *
 * Audio lives only in page memory. On a task that keeps transcripts only (the default), samples
 * are sent and dropped; on one whose `voice` is `transcript-and-audio`, each utterance's samples
 * are held until its text goes into the answer, and are stored encrypted with it
 * (`recordings.ts`). The session stays open between takes, and ends when the reader leaves the
 * series or the workspace, dictates on another task, locks or signs out, and after the server's
 * idle time.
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
import { DictationTake, type FinishedUtterance, type TakeMessage } from "./dictationTake.ts";
import { Microphone, MicrophoneError } from "./microphone.ts";
import { pcmBytes } from "./pcm.ts";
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

/** The microphone's level, read by the sound wave as often as it draws. */
export class LevelMeter {
  private value = 0;
  private readonly listeners = new Set<() => void>();

  get(): number {
    return this.value;
  }

  set(level: number): void {
    this.value = level;
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export interface Dictation {
  /** The transcription processors bound to the task (none: no dictation). */
  readonly processors: readonly AssistProcessor[];
  /** A visitor's dictation: shown, and refused when used (`visitorTools.ts`). */
  readonly refused: boolean;
  /** The processor the next take uses (the reader's choice, else the first). */
  readonly processorId: string | null;
  choose(processorId: string): void;
  /** The session's status, while one is open. */
  readonly status: SessionStatus | null;
  /** The microphone is open: Dictate is pressed. */
  readonly listening: boolean;
  /** The reader stopped; the last final text has not come yet. */
  readonly finishing: boolean;
  /** Seconds captured in the take. */
  readonly seconds: number;
  /** What the processor heard so far, not final yet. */
  readonly partial: string;
  /** Some text of the take is in the answer already: the partial text continues it. */
  readonly continues: boolean;
  /** The processor's message, a microphone problem (`mic-denied`, …) or `ended:<reason>`. */
  readonly error: string | null;
  readonly level: LevelMeter;
  /** Starts listening, or stops. */
  toggle(): void;
}

/**
 * The dictation of one free-text task. `keepAudio`: the task keeps voices, so each utterance's
 * samples come with its text. `onText` puts each final text into the answer, in order.
 */
export function useDictation(
  taskId: string,
  keepAudio: boolean,
  onText: (finished: FinishedUtterance) => void,
): Dictation {
  const host = useContext(DictationContext);
  const queryClient = useQueryClient();
  const processors = host?.processorsFor(taskId) ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const [listening, setListening] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [partial, setPartial] = useState("");
  const [continues, setContinues] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [level] = useState(() => new LevelMeter());

  const session = useRef<InteractiveSession | null>(null);
  const sessionProcessor = useRef<string | null>(null);
  const release = useRef<(() => void) | null>(null);
  const microphone = useRef<Promise<Microphone | null> | null>(null);
  const take = useRef<DictationTake | null>(null);
  /** The session's next utterance number. */
  const nextUtterance = useRef(1);
  const keep = useRef(keepAudio);
  keep.current = keepAudio;
  const insert = useRef(onText);
  insert.current = onText;

  const send = (messages: readonly TakeMessage[]) => {
    for (const message of messages) {
      void session.current?.send(
        message.type === "audio"
          ? {
              header: { type: "audio", utterance: message.utterance, chunk: message.chunk },
              body: pcmBytes(message.samples),
            }
          : { header: { type: "end", utterance: message.utterance }, body: new Uint8Array() },
      );
    }
  };

  const closeMicrophone = async (): Promise<void> => {
    const opening = microphone.current;
    microphone.current = null;
    level.set(0);
    const mic = await opening;
    await mic?.close();
  };

  /** Ends the take without its remaining text (an error, the session gone): the box as it was. */
  const abandon = (reason: string | null) => {
    void closeMicrophone();
    if (take.current) nextUtterance.current = take.current.nextUtterance;
    take.current = null;
    setListening(false);
    setFinishing(false);
    setPartial("");
    if (reason !== null) setError(reason);
  };

  /** Ends the session (and any take): leaving the series, another task's dictation, a lock. */
  const close = () => {
    abandon(null);
    session.current?.close();
    session.current = null;
    sessionProcessor.current = null;
    release.current?.();
    release.current = null;
    nextUtterance.current = 1;
    setStatus(null);
    setSeconds(0);
    setError(null);
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  // The session ends with the panel, another series, and before the keys lock.
  useEffect(() => () => closeRef.current(), []);
  const seriesId = host?.seriesId;
  useEffect(() => {
    closeRef.current();
  }, [seriesId]);
  useEffect(
    () =>
      beforeLock(async () => {
        closeRef.current();
      }),
    [],
  );

  /** A take's texts that can go into the answer; the take ends once the last one has. */
  const hand = (current: DictationTake, finished: readonly FinishedUtterance[]) => {
    for (const one of finished) insert.current(one);
    setPartial(current.partial);
    setContinues(current.opened);
    if (current.done && take.current === current) {
      nextUtterance.current = current.nextUtterance;
      take.current = null;
      setFinishing(false);
    }
  };

  const onMessage = (message: SessionMessage) => {
    const current = take.current;
    const { header } = message;
    const about = typeof header.utterance === "number" ? header.utterance : null;
    if (!current || (about !== null && !current.owns(about))) return;
    if (header.type === "partial" && about !== null && typeof header.text === "string") {
      current.heard(about, header.text);
      setPartial(current.partial);
    } else if (header.type === "final" && about !== null) {
      hand(current, current.finish(about, typeof header.text === "string" ? header.text : ""));
    } else if (header.type === "error") {
      abandon(typeof header.message === "string" ? header.message : "error");
    }
  };

  const openSession = (id: string): boolean => {
    const choice = processors.find((p) => p.processor.id === id);
    if (!choice || !host?.seriesId) return false;
    const opened = new InteractiveSession(
      queryClient,
      host.projectId,
      choice.processor,
      { kind: "series", id: host.seriesId },
      {
        status: (next) => {
          if (session.current !== opened) return;
          setStatus(next);
          if (next.kind === "ready" && take.current) send(take.current.setReady());
          if (next.kind === "ended") {
            const listened = take.current !== null;
            session.current = null;
            sessionProcessor.current = null;
            nextUtterance.current = 1;
            if (listened) abandon(`ended:${next.reason}`);
          }
        },
        message: (message) => {
          if (session.current === opened) onMessage(message);
        },
      },
    );
    session.current = opened;
    sessionProcessor.current = id;
    release.current?.();
    release.current = host.claim(() => closeRef.current());
    nextUtterance.current = 1;
    setStatus(opened.status);
    opened.start({}).catch(() => {});
    return true;
  };

  const start = () => {
    const id = chosen ?? processors[0]?.processor.id;
    if (!id || !host?.seriesId) return;
    setError(null);
    // Another processor chosen, or none open: a session, opened with the microphone.
    if (!session.current || sessionProcessor.current !== id) {
      session.current?.close();
      session.current = null;
      if (!openSession(id)) return;
    }
    const current = new DictationTake({
      utterance: nextUtterance.current,
      keepAudio: keep.current,
    });
    take.current = current;
    if (session.current?.status.kind === "ready") send(current.setReady());
    setListening(true);
    setFinishing(false);
    setPartial("");
    setContinues(false);
    setSeconds(0);
    const opening = Microphone.open({
      onChunk: (samples) => {
        if (take.current !== current) return;
        send(current.capture(samples));
        setSeconds(current.seconds);
      },
      onLevel: (value) => level.set(value),
    }).catch((failure: unknown) => {
      const code = failure instanceof MicrophoneError ? failure.code : "failed";
      if (microphone.current === opening) microphone.current = null;
      if (take.current === current) abandon(`mic-${code}`);
      return null;
    });
    microphone.current = opening;
  };

  const stop = () => {
    const current = take.current;
    if (!current) return;
    setListening(false);
    setFinishing(true);
    // What the microphone still holds goes first; then the utterance ends.
    void closeMicrophone().then(() => {
      if (take.current !== current) return;
      send(current.stop());
      hand(current, []);
    });
  };

  return {
    refused: host?.refuses(taskId) ?? false,
    processors,
    processorId: chosen ?? processors[0]?.processor.id ?? null,
    choose: setChosen,
    status,
    listening,
    finishing,
    seconds,
    partial,
    continues,
    error,
    level,
    toggle: () => {
      if (take.current && !finishing && listening) stop();
      else if (!take.current) start();
    },
  };
}
