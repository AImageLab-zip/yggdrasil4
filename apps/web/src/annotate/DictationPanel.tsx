/**
 * Dictation on a free-text task (spec §6, §12): when a transcription processor is bound to
 * the task, the reader opens a session, holds "Hold to talk" (pointer, touch, or Space and Enter
 * on the focused button) and sees the text heard so far while speaking; releasing gives the final
 * text as a proposal they keep (appended to the answer, autosaved) or discard. Before anything is
 * recorded the panel says what the processor receives and whether the reader's voice is kept.
 * On a task that keeps voices, the answer's recordings are listed with playback.
 */
import { useQueryClient } from "@tanstack/react-query";
import type { Task, ValueTextBody, ValueTextConfig } from "@yggdrasil/specs";
import { Button, IconButton, Select, SelectItem, ToggleButton } from "@yggdrasil/ui";
import { Check, Mic, Play, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { defineMessage, defineMessages, FormattedMessage, useIntl } from "react-intl";
import { selectKey } from "../i18n/index.ts";
import type { AssetParent } from "../upload/sealing.ts";
import { useDictation } from "./dictation.ts";
import {
  RecordingPlayer,
  readRecording,
  storeRecording,
  type VoiceRecording,
} from "./recordings.ts";
import { refuseVisitor } from "./visitorTools.ts";

const messages = defineMessages({
  toggle: { id: "dictation.toggle", defaultMessage: "Dictate" },
  processor: { id: "dictation.processor", defaultMessage: "Processor" },
  talk: { id: "dictation.talk", defaultMessage: "Hold to talk" },
  talking: { id: "dictation.talking", defaultMessage: "Listening… release to finish." },
  stop: { id: "dictation.stop", defaultMessage: "End dictation" },
  starting: { id: "dictation.status.starting", defaultMessage: "Starting a session…" },
  waiting: {
    id: "dictation.status.waiting",
    defaultMessage: "Waiting for the processor to take the session…",
  },
  loading: { id: "dictation.status.loading", defaultMessage: "The processor is getting ready…" },
  ready: {
    id: "dictation.status.ready",
    defaultMessage: "Hold the button (or Space) while you speak; release to finish.",
  },
  finishing: { id: "dictation.finishing", defaultMessage: "Finishing the text…" },
  keep: { id: "dictation.keep", defaultMessage: "Keep" },
  discard: { id: "dictation.discard", defaultMessage: "Discard" },
  proposal: { id: "dictation.proposal", defaultMessage: "Heard" },
  keeping: { id: "dictation.keeping", defaultMessage: "Storing the recording…" },
  voiceKept: {
    id: "dictation.voice.kept",
    defaultMessage:
      "Your voice is sent to the processor, which receives no images. This task keeps each dictation you keep as an encrypted recording with your answer.",
  },
  voiceNotKept: {
    id: "dictation.voice.notKept",
    defaultMessage:
      "Your voice is sent to the processor, which receives no images and declares it keeps no audio. Only the text is kept.",
  },
  recordings: { id: "dictation.recordings", defaultMessage: "Recordings" },
  play: { id: "dictation.play", defaultMessage: "Play" },
  stopPlaying: { id: "dictation.stopPlaying", defaultMessage: "Stop" },
});
const endedMessage = defineMessage<{ key: string; reason: string }>({
  id: "dictation.status.ended",
  defaultMessage:
    "The session ended ({key, select, idle {idle} cancelled {cancelled} signedOut {signed out} processorLeft {the processor left} leaseLost {the processor stopped} notAuthentic {a message did not verify} other {{reason}}}).",
});
const errorMessage = defineMessage<{ key: string; message: string }>({
  id: "dictation.error",
  defaultMessage:
    "{key, select, micDenied {The browser was not allowed to use the microphone.} micAbsent {No microphone was found.} micUnsupported {This browser cannot record audio.} micFailed {The microphone could not be opened.} other {The processor could not answer: {message}}}",
});
const keepFailedMessage = defineMessage<{ reason: string }>({
  id: "dictation.keepFailed",
  defaultMessage: "The recording was not stored ({reason}). Try Keep again.",
});
const playFailedMessage = defineMessage<{ reason: string }>({
  id: "dictation.playFailed",
  defaultMessage: "The recording could not be played ({reason}).",
});
const secondsMessage = defineMessage<{ seconds: number }>({
  id: "dictation.seconds",
  defaultMessage: "{seconds, number, ::precision-integer} s",
});
const recordingMessage = defineMessage<{ n: number; seconds: number }>({
  id: "dictation.recording",
  defaultMessage: "Recording {n, number} ({seconds, number, ::.#} s)",
});

export interface DictationPanelProps {
  task: Task;
  /** The reader's answer. */
  value: ValueTextBody | undefined;
  onChange: (value: ValueTextBody) => void;
  /** The reader may change the answer now. */
  canWrite: boolean;
  projectId: string;
  /** Where a recording is filed (the section's target); none: recordings cannot be kept. */
  parent: AssetParent | undefined;
}

/**
 * "Hold to talk": pressed with a pointer, a touch, or Space or Enter. The press ends when that
 * pointer or key is released anywhere on the page, or the window loses focus, so moving off the
 * button while speaking does not cut the utterance.
 */
function TalkButton({
  talking,
  disabled,
  onPress,
  onRelease,
  label,
}: {
  talking: boolean;
  disabled: boolean;
  onPress: () => void;
  onRelease: () => void;
  label: string;
}) {
  const release = useRef(onRelease);
  release.current = onRelease;
  const detach = useRef<(() => void) | null>(null);
  useEffect(() => () => detach.current?.(), []);
  const start = () => {
    detach.current?.();
    const end = () => {
      detach.current?.();
      release.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === " " || event.key === "Enter") end();
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", end);
    detach.current = () => {
      detach.current = null;
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", end);
    };
    onPress();
  };
  return (
    <Button
      variant={talking ? "danger" : "secondary"}
      isDisabled={disabled}
      onPressStart={start}
      data-guide="dictation-talk"
      data-talking={talking || undefined}
    >
      <Mic aria-hidden />
      {label}
    </Button>
  );
}

export function DictationPanel({
  task,
  value,
  onChange,
  canWrite,
  projectId,
  parent,
}: DictationPanelProps) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const config = (task.config ?? {}) as ValueTextConfig;
  const keepAudio = config.voice === "transcript-and-audio" && parent !== undefined;
  const dictation = useDictation(task.id, keepAudio);
  const [keeping, setKeeping] = useState(false);
  const [keepError, setKeepError] = useState<string | null>(null);
  const latest = useRef(value);
  latest.current = value;

  const { processors, status, proposal, refused } = dictation;
  const on = dictation.processorId !== null;
  const recordings = value?.recordings ?? [];
  if (((processors.length === 0 && !refused) || !canWrite) && recordings.length === 0) return null;
  const first = processors[0];

  let line: string | null = null;
  if (on && status) {
    if (status.kind === "starting") line = intl.formatMessage(messages.starting);
    else if (status.kind === "waiting") line = intl.formatMessage(messages.waiting);
    else if (status.kind === "loading") line = intl.formatMessage(messages.loading);
    else if (status.kind === "ended")
      line = intl.formatMessage(endedMessage, {
        key: selectKey(status.reason),
        reason: status.reason,
      });
    else if (dictation.talking) line = intl.formatMessage(messages.talking);
    else if (dictation.finishing) line = intl.formatMessage(messages.finishing);
    else line = intl.formatMessage(messages.ready);
  }

  const keep = async () => {
    if (!proposal) return;
    setKeepError(null);
    let kept: VoiceRecording | undefined;
    if (keepAudio && parent && proposal.samples && proposal.samples.length > 0) {
      setKeeping(true);
      try {
        kept = await storeRecording(queryClient, projectId, parent, proposal.samples);
      } catch (error) {
        setKeeping(false);
        setKeepError(error instanceof Error ? error.message : String(error));
        return;
      }
      setKeeping(false);
    }
    const current = latest.current;
    const before = current?.text ?? "";
    const text =
      before === "" ? proposal.text : `${before}${config.multiline ? "\n" : " "}${proposal.text}`;
    const listed = [...(current?.recordings ?? []), ...(kept ? [kept] : [])];
    const [one, ...more] = listed;
    onChange({ ...current, text, ...(one && { recordings: [one, ...more] }) });
    dictation.discard();
  };

  return (
    <div
      className="flex flex-col gap-2 rounded-control border border-line p-2"
      data-guide="dictation"
    >
      {canWrite && refused && (
        <ToggleButton
          isSelected={false}
          onChange={() => refuseVisitor(intl)}
          className="gap-1.5 self-start px-2 text-xs"
          data-guide="dictation-toggle"
        >
          <Mic aria-hidden />
          <FormattedMessage {...messages.toggle} />
        </ToggleButton>
      )}
      {canWrite && processors.length > 0 && first && (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <ToggleButton
              isSelected={on && status?.kind !== "ended"}
              onChange={(selected) => {
                if (selected) dictation.start(dictation.processorId ?? first.processor.id);
                else dictation.stop();
              }}
              className="gap-1.5 px-2 text-xs"
              data-guide="dictation-toggle"
            >
              <Mic aria-hidden />
              <FormattedMessage {...messages.toggle} />
            </ToggleButton>
            {processors.length > 1 && !on && (
              <Select
                label={intl.formatMessage(messages.processor)}
                value={first.processor.id}
                onChange={(id) => dictation.start(String(id))}
                className="min-w-40"
              >
                {processors.map((p) => (
                  <SelectItem key={p.processor.id} id={p.processor.id}>
                    {p.descriptor.name}
                  </SelectItem>
                ))}
              </Select>
            )}
            {on && status?.kind === "ready" && (
              <TalkButton
                talking={dictation.talking}
                disabled={dictation.finishing || proposal !== null || keeping}
                onPress={dictation.press}
                onRelease={dictation.release}
                label={intl.formatMessage(messages.talk)}
              />
            )}
            {on && (
              <Button variant="ghost" onPress={dictation.stop} data-guide="dictation-stop">
                <FormattedMessage {...messages.stop} />
              </Button>
            )}
          </div>
          <p className="text-xs text-fg-muted" data-guide="dictation-voice" data-kept={keepAudio}>
            <FormattedMessage {...(keepAudio ? messages.voiceKept : messages.voiceNotKept)} />
          </p>
          {on && line && (
            <p
              role="status"
              className="text-xs"
              data-guide="dictation-status"
              data-status={status?.kind}
            >
              {line}
            </p>
          )}
          {on && (dictation.talking || dictation.finishing || dictation.partial) && (
            <p
              aria-live="polite"
              className="min-h-5 text-sm italic text-fg-muted"
              data-guide="dictation-partial"
            >
              {dictation.partial}
              {dictation.talking && (
                <span className="ms-2 not-italic tabular-nums" data-guide="dictation-seconds">
                  {intl.formatMessage(secondsMessage, { seconds: dictation.seconds })}
                </span>
              )}
            </p>
          )}
          {dictation.error && (
            <p role="alert" className="text-xs text-error-fg" data-guide="dictation-error">
              {intl.formatMessage(errorMessage, {
                key: selectKey(dictation.error),
                message: dictation.error,
              })}
            </p>
          )}
          {proposal && (
            <div className="flex flex-col gap-2" data-guide="dictation-proposal">
              <p className="text-sm">
                <span className="me-1 text-xs text-fg-muted">
                  <FormattedMessage {...messages.proposal} />
                </span>
                {proposal.text}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  onPress={() => void keep()}
                  isDisabled={keeping}
                  data-guide="dictation-keep"
                >
                  <Check aria-hidden />
                  <FormattedMessage {...messages.keep} />
                </Button>
                <Button
                  onPress={() => {
                    setKeepError(null);
                    dictation.discard();
                  }}
                  isDisabled={keeping}
                  data-guide="dictation-discard"
                >
                  <X aria-hidden />
                  <FormattedMessage {...messages.discard} />
                </Button>
                {keeping && (
                  <span role="status" className="text-xs text-fg-muted">
                    <FormattedMessage {...messages.keeping} />
                  </span>
                )}
              </div>
              {keepError && (
                <p role="alert" className="text-xs text-error-fg" data-guide="dictation-keep-error">
                  {intl.formatMessage(keepFailedMessage, { reason: keepError })}
                </p>
              )}
            </div>
          )}
        </>
      )}
      {recordings.length > 0 && <Recordings projectId={projectId} recordings={recordings} />}
    </div>
  );
}

