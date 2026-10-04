import { writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
  decryptAsset,
  deriveObjectKey,
  epochSecret,
  openSmallObject,
  ready,
} from "@yggdrasil/crypto";
import { readPart10 } from "@yggdrasil/deid";
import { validate } from "@yggdrasil/specs";
import { fromBase64 } from "../../../scripts/seed/client.ts";
import { ctSeries, newUid } from "../../../scripts/seed/synthetic.ts";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockWithRecoveryCode } from "./helpers.ts";

// Real ingest (WP-22): synthetic DICOM MR studies go through the volume plugin's ingest worker,
// are grouped, assigned to sequences and timepoints, reviewed and uploaded.

const SEQUENCES = [
  { id: "t1", name: "T1" },
  { id: "t1c", name: "T1c" },
  { id: "t2", name: "T2" },
  { id: "flair", name: "FLAIR" },
];

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "mri",
      plugin: "ygg.volume@1",
      name: "Brain MRI",
      formats: ["dicom"],
      sequences: SEQUENCES,
      deid: { profile: "ps3.15-basic", options: ["retain-long-modified-dates"] },
      layout: "mpr",
    },
  ],
  structure: {
    timepoints: [
      { id: "baseline", name: "Baseline" },
      { id: "follow-up", name: "Follow-up" },
    ],
    requiredSeries: SEQUENCES.map(({ id }) => ({ modality: "mri", sequence: id })),
  },
  tasks: [],
});

const REAL_NAME = "Doe^Jane";

/** One patient's MR study: the given series, two slices each, the FLAIR flagged as burned in. */
function study(patientId: string, descriptions: readonly string[]): Uint8Array[] {
  const studyUid = newUid();
  return descriptions.flatMap(
    (description) =>
      ctSeries(REAL_NAME, {
        slices: 2,
        size: 16,
        modality: "MR",
        description,
        patientId,
        studyUid,
        studyDate: "20240301",
        burnedIn: description.includes("FLAIR"),
      }).files,
  );
}

const card = (page: Page, index: number) =>
  page.locator('[data-guide="upload-patient"]').nth(index);

