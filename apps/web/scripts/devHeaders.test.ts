import { describe, expect, it } from "vitest";
import { devPolicy, inlineScriptHashes } from "./devHeaders.ts";
import { cspHash } from "./sri.ts";

describe("the dev server's CSP", () => {
  it("allows exactly the page's inline scripts by hash", () => {
    const preamble = 'import { injectIntoGlobalHook } from "/@react-refresh";';
    const html = [
      `<script type="module">${preamble}</script>`,
      '<script type="module" src="/@vite/client"></script>',
      "<script>  </script>",
    ].join("\n");
    expect(inlineScriptHashes(html)).toEqual([cspHash(preamble)]);
  });

  it("is production's policy plus the dev server's websocket", () => {
    const policy = devPolicy("http://127.0.0.1:3900", "localhost:5173", ["'sha256-x'"]);
    const directives = new Map(
      policy.split("; ").map((part) => {
        const [name = "", ...sources] = part.split(" ");
        return [name, sources] as const;
      }),
    );
    expect(directives.get("default-src")).toEqual(["'none'"]);
    expect(directives.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'", "'sha256-x'"]);
    expect(directives.get("connect-src")).toEqual([
      "'self'",
      "ws://localhost:5173",
      "http://127.0.0.1:3900",
    ]);
    expect(directives.get("img-src")).toEqual(["'self'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
    expect(policy).not.toMatch(/data:|blob:|'unsafe-eval'/);
  });
});
