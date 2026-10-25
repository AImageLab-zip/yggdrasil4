import { describe, expect, it } from "vitest";
import { ACTIVE_MS, IDLE_MS, type RecorderIo, SessionRecorder } from "./recorder.ts";

function fakeIo() {
  const calls: string[] = [];
  const state = { now: 0, ended: new Set<string>(), offline: false };
  const io: RecorderIo = {
    async start(id) {
      if (state.offline) throw new Error("offline");
      calls.push(`start ${id}`);
    },
    async heartbeat(id, seconds) {
      calls.push(`beat ${id} ${seconds}`);
      return !state.ended.has(id);
    },
    async end(id, seconds, keepalive) {
      calls.push(`end ${id} ${seconds}${keepalive ? " keepalive" : ""}`);
    },
    now: () => state.now,
  };
  return { io, calls, state };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("SessionRecorder", () => {
  it("names the session once the server has it, counts active time and ends after the saves", async () => {
    const { io, calls, state } = fakeIo();
    const recorder = new SessionRecorder(io);
    expect(recorder.current()).toBeUndefined();
    recorder.begin();
    expect(recorder.current()).toBeUndefined();
    await settle();
    const id = recorder.current();
    expect(id).toBeDefined();

    // Visible with recent input: counted; hidden, or idle for a minute: not.
    recorder.tick(5_000, true);
    recorder.tick(5_000, false);
    state.now = ACTIVE_MS + 1;
    recorder.tick(5_000, true);
    await recorder.beat();
    recorder.input();
    recorder.tick(5_000, true);
    await recorder.beat();
    // No activity since the last beat: no heartbeat, so an idle session ends on the server.
    await recorder.beat();
    expect(calls).toEqual([`start ${id}`, `beat ${id} 5`, `beat ${id} 10`]);

    let saved!: () => void;
    const pending = new Promise<void>((resolve) => {
      saved = resolve;
    });
    const finished = recorder.finish(pending);
    expect(recorder.running).toBe(false);
    // Saves under way still name it.
    expect(recorder.current()).toBe(id);
    await settle();
    expect(calls).toHaveLength(3);
    saved();
    await finished;
    expect(calls.at(-1)).toBe(`end ${id} 10`);
    expect(recorder.current()).toBeUndefined();
  });

  it("starts another session after a long break, or when the server ended it", async () => {
    const { io, calls, state } = fakeIo();
    const recorder = new SessionRecorder(io);
    recorder.begin();
    await settle();
    const first = recorder.current();
    state.now = IDLE_MS + 1;
    recorder.input();
    await settle();
    const second = recorder.current();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(calls).toContain(`end ${first} 0`);

    state.ended.add(second ?? "");
    recorder.tick(5_000, true);
    await recorder.beat();
    await settle();
    const third = recorder.current();
    expect(third).toBeDefined();
    expect(third).not.toBe(second);
  });

  it("names no session while the start fails, and tries again", async () => {
    const { io, calls, state } = fakeIo();
    const recorder = new SessionRecorder(io);
    state.offline = true;
    recorder.begin();
    await settle();
    expect(recorder.current()).toBeUndefined();
    state.offline = false;
    await recorder.beat();
    await settle();
    expect(recorder.current()).toBeDefined();
    expect(calls).toHaveLength(1);
    // Ending one never started sends nothing.
    state.offline = true;
    await recorder.finish();
    recorder.begin();
    await recorder.finish(Promise.resolve(), true);
    expect(calls.filter((call) => call.startsWith("end"))).toEqual([`end ${calls[0]?.slice(6)} 0`]);
  });

  it("tells listeners when sessions begin and end, and which the server has", async () => {
    const { io, state } = fakeIo();
    const recorder = new SessionRecorder(io);
    const heard: string[] = [];
    recorder.listen((change) => heard.push(`${change.kind} ${change.id}`));
    state.offline = true;
    recorder.begin();
    const first = recorder.openId() ?? "";
    await settle();
    expect(recorder.known(first)).toBe(false);
    state.offline = false;
    await recorder.beat(); // The start failed: another session begins.
    const second = recorder.openId() ?? "";
    await settle();
    expect(second).not.toBe(first);
    expect(recorder.known(second)).toBe(true);
    await recorder.finish();
    expect(heard).toEqual([`begin ${first}`, `begin ${second}`, `end ${second}`]);
    expect(recorder.openId()).toBeUndefined();
  });
});
