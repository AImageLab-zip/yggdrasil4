import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "@yggdrasil/plugin-api";
import {
  contributionProblems,
  PLUGIN_API_VERSION,
  PluginRegistry,
  validatePayload,
} from "@yggdrasil/plugin-api";
import type { PluginHost } from "@yggdrasil/plugin-api/author";
import { renderEditor, renderInput } from "@yggdrasil/plugin-api/testing";
import * as ui from "@yggdrasil/ui";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as intl from "react-intl";
import { describe, expect, test } from "vitest";
import plugin, { type RatingBody, type RatingConfig } from "../src/index.tsx";
import manifest from "../src/manifest.json" with { type: "json" };

/** The host the app gives plugins (apps/web/src/pluginHost.ts). */
const host: PluginHost = { apiVersion: PLUGIN_API_VERSION, react, jsxRuntime, intl, ui, api };
const contribution = plugin(host);
const [rating] = contribution.annotationTypes ?? [];
if (!rating) throw new Error("the plugin registers no type");
const type = rating as api.AnnotationTypePlugin<RatingBody, RatingConfig>;

describe("the template plugin", () => {
  test("provides what its manifest declares and passes the registry's checks", () => {
    expect(contributionProblems(manifest.id, manifest.provides, contribution)).toEqual([]);
    const registry = new PluginRegistry().registerAnnotationType(type);
    expect(registry.annotationType("org.example.rating@1")).toBe(type);
  });

  test("checks bodies against the task", () => {
    const payload = (body: unknown) => ({ body });
    expect(validatePayload(type, payload({ stars: 4 }), { max: 5 }).ok).toBe(true);
    const above = validatePayload(type, payload({ stars: 7 }), { max: 5 });
    expect(above.ok).toBe(false);
    expect(validatePayload(type, payload({ stars: 0 }), { max: 5 }).ok).toBe(false);
    expect(type.config.validate({ max: 11 }).ok).toBe(false);
  });

  test("a reader picks stars", async () => {
    const user = userEvent.setup();
    const onChange = renderInput(type, { max: 5 }, { required: true });
    expect(screen.getAllByRole("radio")).toHaveLength(5);
    await user.click(screen.getByRole("radio", { name: "4 stars" }));
    expect(onChange).toHaveBeenLastCalledWith({ stars: 4 });
  });

  test("the wizard edits the maximum", async () => {
    const user = userEvent.setup();
    const onChange = renderEditor(type, { max: 5 });
    const field = screen.getByRole("textbox", { name: "Most stars" });
    await user.clear(field);
    await user.type(field, "7{Enter}");
    expect(onChange).toHaveBeenLastCalledWith({ max: 7 });
  });

  test("the median of readers' ratings is their consensus", () => {
    expect(
      type.consensus?.([{ stars: 2 }, { stars: 5 }, { stars: 4 }], "median", { max: 5 }),
    ).toEqual({ stars: 4 });
    expect(type.consensus?.([{ stars: 2 }], "majority-vote", { max: 5 })).toBeUndefined();
  });
});
