import { describe, expect, it } from "vitest";
import { clock, DictationTake, joinText, quiet, type TakeMessage } from "./dictationTake.ts";
import { CHUNK_SAMPLES, MAX_UTTERANCE_SECONDS, SAMPLE_RATE } from "./pcm.ts";

/** A quarter of a second of a tone (`loud`) or of silence. */
const chunk = (loud = true) => {
  const samples = new Int16Array(CHUNK_SAMPLES);
  if (loud) for (let i = 0; i < samples.length; i++) samples[i] = i % 2 ? 8000 : -8000;
  return samples;
};
const kinds = (messages: TakeMessage[]) =>
  messages.map((m) =>
    m.type === "audio" ? `audio ${m.utterance}.${m.chunk}` : `end ${m.utterance}`,
  );

describe("a dictation take", () => {
  it("holds what is said before the session is ready, and sends it in order once it is", () => {
    const take = new DictationTake({ utterance: 1, keepAudio: false });
    expect(take.capture(chunk())).toEqual([]);
    expect(take.capture(chunk())).toEqual([]);
    expect(kinds(take.setReady())).toEqual(["audio 1.0", "audio 1.1"]);
    expect(kinds(take.capture(chunk()))).toEqual(["audio 1.2"]);
    expect(take.seconds).toBeCloseTo(0.75);
  });

  it("stopped before the session is ready, ends the utterance once it is", () => {
    const take = new DictationTake({ utterance: 3, keepAudio: false });
    take.capture(chunk());
    expect(take.stop()).toEqual([]);
    expect(take.capture(chunk())).toEqual([]);
    expect(kinds(take.setReady())).toEqual(["audio 3.0", "end 3"]);
    expect(take.done).toBe(false);
    take.heard(3, "Hypodense");
    expect(take.partial).toBe("Hypodense");
    expect(take.finish(3, " Hypodense lesion. ")).toMatchObject([
      { utterance: 3, text: "Hypodense lesion.", samples: null, first: true },
    ]);
    expect(take.partial).toBe("");
    expect(take.done).toBe(true);
    expect(take.nextUtterance).toBe(4);
  });

  it("stopped with nothing captured is done at once, with no text", () => {
    const take = new DictationTake({ utterance: 1, keepAudio: false });
    take.setReady();
    expect(take.stop()).toEqual([]);
    expect(take.done).toBe(true);
  });

  it("rolls a long utterance over at a pause, or at the limit, and keeps counting", () => {
    const take = new DictationTake({ utterance: 1, keepAudio: true, rollAfter: 1, rollBy: 2 });
    take.setReady();
    // One second of speech: past `rollAfter`, a loud chunk does not end it…
    for (let i = 0; i < 4; i++) take.capture(chunk());
    expect(kinds(take.capture(chunk()))).toEqual(["audio 1.4"]);
    // …a pause does.
    expect(kinds(take.capture(chunk(false)))).toEqual(["end 1", "audio 2.0"]);
    // Without a pause, at `rollBy` whatever is said.
    for (let i = 0; i < 7; i++) take.capture(chunk());
    expect(kinds(take.capture(chunk()))).toEqual(["end 2", "audio 3.0"]);
    expect(take.seconds).toBeCloseTo(14 * 0.25);
    // Texts come out in order: the second waits for the first.
    take.heard(2, "second so far");
    take.heard(3, "third");
    expect(take.partial).toBe("second so far third");
    expect(take.finish(2, "Second.")).toEqual([]);
    const first = take.finish(1, "First.");
    expect(first.map(({ text, first: opens }) => [text, opens])).toEqual([
      ["First.", true],
      ["Second.", false],
    ]);
    expect(first[0]?.samples?.length).toBe(5);
    expect(first[0]?.seconds).toBeCloseTo(1.25);
    expect(take.partial).toBe("third");
    expect(take.opened).toBe(true);
    take.stop();
    expect(take.finish(3, "Third.").map(({ text }) => text)).toEqual(["Third."]);
    expect(take.done).toBe(true);
  });

  it("never lets an utterance pass the protocol's limit", () => {
    const take = new DictationTake({
      utterance: 1,
      keepAudio: false,
      rollAfter: MAX_UTTERANCE_SECONDS + 10,
      rollBy: MAX_UTTERANCE_SECONDS + 10,
    });
    take.setReady();
    const limit = (MAX_UTTERANCE_SECONDS * SAMPLE_RATE) / CHUNK_SAMPLES;
    const sent = [];
    for (let i = 0; i <= limit; i++) sent.push(...kinds(take.capture(chunk())));
    expect(sent.at(-2)).toBe("end 1");
    expect(sent.at(-1)).toBe("audio 2.0");
  });

  it("an empty final adds nothing, and the next text still opens the take", () => {
    const take = new DictationTake({ utterance: 1, keepAudio: false, rollAfter: 0.25, rollBy: 1 });
    take.setReady();
    take.capture(chunk());
    take.capture(chunk(false));
    expect(take.finish(1, "  ")).toEqual([]);
    expect(take.finish(2, "Words.")).toMatchObject([{ text: "Words.", first: true }]);
    expect(take.finish(2, "Again.")).toEqual([]);
    expect(take.owns(2)).toBe(true);
    expect(take.owns(5)).toBe(false);
  });
});

describe("dictation helpers", () => {
  it("joins dictated text to the answer", () => {
    expect(joinText("", "Lesion.", "\n")).toBe("Lesion.");
    expect(joinText("Liver normal.", "Lesion.", "\n")).toBe("Liver normal.\nLesion.");
    expect(joinText("Liver normal.", "Lesion.", " ")).toBe("Liver normal. Lesion.");
    expect(joinText("Liver normal. ", "Lesion.", "\n")).toBe("Liver normal. Lesion.");
    expect(joinText("Liver normal.", "", "\n")).toBe("Liver normal.");
  });

  it("tells a pause from speech", () => {
    expect(quiet(chunk(false))).toBe(true);
    expect(quiet(chunk())).toBe(false);
    expect(quiet(new Int16Array(0))).toBe(true);
  });

  it("writes the take's time as a clock", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(9.8)).toBe("0:09");
    expect(clock(75)).toBe("1:15");
    expect(clock(3725)).toBe("1:02:05");
  });
});
