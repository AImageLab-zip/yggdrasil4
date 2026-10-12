/**
 * Video frames decoded from memory with WebCodecs (WP-87, `docs/architecture.md` §24). A `<video>`
 * element needs a URL, which plaintext may never become (§4.7), so the player reads the
 * container's index (`@yggdrasil/deid/video`: MP4 sample tables, WebM blocks) through the host's
 * ranged reader, feeds the coded samples to a `VideoDecoder` and reads each frame's pixels from an
 * OffscreenCanvas. Frames are numbered in presentation order from 0; a frame is reached by decoding
 * from the key frame before it, and playback continues the same decoder.
 */
import { type VideoTrack, videoTrack } from "@yggdrasil/deid/video";
import type { DecodedImage } from "./decode.ts";

/** Where a video's plaintext comes from: its container and a ranged reader. */
export interface VideoSource {
  readonly format: "mp4" | "webm";
  /** Plaintext bytes. */
  readonly size: number;
  readonly read: (start: number, end: number) => Promise<Uint8Array>;
}

/** Why a video cannot be shown. */
export class VideoError extends Error {
  constructor(
    readonly code: "no-webcodecs" | "codec" | "decode",
    message: string,
  ) {
    super(message);
    this.name = "VideoError";
  }
}

/**
 * The decoder configuration of a track, once this browser says it decodes it; fails with a
 * {@link VideoError} otherwise (no WebCodecs, or not this codec).
 */
export async function decoderConfig(track: VideoTrack): Promise<VideoDecoderConfig> {
  if (typeof VideoDecoder === "undefined") {
    throw new VideoError("no-webcodecs", "this browser has no WebCodecs video decoder");
  }
  const config: VideoDecoderConfig = {
    codec: track.codec,
    codedWidth: track.width,
    codedHeight: track.height,
    optimizeForLatency: true,
    ...(track.description && { description: track.description as Uint8Array<ArrayBuffer> }),
  };
  const support = await VideoDecoder.isConfigSupported(config).catch(() => undefined);
  if (!support?.supported) {
    throw new VideoError("codec", `this browser does not decode ${track.codec}`);
  }
  return config;
}

/** Samples fed past the one wanted before the decoder is asked to flush (B-frame reordering). */
const LOOKAHEAD = 16;
/** How long the decoder may hold the wanted frame once the lookahead is fed. */
const OUTPUT_WAIT_MS = 250;
/** Decoded frames kept for the next requests (playback goes forward), by bytes. */
const READY_BYTES = 96 * 1024 * 1024;

type Waiter = { resolve: (image: DecodedImage) => void; reject: (error: unknown) => void };

/**
 * One video's decoder. Requests are served one at a time, in order; frames decoded on the way
 * (those after the one wanted) are kept for the next requests up to {@link READY_BYTES}.
 */
export class VideoFrames {
  readonly track: Promise<VideoTrack>;
  private decoder: VideoDecoder | undefined;
  /** The next sample to feed, in decode order. */
  private next = 0;
  /** After a flush the decoder needs a key frame. */
  private needsKey = true;
  /** Frames output since the decoder was last reset. */
  private emitted = new Set<number>();
  /** Samples fed since the decoder was last reset. */
  private fed = new Set<number>();
  private ready = new Map<number, DecodedImage>();
  private readyBytes = 0;
  private waiters = new Map<number, Waiter[]>();
  private queue: Promise<unknown> = Promise.resolve();
  private failure: unknown;
  private closed = false;
  private canvas: OffscreenCanvas | undefined;

  constructor(private readonly source: VideoSource) {
    this.track = videoTrack(source.format, source);
    this.track.catch(() => undefined);
  }

  /** Frame `frame` (presentation order, from 0) as RGB pixels. */
  frame(frame: number): Promise<DecodedImage> {
    const run = this.queue.then(() => this.decode(frame));
    this.queue = run.catch(() => undefined);
    return run;
  }

  close(): void {
    this.closed = true;
    this.reset();
    this.ready.clear();
    this.readyBytes = 0;
  }

