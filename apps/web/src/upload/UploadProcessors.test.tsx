import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ProcessorDescriptor } from "@yggdrasil/specs";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messages } from "../i18n/index.ts";
import { type Processor, processorsQuery } from "../processors/api.ts";
import type { Project } from "../projects/data.ts";
import { UploadProcessors } from "./UploadProcessors.tsx";

// The owner's review (16 Oct 2026): before an upload, the page says which processors run on the
// new data, and warns an uploader whose role does not run processors that they will not start.

const verified = new Map<string, ProcessorDescriptor>();
vi.mock("../processors/names.tsx", async (original) => ({
  ...(await original<typeof import("../processors/names.tsx")>()),
  useVerifiedDescriptors: () => verified,
}));

afterEach(() => {
  cleanup();
  verified.clear();
});

const processor = (id: string, entry: string) =>
  ({ id, processor: entry, status: "active", access: "per-job", holdsKey: false }) as Processor;

const manifest = {
  processors: [
    { id: "threshold", trigger: "on-upload", access: "per-job" },
    { id: "grader", trigger: "manual", access: "per-job" },
    { id: "burden", trigger: "on-upload", access: "per-job" },
  ],
} as never;

function show(permissions: string[]) {
  const project = { id: "p1", membership: { permissions } } as unknown as Project;
  const client = new QueryClient();
  client.setQueryData(processorsQuery("p1").queryKey, [
    processor("r1", "threshold"),
    processor("r2", "grader"),
    processor("r3", "burden"),
  ]);
  const inputs = { level: "series", modalities: ["ygg.volume@1"] };
  verified.set("r1", {
    name: "Threshold segmentation",
    triggers: ["manual", "on-upload"],
    inputs,
  } as never);
  // A stacked processor (contracts 1.34.0): it reads annotations, so it waits for them.
  verified.set("r3", {
    name: "Segmentation burden",
    triggers: ["manual", "on-upload"],
    inputs: { ...inputs, annotations: [{ type: "ygg.segmentation.labelmap@1" }] },
  } as never);
  return render(
    <IntlProvider locale="en" messages={messages}>
      <QueryClientProvider client={client}>
        <UploadProcessors project={project} manifest={manifest} />
      </QueryClientProvider>
    </IntlProvider>,
  );
}

describe("the processors an upload starts", () => {
  it("names those that run on upload", () => {
    const { container } = show(["data.upload", "jobs.run"]);
    expect(container.querySelector('[data-guide="upload-processors"]')?.textContent).toBe(
      "This processor runs on the new data once it is uploaded: Threshold segmentation.",
    );
    expect(screen.queryByText(/grader/)).toBeNull();
    expect(container.querySelector('[data-guide="upload-processors-waiting"]')?.textContent).toBe(
      "Segmentation burden reads annotations of other tasks: it starts by itself on each new item once it has them.",
    );
  });

  it("warns an uploader who cannot run processors", () => {
    const { container } = show(["data.upload"]);
    expect(container.querySelector('[data-guide="upload-processors"]')).toBeNull();
    expect(
      container.querySelector('[data-guide="upload-processors-not-allowed"]')?.textContent,
    ).toContain("Threshold segmentation runs on new data, but your role does not run processors");
  });
});
