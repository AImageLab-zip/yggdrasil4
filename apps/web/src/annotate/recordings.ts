/**
 * Dictation recordings (WP-92): on a free-text task that keeps voices (`voice`
 * `transcript-and-audio`), each kept dictation's audio is a WAV file stored as an encrypted
 * derived asset the answer lists in `recordings`. Playing one decrypts it in memory and plays its
 * samples through Web Audio: no Blob, no object URL, no `<audio>` element (architecture §4.7).
 */
import type { QueryClient } from "@tanstack/react-query";
import type { ValueTextBody } from "@yggdrasil/specs";
import { assetLoader } from "../data/assets.ts";
import { fetchRow } from "../data/verify.ts";
import type { AssetParent } from "../upload/sealing.ts";
import { decodeWav, encodeWav, SAMPLE_RATE } from "./pcm.ts";
import { storeBytes } from "./references.ts";

export type VoiceRecording = NonNullable<ValueTextBody["recordings"]>[number];

/** Stores the samples of a kept dictation; returns what the answer lists. */
export async function storeRecording(
  queryClient: QueryClient,
  projectId: string,
  parent: AssetParent,
  chunks: readonly Int16Array[],
): Promise<VoiceRecording> {
  const wav = encodeWav(chunks);
  const samples = (wav.length - 44) / 2;
  const asset = await storeBytes(queryClient, projectId, parent, wav, "audio/wav");
  return {
    asset,
    mediaType: "audio/wav",
    size: wav.length,
    duration: Math.round((samples / SAMPLE_RATE) * 100) / 100,
  };
}

/** A recording's samples, decrypted in memory (the asset the answer names, nothing else). */
export async function readRecording(
  projectId: string,
  recording: VoiceRecording,
): Promise<{ rate: number; samples: Float32Array<ArrayBuffer> }> {
  const row = await fetchRow(projectId, "asset", recording.asset);
  return decodeWav(await assetLoader(projectId).read(row));
}

/** Plays one recording at a time through Web Audio. */
export class RecordingPlayer {
  private context: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private ended: (() => void) | null = null;

  /** Plays `samples`; `onEnd` runs when they end, or when another play or `stop` ends them. */
  play(samples: Float32Array<ArrayBuffer>, rate: number, onEnd: () => void): void {
    this.stop();
    const context = new AudioContext();
    const buffer = context.createBuffer(1, Math.max(1, samples.length), rate);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => {
      if (this.source === source) this.stop();
    };
    this.context = context;
    this.source = source;
    this.ended = onEnd;
    source.start();
  }

  stop(): void {
    const { context, source, ended } = this;
    this.context = null;
    this.source = null;
    this.ended = null;
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already ended.
      }
    }
    if (context) void context.close().catch(() => {});
    ended?.();
  }
}
