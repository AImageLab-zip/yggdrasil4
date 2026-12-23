/**
 * The restore drill's browser steps (deploy/restore-drill.sh), on the production stack:
 *
 * - `YGG_DRILL_PHASE=before`: a member's project with a photo and an annotation on it, made
 *   through the API as the member's browser would; the member signs in, unlocks and sees both.
 *   What the after phase needs (the account, its device key, the IDs) goes to
 *   `YGG_DRILL_STATE`.
 * - `YGG_DRILL_PHASE=after`, once the drill has destroyed the stack, started a fresh one and
 *   restored the backup into it: the same member signs in with an email code on a browser that
 *   holds the device key (the restored bundle's slot opens with it), and opens the restored photo (decrypted, decoded, its pixels checked) and the
 *   annotation.
 *
 * Both phases do the same in a server-encrypted project, as a member who has no keys of their own: a
 * browser that holds nothing opens it after the emailed code, with the identity the server derives
 * from its secret (`open_projects_key`), which the drill puts back from the offline copy.
 *
 * Skipped unless the drill runs it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { photoPng } from "@yggdrasil/scripts/synthetic";
import { FreshProject } from "../e2e/fresh.ts";
import {
  createUser,
  type DeviceKey,
  signInWithOtp,
  uniqueEmail,
  unlockWithDeviceKey,
} from "../e2e/helpers.ts";
import { enableViewerHooks, viewerHook } from "../e2e/viewer.ts";
import { recordCspViolations } from "./stack.ts";

const phase = process.env.YGG_DRILL_PHASE;
const stateFile = process.env.YGG_DRILL_STATE;

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "photo",
      plugin: "ygg.image2d@1",
      name: "Photo",
      formats: ["png"],
      deid: { profile: "ps3.15-basic", options: [] },
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "note",
      name: "Note",
      type: "ygg.value.text@1",
      level: "series",
      modality: "photo",
      config: { maxLength: 200 },
    },
  ],
});

const NOTE = "Restored from the backup";
const [WIDTH, HEIGHT] = [256, 192];

interface DrillState {
  readonly project: string;
  readonly title: string;
  readonly email: string;
  /** Absent for the member of the server-encrypted project, who needs none. */
  readonly device?: DeviceKey;
  readonly series: string;
  readonly annotation: string;
}

/**
 * A project with a photo and an annotation, and who opens them: its admin, or in a server-encrypted
 * one (`open`) an admin who never set keys up.
 */
async function drillProject(label: string, open: boolean): Promise<DrillState> {
  const { project, sites } = await FreshProject.createActive(label, MANIFEST, ["Modena"], { open });
  const site = sites.get("Modena") ?? "";
  const { series } = await project.createSeries(site, "DRILL-001", "photo", "ygg.image2d@1");
  await project.uploadAsset(series, photoPng(WIDTH, HEIGHT), {
    kind: "asset",
    format: "png",
    mediaType: "image/png",
    image: { width: WIDTH, height: HEIGHT },
  });
  const annotation = await project.annotate(
    "note@1",
    "ygg.value.text@1",
    { kind: "series", id: series },
    { body: { text: NOTE } },
  );
  const shared = { project: project.id, title: project.title, series, annotation };
  if (!open) return { ...shared, email: project.admin.email, device: project.admin.device };
  const email = createUser(uniqueEmail(`${label}-member`));
  await project.invite(email, "admin");
  return { ...shared, email };
}

/** Signs in, unlocks, opens the photo's series and checks its pixels and the annotation. */
async function openRestored(page: Page, state: DrillState): Promise<void> {
  await signInWithOtp(page, state.email);
  if (state.device) await unlockWithDeviceKey(page, state.device);
  await expect(page.getByRole("link", { name: state.title })).toBeVisible();
  await page.goto(`/projects/${state.project}/workspace?item=${state.series}`);
  const viewer = page.locator('[data-guide="stack-viewer"]');
  await expect(viewer).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await expect(viewer.locator('[data-guide="stack-position"]')).toHaveText("Image 1 of 1");
  expect(new URL(page.url()).searchParams.get("item")).toBe(state.series);
  // The synthetic photo: a dark lesion in the middle, skin in the corner.
  const photo = viewerHook(page, state.series);
  const near = (actual: number[], expected: number[]) => {
    for (const [i, value] of expected.entries()) {
      expect(Math.abs((actual[i] ?? 0) - value), `${actual} near ${expected}`).toBeLessThan(8);
    }
  };
  near((await photo.sampleImage([128, 96])).rgb, [92, 58, 44]);
  near((await photo.sampleImage([5, 5])).rgb, [222, 180, 150]);
  // The annotation, decrypted: its author's own beside the picture, anybody else's among the opinions.
  if (!state.device) {
    // A first visit's guide is over the page; the restored account has seen it.
    const guide = page.getByRole("button", { name: "Close the guide" });
    await page.addLocatorHandler(guide, () => guide.click());
    await page.getByRole("button", { name: "Opinions" }).click();
  }
  await expect(page.getByText(NOTE).first()).toBeVisible({ timeout: 30_000 });
}

test.skip(!phase || !stateFile, "run by deploy/restore-drill.sh");

test("restore drill: members open an image and an annotation", async ({ browser }) => {
  test.setTimeout(300_000);
  if (!stateFile) throw new Error("YGG_DRILL_STATE is not set");
  let states: DrillState[];
  if (phase === "before") {
    states = [await drillProject("drill", false), await drillProject("drill-server", true)];
    writeFileSync(stateFile, JSON.stringify(states), { mode: 0o600 });
  } else if (phase === "after") {
    states = JSON.parse(readFileSync(stateFile, "utf8")) as DrillState[];
  } else {
    throw new Error(`YGG_DRILL_PHASE is before or after, not ${phase}`);
  }
  for (const state of states) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const violations = recordCspViolations(page);
    await page.addInitScript(enableViewerHooks);
    await openRestored(page, state);
    expect(violations, "CSP violations").toEqual([]);
    await context.close();
  }
});