test("ingests a multi-sequence MRI study: grouped, assigned, reviewed, uploaded", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const { project } = await FreshProject.createActive("ingest", MANIFEST, ["Modena"]);
  const files = [
    ...study("MRN-71", ["AX T1", "AX T1C POST", "AX T2", "T2 FLAIR"]),
    ...study("MRN-72", ["AX T1", "AX T1C POST", "AX T2"]),
  ];
  const paths = files.map((bytes, i) => {
    const path = testInfo.outputPath(`image-${String(i).padStart(2, "0")}.dcm`);
    writeFileSync(path, bytes);
    return path;
  });
  const sent: { url: string; body: Buffer | null }[] = [];
  page.on("request", (request) =>
    sent.push({ url: request.url(), body: request.postDataBuffer() }),
  );

  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-upload"]').click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator('[data-guide="upload-choose-files"]').click();
  await (await chooser).setFiles(paths);

  // Grouped by patient, study and series; sequences and the timepoint assigned.
  await expect(page.locator('[data-guide="upload-scan"]')).toContainText(
    "14 files: 7 series of 2 patients.",
  );
  const first = card(page, 0);
  await expect(first).toContainText("Real patient ID from the files: MRN-71");
  for (const [label, sequence] of [
    ["AX T1", "T1"],
    ["AX T1C POST", "T1c"],
    ["AX T2", "T2"],
    ["T2 FLAIR", "FLAIR"],
  ]) {
    await expect(first).toContainText(`${label} · Brain MRI ${sequence} · 2 files`);
  }
  await expect(first.locator('[data-guide="upload-timepoint"]')).toContainText("Baseline");
  await expect(first.locator('[data-guide="upload-missing"]')).toHaveCount(0);
  await expect(first).toContainText("Check the pixels");
  // The second patient lacks a FLAIR: a warning, and no completion flag later.
  await expect(card(page, 1).locator('[data-guide="upload-missing"]')).toHaveText(
    "Missing required series: Brain MRI FLAIR.",
  );
  await first.getByRole("textbox", { name: "Pseudonym" }).fill("ING-001");
  await card(page, 1).getByRole("textbox", { name: "Pseudonym" }).fill("ING-002");
  await expectNoViolations(page);

  // Review: what each file loses; the flagged FLAIR series needs a confirmation.
  const status = page.locator('[data-guide="upload-status"]');
  await page.locator('[data-guide="upload-review"]').click();
  await expect(status).toHaveAttribute("data-phase", "review");
  const reviewed = page.locator('[data-guide="upload-review-series"]');
  await expect(reviewed).toHaveCount(7);
  const flair = reviewed.filter({ hasText: "T2 FLAIR" });
  await expect(flair).toHaveAttribute("data-state", "unconfirmed");
  await expect(flair.locator('[data-guide="upload-review-flags"]')).toContainText(
    "The files say text is burned into the pixels.",
  );
  for (const series of await reviewed.filter({ hasNotText: "T2 FLAIR" }).all()) {
    await expect(series).toHaveAttribute("data-state", "done");
  }
  await expect(flair.locator('[data-guide="upload-review-summary"]')).toContainText(
    "SOPInstanceUID",
  );
  await flair.locator('[data-guide="upload-review-files"] summary').click();
  await expect(flair.locator('[data-guide="upload-review-files"]')).toContainText("image-");
  await expectNoViolations(page);

  // Not without the confirmation.
  await page.locator('[data-guide="upload-start"]').click();
  await expect(status).toHaveAttribute("data-phase", "review");
  await expect(status).toContainText("Confirm or leave out every flagged series");
  await expect(flair.getByText("Confirm, or leave this series out.")).toBeVisible();
  await flair.locator('[data-guide="upload-review-confirm"]').click();
  await page.locator('[data-guide="upload-start"]').click();
  await expect(status).toHaveText("Upload complete.", { timeout: 60_000 });

  // Nothing identifying left the browser.
  for (const request of sent) {
    for (const text of ["MRN-7", "Doe", "ING-00", "FLAIR"]) {
      expect(request.url).not.toContain(text);
      expect(request.body?.includes(Buffer.from(text)) ?? false, `${text} in ${request.url}`).toBe(
        false,
      );
    }
  }

  // On the server: the rows decrypt to valid entity-meta-v1 with the assignments.
  await ready();
  if (!project.epoch) throw new Error("no epoch key");
  const secret = await epochSecret(project.id, project.epoch);
  const { api } = project.admin.session;
  const params = { params: { path: { project_id: project.id } } };
  const open = (id: string, enc: string) => {
    const meta = JSON.parse(
      new TextDecoder().decode(
        openSmallObject(deriveObjectKey(secret, id), fromBase64(enc), {
          type: "entity-meta",
          objectId: id,
        }),
      ),
    );
    expect(validate("urn:ygg:schema:data:entity-meta:1", meta).ok).toBe(true);
    return meta;
  };
  const patients = (await api.GET("/v1/projects/{project_id}/patients", params)).data?.items ?? [];
  const byPseudonym = new Map(
    patients.map((row) => [open(row.id, row.encMeta.enc).pseudonym, row]),
  );
  expect(byPseudonym.get("ING-001")?.completion).toEqual({ "required-series": true });
  expect(byPseudonym.get("ING-002")?.completion).toEqual({});

  const studies = (await api.GET("/v1/projects/{project_id}/studies", params)).data?.items ?? [];
  const studyMetas = studies.map((row) => open(row.id, row.encMeta.enc));
  expect(studyMetas.map((meta) => meta.timepoint)).toEqual(["baseline", "baseline"]);
  for (const { date } of studyMetas) expect(date < "2024-03-01").toBe(true);

  const seriesRows = (await api.GET("/v1/projects/{project_id}/series", params)).data?.items ?? [];
  const seriesMetas = seriesRows.map((row) => ({ row, meta: open(row.id, row.encMeta.enc) }));
  expect(seriesMetas.map(({ meta }) => meta.sequence).sort()).toEqual([
    "flair",
    "t1",
    "t1",
    "t1c",
    "t1c",
    "t2",
    "t2",
  ]);
  for (const { row, meta } of seriesMetas) {
    expect(row.modality).toBe("mri");
    expect(row.plugin).toBe("ygg.volume@1");
    expect(row.assetCount).toBe(2);
    expect(validate("urn:ygg:schema:deid:receipt:1", row.deidReceipt).ok).toBe(true);
    expect(row.deidReceipt?.riskFlags).toEqual(
      meta.sequence === "flair" ? ["burned-in-annotation"] : [],
    );
    expect(meta.header.Modality).toBe("MR");
  }

  const assets = (await api.GET("/v1/projects/{project_id}/assets", params)).data?.items ?? [];
  expect(assets).toHaveLength(14);
  const metas = assets.map((asset) => open(asset.id, asset.encMeta.enc));
  for (const meta of metas) {
    expect(meta).toMatchObject({ format: "dicom", mediaType: "application/dicom" });
    expect(meta.dicom.sopInstanceUid).toMatch(/^2\.25\./);
  }
  // An instance decrypts to de-identified DICOM carrying the pseudonym.
  const asset = assets[0];
  if (!asset) throw new Error("no asset");
  const urls = await api.POST("/v1/projects/{project_id}/assets/downloads", {
    ...params,
    body: { ids: [asset.id] },
  });
  const url = urls.data?.downloads[0]?.url;
  if (!url) throw new Error("no download URL");
  const container = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const plaintext = await decryptAsset(deriveObjectKey(secret, asset.id), asset.id, container);
  const dict = readPart10(plaintext).dict;
  expect(["ING-001", "ING-002"]).toContain(dict["00100020"]?.Value?.[0]);
  expect(new TextDecoder("latin1").decode(plaintext)).not.toContain("MRN-7");
});