  private async decode(frame: number): Promise<DecodedImage> {
    if (this.closed) throw new VideoError("decode", "the video was closed");
    const track = await this.track;
    const kept = this.take(frame);
    if (kept) return kept;
    const target = track.decodeIndex[frame];
    if (target === undefined) throw new VideoError("decode", `no frame ${frame}`);
    let key = target;
    while (key > 0 && !track.samples[key]?.key) key--;

    const restart =
      this.decoder?.state !== "configured" ||
      this.needsKey ||
      // Output already and no longer kept, or behind what was fed and never fed itself.
      this.emitted.has(frame) ||
      (target < this.next && !this.fed.has(target));
    if (restart) {
      await this.start(track);
      this.next = key;
    } else if (key > this.next) this.next = key; // Far ahead: on from its key frame.

    const wanted = new Promise<DecodedImage>((resolve, reject) => {
      const list = this.waiters.get(frame) ?? [];
      list.push({ resolve, reject });
      this.waiters.set(frame, list);
    });
    let done = false;
    wanted.then(
      () => {
        done = true;
      },
      () => undefined,
    );
    const last = Math.min(track.samples.length - 1, target + LOOKAHEAD);
    while (this.next <= last && !done) {
      if (this.failure) throw this.failure;
      await this.feed(track, this.next++);
    }
    const timer = new Promise<undefined>((resolve) =>
      setTimeout(() => resolve(undefined), OUTPUT_WAIT_MS),
    );
    const early = await Promise.race([wanted, timer]);
    if (early) return early;
    // The decoder holds it back (the end of the stream, or deep reordering): flush.
    const decoder = this.decoder;
    if (decoder && decoder.state === "configured") {
      this.needsKey = true;
      await decoder.flush().catch(() => undefined);
    }
    if (this.failure) throw this.failure;
    const flushed = await Promise.race([
      wanted,
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), OUTPUT_WAIT_MS)),
    ]);
    if (!flushed) throw new VideoError("decode", `frame ${frame} was not decoded`);
    return flushed;
  }

  /** A kept frame, removed from the kept ones. */
  private take(frame: number): DecodedImage | undefined {
    const image = this.ready.get(frame);
    if (!image) return undefined;
    this.ready.delete(frame);
    this.readyBytes -= image.pixels.byteLength;
    return image;
  }

  private async start(track: VideoTrack): Promise<void> {
    this.reset();
    const config = await decoderConfig(track);
    this.failure = undefined;
    const decoder = new VideoDecoder({
      output: (frame) => this.output(track, frame),
      error: (error) => {
        this.failure = new VideoError("decode", error.message);
        for (const list of this.waiters.values()) for (const waiter of list) waiter.reject(error);
        this.waiters.clear();
        this.needsKey = true;
      },
    });
    decoder.configure(config);
    this.decoder = decoder;
    this.needsKey = false;
    this.emitted.clear();
    this.fed.clear();
  }

  private reset(): void {
    const decoder = this.decoder;
    this.decoder = undefined;
    if (decoder && decoder.state !== "closed") decoder.close();
    this.needsKey = true;
    this.emitted.clear();
    this.fed.clear();
  }

  private async feed(track: VideoTrack, index: number): Promise<void> {
    const sample = track.samples[index];
    const decoder = this.decoder;
    if (!sample || !decoder) return;
    const data = await this.source.read(sample.offset, sample.offset + sample.size);
    if (decoder.state !== "configured") return;
    this.fed.add(index);
    decoder.decode(
      new EncodedVideoChunk({
        type: sample.key ? "key" : "delta",
        // The frame number stands for the timestamp, so each output names its frame.
        timestamp: sample.frame,
        data,
      }),
    );
    if (decoder.decodeQueueSize > 8) {
      await new Promise<void>((resolve) =>
        decoder.addEventListener("dequeue", () => resolve(), { once: true }),
      );
    }
  }

  private output(track: VideoTrack, videoFrame: VideoFrame): void {
    const frame = Math.round(videoFrame.timestamp);
    let image: DecodedImage;
    try {
      image = this.pixels(track, videoFrame);
    } catch (error) {
      for (const waiter of this.waiters.get(frame) ?? []) waiter.reject(error);
      this.waiters.delete(frame);
      return;
    } finally {
      videoFrame.close();
    }
    this.emitted.add(frame);
    const waiting = this.waiters.get(frame);
    if (waiting) {
      this.waiters.delete(frame);
      for (const waiter of waiting) waiter.resolve(image);
      return;
    }
    this.keep(frame, image);
  }

  /** Keeps a frame for a later request; the oldest kept frames go first. */
  private keep(frame: number, image: DecodedImage): void {
    this.ready.set(frame, image);
    this.readyBytes += image.pixels.byteLength;
    for (const [old, kept] of this.ready) {
      if (this.readyBytes <= READY_BYTES) break;
      this.ready.delete(old);
      this.readyBytes -= kept.pixels.byteLength;
    }
  }

  /** The frame's pixels at the track's size, as RGB. */
  private pixels(track: VideoTrack, frame: VideoFrame): DecodedImage {
    const { width, height } = track;
    if (!this.canvas || this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas = new OffscreenCanvas(width, height);
    }
    const context = this.canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new VideoError("decode", "no 2D context to read a video frame");
    context.drawImage(frame, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    const count = width * height;
    const pixels = new Uint8Array(count * 3);
    for (let i = 0, j = 0; i < count; i++, j += 4) {
      pixels[3 * i] = data[j] ?? 0;
      pixels[3 * i + 1] = data[j + 1] ?? 0;
      pixels[3 * i + 2] = data[j + 2] ?? 0;
    }
    return { width, height, pixels, samples: 3 };
  }
}
