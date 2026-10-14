import type { ProcessorDescriptor } from "@yggdrasil/specs";
import { createIntl } from "react-intl";
import { describe, expect, it } from "vitest";
import type { Processor } from "./api.ts";
import { registeredName } from "./names.tsx";

const intl = createIntl({ locale: "en", messages: {} });

describe("registered processor names (threat-model limit 11)", () => {
  it("names a registration after its verified descriptor, never the server's copy", () => {
    const processor = {
      id: "r1",
      processor: "threshold",
      descriptorDocument: { name: "Server's name" },
    } as unknown as Processor;
    const verified = new Map([["r1", { name: "Threshold" } as ProcessorDescriptor]]);
    expect(registeredName(intl, verified, processor)).toBe("Threshold");
    expect(registeredName(intl, new Map(), processor)).toBe(
      "Processor threshold (descriptor not verified)",
    );
  });
});