/** The answer's recordings, each played back in memory. */
function Recordings({
  projectId,
  recordings,
}: {
  projectId: string;
  recordings: readonly VoiceRecording[];
}) {
  const intl = useIntl();
  const player = useRef<RecordingPlayer | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => () => player.current?.stop(), []);

  const toggle = async (recording: VoiceRecording) => {
    player.current ??= new RecordingPlayer();
    if (playing === recording.asset) {
      player.current.stop();
      return;
    }
    setFailed(null);
    setLoading(recording.asset);
    try {
      const { rate, samples } = await readRecording(projectId, recording);
      setLoading(null);
      setPlaying(recording.asset);
      player.current.play(samples, rate, () =>
        setPlaying((current) => (current === recording.asset ? null : current)),
      );
    } catch (error) {
      setLoading(null);
      setFailed(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="flex flex-col gap-1" data-guide="dictation-recordings">
      <span className="text-xs text-fg-muted">
        <FormattedMessage {...messages.recordings} />
      </span>
      <ul className="flex flex-col gap-1">
        {recordings.map((recording, index) => {
          const active = playing === recording.asset;
          const name = intl.formatMessage(recordingMessage, {
            n: index + 1,
            seconds: recording.duration,
          });
          return (
            <li
              key={recording.asset}
              className="flex items-center gap-2 text-sm"
              data-guide="dictation-recording"
              data-playing={active || undefined}
            >
              <IconButton
                icon={active ? Square : Play}
                label={`${intl.formatMessage(active ? messages.stopPlaying : messages.play)}: ${name}`}
                noTooltip
                onPress={() => void toggle(recording)}
                isDisabled={loading !== null}
                data-guide="dictation-play"
              />
              {name}
            </li>
          );
        })}
      </ul>
      {failed && (
        <p role="alert" className="text-xs text-error-fg">
          {intl.formatMessage(playFailedMessage, { reason: failed })}
        </p>
      )}
    </div>
  );
}
