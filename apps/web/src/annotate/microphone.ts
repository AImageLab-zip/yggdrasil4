/**
 * The microphone while the reader dictates: opened by the first press of Dictate, closed by the
 * second, so the browser shows it in use only then. Its audio goes through the capture worklet
 * (`capture.worklet.ts`), which hands 16 kHz, 16-bit PCM chunks to `onChunk`.
 */
import workletUrl from "./capture.worklet.ts?worker&url";

export interface MicrophoneOptions {
  /** A quarter of a second of samples (the last chunk may be shorter). */
  readonly onChunk: (samples: Int16Array) => void;
  /** The input's level (RMS, 0 to 1), about twenty times a second. */
  readonly onLevel?: (level: number) => void;
}

/** Why the microphone did not open: refused, absent, or not available in this browser. */
export class MicrophoneError extends Error {
  constructor(readonly code: "denied" | "absent" | "unsupported" | "failed") {
    super(code);
  }
}

export class Microphone {
  private constructor(
    private readonly stream: MediaStream,
    private readonly context: AudioContext,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly node: AudioWorkletNode,
  ) {}

  static async open({ onChunk, onLevel }: MicrophoneOptions): Promise<Microphone> {
    const media = globalThis.navigator?.mediaDevices;
    if (!media?.getUserMedia || typeof AudioWorkletNode === "undefined") {
      throw new MicrophoneError("unsupported");
    }
    let stream: MediaStream;
    try {
      stream = await media.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      throw new MicrophoneError(
        name === "NotAllowedError" || name === "SecurityError"
          ? "denied"
          : name === "NotFoundError" || name === "OverconstrainedError"
            ? "absent"
            : "failed",
      );
    }
    const context = new AudioContext();
    try {
      await context.audioWorklet.addModule(workletUrl);
      const source = context.createMediaStreamSource(stream);
      // No outputs: the worklet is the end of the graph, nothing is played back.
      const node = new AudioWorkletNode(context, "ygg-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
        channelCountMode: "explicit",
      });
      node.port.onmessage = (event: MessageEvent<unknown>) => {
        const { data } = event;
        if (data instanceof Int16Array) onChunk(data);
        else if (typeof (data as { level?: unknown } | null)?.level === "number") {
          onLevel?.((data as { level: number }).level);
        }
      };
      source.connect(node);
      if (context.state === "suspended") await context.resume();
      return new Microphone(stream, context, source, node);
    } catch {
      for (const track of stream.getTracks()) track.stop();
      void context.close();
      throw new MicrophoneError("failed");
    }
  }

  /** Stops listening: what the worklet still holds is delivered first (within a second). */
  async close(): Promise<void> {
    for (const track of this.stream.getTracks()) track.stop();
    const flushed = new Promise<void>((resolve) => {
      const previous = this.node.port.onmessage;
      const timer = setTimeout(resolve, 1000);
      this.node.port.onmessage = (event: MessageEvent<unknown>) => {
        if (event.data === "flushed") {
          clearTimeout(timer);
          resolve();
        } else {
          previous?.call(this.node.port, event);
        }
      };
    });
    this.node.port.postMessage("flush");
    await flushed;
    this.node.port.onmessage = null;
    this.source.disconnect();
    this.node.disconnect();
    await this.context.close().catch(() => {});
  }
}
