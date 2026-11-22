import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { instanceQuery } from "../api/instance.ts";
import { messages } from "../i18n/index.ts";
import { DescriptorDetails, OfferedBadge } from "./CatalogDetails.tsx";
import { offeredProcessorsQuery } from "./catalog.ts";
import { isProblem, parseDescriptor } from "./descriptor.ts";

// The catalog is the installation's offer. Its badge names the institution (or this
// installation, never AImageLab in its place) and never says verified; entries whose bytes do
// not hold a valid descriptor are left out, whatever the server's parsed copy says.

const served: { entries: unknown[] } = { entries: [] };
vi.mock("../api/client.ts", async (original) => {
  const actual = await original<typeof import("../api/client.ts")>();
  const GET = async () => ({ data: served.entries, response: new Response(null) });
  return { ...actual, api: { GET } };
});

afterEach(() => {
  cleanup();
});

const THRESHOLD = `{
  "id": "ygg.threshold",
  "version": "1.0.0",
  "name": "Threshold segmentation",
  "inputs": { "level": "series", "modalities": ["ygg.volume@1"] },
  "outputs": [{ "id": "mask", "type": "ygg.segmentation.labelmap@1", "labels": ["foreground"] }],
  "triggers": ["manual", "on-upload"],
  "access": "per-job"
}
`;

const b64 = (text: string) => btoa(text);

function withInstance(institutionName: string | null): QueryClient {
  const client = new QueryClient();
  client.setQueryData(instanceQuery.queryKey, {
    projectRequests: true,
    publicSignUp: false,
    termsUrl: null,
    privacyUrl: null,
    institutionName,
    siteUrl: null,
  });
  return client;
}

function renderWith(client: QueryClient, node: ReactNode) {
  return render(
    <IntlProvider locale="en" messages={messages}>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </IntlProvider>,
  );
}

describe("the catalog's badge and details", () => {
  it("names the institution, or this installation without one", () => {
    renderWith(withInstance("AImageLab, University of Modena and Reggio Emilia"), <OfferedBadge />);
    expect(
      screen.getByText("Offered by AImageLab, University of Modena and Reggio Emilia"),
    ).toBeTruthy();
    cleanup();
    renderWith(withInstance(null), <OfferedBadge />);
    expect(screen.getByText("Offered by this installation")).toBeTruthy();
    expect(screen.queryByText(/AImageLab/)).toBeNull();
  });

  it("shows what the descriptor says and never calls it verified", async () => {
    const parsed = await parseDescriptor(new TextEncoder().encode(THRESHOLD));
    if (isProblem(parsed)) throw new Error(parsed.code);
    const image = `ghcr.io/example/threshold@sha256:${"ab".repeat(32)}`;
    const { container } = renderWith(
      withInstance(null),
      <DescriptorDetails
        descriptor={parsed.descriptor}
        sha256={parsed.sha256}
        image={image}
        note="Ask the lab."
      />,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("ygg.threshold 1.0.0");
    expect(text).toContain("One series per job; series of ygg.volume@1");
    expect(text).toContain("mask (ygg.segmentation.labelmap@1), labels foreground");
    expect(text).toContain("manual and on upload");
    expect(text).toContain(image);
    expect(text).toContain("Ask the lab.");
    expect(text).toContain(
      Array.from(parsed.sha256, (b) => b.toString(16).padStart(2, "0")).join(""),
    );
    expect(text).toContain("Unverified catalog entry");
    expect(text.replace("Unverified catalog entry", "")).not.toMatch(/verified/i);
  });
});

describe("offeredProcessorsQuery", () => {
  it("parses each entry's bytes itself and leaves out those that are not descriptors", async () => {
    const entries = [
      { id: "a", bytes: THRESHOLD },
      { id: "b", bytes: "{not json" },
      { id: "c", bytes: JSON.stringify({ ...JSON.parse(THRESHOLD), access: "everything" }) },
    ].map(({ id, bytes }) => ({
      id,
      descriptor: JSON.parse(THRESHOLD),
      descriptorBytes: b64(bytes),
      descriptorSha256: "",
      image: null,
      note: id === "a" ? "Run by us." : null,
      createdAt: "2026-10-11T00:00:00Z",
      updatedAt: "2026-10-11T00:00:00Z",
    }));
    served.entries = entries;
    const offered = await new QueryClient().fetchQuery(offeredProcessorsQuery);
    expect(offered.map((entry) => [entry.id, entry.note])).toEqual([["a", "Run by us."]]);
    expect(new TextDecoder().decode(offered[0]?.parsed.bytes)).toBe(THRESHOLD);
    expect(offered[0]?.parsed.descriptor.name).toBe("Threshold segmentation");
  });
});
