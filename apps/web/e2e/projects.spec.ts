import { expect, type Page, test } from "@playwright/test";
import { niftiVolume, photoPng } from "@yggdrasil/scripts/synthetic";
import { validate } from "@yggdrasil/specs";
import { expectNoViolations } from "./axe.ts";
import { setUpKeys, signInWithOtp, uniqueEmail } from "./helpers.ts";
import { ADA, CHIARA, inviteToSeed, SEED_SLUG, SEED_TITLE, signInSeeded } from "./seeded.ts";

// Seeded accounts sign in here; one at a time (seeded.ts).
test.describe.configure({ mode: "serial" });

const card = (page: Page) =>
  page.locator('[data-guide="project-card"]').filter({ hasText: SEED_TITLE });

test("a seeded member opens the project and sees its decrypted texts and secret", async ({
  page,
}) => {
  await signInSeeded(page, CHIARA);
  const badges = card(page).locator('[data-guide="project-badges"]');
  await expect(badges).toContainText("Active");
  await expect(badges).toContainText("Annotator");
  await expect(badges).toContainText("Site: Bologna");
  await expect(badges).toContainText("Recovery: re-share only");
  // Annotators do not set projects up.
  await expect(card(page).locator('[data-guide="project-setup"]')).toHaveCount(0);

  await card(page).getByRole("link", { name: SEED_TITLE }).click();
  await expect(page.getByRole("heading", { name: SEED_TITLE })).toBeVisible();
  await expect(page.locator('[data-guide="project-protocol"]')).toContainText(
    "Synthetic demo protocol",
  );
  await expect(page.locator('[data-guide="project-notes"]')).toContainText("Seeded by make seed");
  const secret = page.locator('[data-guide="project-secret"]').filter({ hasText: "deid-uid" });
  await expect(secret.locator("code")).toHaveText(/^[0-9a-f]{64}$/);
  await expect(page.locator('[data-guide="log-status"]')).toContainText(
    /\d+ records verified in this browser\. Origin [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}\. Key epoch 1; your app holds 1 key\./,
  );
  await expect(page.locator('[data-guide="log-alert"]')).toHaveCount(0);

  await page.getByRole("tab", { name: "Audit" }).click();
  const audit = page.getByRole("grid", { name: "Audit events" });
  await expect(audit.getByRole("row").filter({ hasText: "project.create" })).toHaveCount(1);
  await expect(audit.getByRole("row").filter({ hasText: "secret.update" })).toHaveCount(1);
  await expectNoViolations(page);

  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(page.locator('[data-guide="project-secret"]')).toBeVisible();
  await expectNoViolations(page);
  // In-app navigation: a reload would ask an untrusted browser to unlock again.
  await page.getByRole("link", { name: "Projects" }).click();
  await expect(card(page)).toBeVisible();
  await expectNoViolations(page);
});

test("a pending invitee sees the invitation and no project data", async ({ page }) => {
  const email = uniqueEmail("invitee");
  const projectId = await inviteToSeed(email);
  await signInWithOtp(page, email);
  await setUpKeys(page);

  const invitation = page.locator('[data-guide="invitation"]').filter({ hasText: SEED_TITLE });
  await expect(invitation).toContainText("Awaiting key");
  await expect(invitation).toContainText("Viewer");
  await expect(page.getByText("You are not a member of any project yet.")).toBeVisible();
  await expect(page.locator('[data-guide="project-card"]')).toHaveCount(0);
  await expectNoViolations(page);

  await page.goto(`/projects/${projectId}`);
  await expect(page.locator('[data-guide="project-not-found"]')).toBeVisible();
  await expect(page.locator('[data-guide="project-protocol"]')).toHaveCount(0);
});

// --- Data access (WP-19): the seed's rows decrypt in the page's worker -----------------------

interface SeedIndex {
  readonly patients: { pseudonym: string; site: string; meta: unknown }[];
  readonly studies: unknown[];
  readonly series: { id: string; description: string | undefined; meta: unknown }[];
  readonly unreadable: number;
  readonly assets: {
    seriesId: string;
    id: string;
    size: number;
    chunkSize: number;
    meta: unknown;
  }[];
}

/** Syncs the seed project's index and lists every series' assets, in the page's crypto worker. */
function seedIndex(page: Page): Promise<SeedIndex> {
  return page.evaluate(async (slug) => {
    // The dev server serves the modules the app already loaded: the same worker and keys.
    const load = (path: string) => import(/* @vite-ignore */ path);
    const [sync, assets] = await Promise.all([
      load(`${"/src/data/sync.ts"}`),
      load(`${"/src/data/assets.ts"}`),
    ]);
    const sites = new Map<string, string>();
    const projects = (await (await fetch("/v1/projects")).json()) as { id: string; slug: string }[];
    const project = projects.find((p) => p.slug === slug);
    if (!project) throw new Error("no seed project");
    for (const site of await (await fetch(`/v1/projects/${project.id}/sites`)).json()) {
      sites.set(site.id, site.name);
    }
    type Options = { queryKey: unknown[]; queryFn: (context: unknown) => Promise<unknown> };
    // As TanStack Query would, with the retries the queries ask for: other specs and the app's
    // own sync move the seed project's log, so a log fetch can be `log-stale` once.
    const client = {
      ensureQueryData: async (o: Options): Promise<unknown> => {
        for (let attempt = 1; ; attempt++) {
          try {
            return await o.queryFn({ client, queryKey: o.queryKey });
          } catch (error) {
            if (attempt === 3) throw error;
          }
        }
      },
      getQueryData: () => undefined,
    };
    const query = sync.projectIndexQuery(project.id) as Options;
    const index = await query.queryFn({ client, queryKey: query.queryKey });
    const { patients, studies, series, unreadable } = index as {
      patients: Map<string, { siteId: string; meta: { pseudonym: string } }>;
      studies: Map<string, { meta: unknown }>;
      series: Map<string, { id: string; meta: { description?: string } }>;
      unreadable: Map<string, unknown>;
    };
    const listed = [];
    for (const one of series.values()) {
      const assetsQuery = assets.seriesAssetsQuery(project.id, one.id) as Options;
      const result = (await assetsQuery.queryFn({ client, queryKey: assetsQuery.queryKey })) as {
        assets: { row: { id: string; size: number; chunkSize: number }; meta: unknown }[];
        unreadable: unknown[];
      };
      if (result.unreadable.length > 0) throw new Error("an asset did not decrypt");
      for (const { row, meta } of result.assets) {
        listed.push({
          seriesId: one.id,
          id: row.id,
          size: row.size,
          chunkSize: row.chunkSize,
          meta,
        });
      }
    }
    return {
      patients: [...patients.values()].map((p) => ({
        pseudonym: p.meta.pseudonym,
        site: sites.get(p.siteId) ?? "",
        meta: p.meta,
      })),
      studies: [...studies.values()].map((s) => s.meta),
      series: [...series.values()].map((s) => ({
        id: s.id,
        description: s.meta.description,
        meta: s.meta,
      })),
      unreadable: unreadable.size,
      assets: listed,
    };
  }, SEED_SLUG);
}

/** Plaintext `[start, end)` of an asset through the project's asset loader. */
function readAsset(
  page: Page,
  asset: SeedIndex["assets"][number],
  start: number,
  end: number,
): Promise<number[]> {
  return page.evaluate(
    async ({ slug, asset, start, end }) => {
      const loader = await import(/* @vite-ignore */ `${"/src/data/assets.ts"}`);
      const projects = (await (await fetch("/v1/projects")).json()) as {
        id: string;
        slug: string;
      }[];
      const projectId = projects.find((p) => p.slug === slug)?.id ?? "";
      const rows = await (
        await fetch(`/v1/projects/${projectId}/assets?seriesId=${asset.seriesId}`)
      ).json();
      const row = rows.items.find((r: { id: string }) => r.id === asset.id);
      return [...(await loader.assetLoader(projectId).read(row, start, end))];
    },
    { slug: SEED_SLUG, asset, start, end },
  );
}

function expectEntityMeta(documents: unknown[]): void {
  for (const document of documents) {
    expect(validate("urn:ygg:schema:data:entity-meta:1", document).ok).toBe(true);
  }
}

test("the seed's rows decrypt into entity metadata for Ada, at both sites", async ({ page }) => {
  await signInSeeded(page, ADA);
  const index = await seedIndex(page);
  expect(index.unreadable).toBe(0);
  expect(index.patients.map((p) => [p.pseudonym, p.site]).sort()).toEqual([
    ["SEED-001", "Modena"],
    ["SEED-002", "Bologna"],
  ]);
  expect(index.patients.find((p) => p.pseudonym === "SEED-001")?.meta).toMatchObject({
    form: { sex: { choice: "female" }, age: { value: 54 } },
  });
  expect(index.studies).toHaveLength(2);
  expect(index.series.map((s) => s.description).sort()).toEqual([
    "Synthetic CT phantom",
    "Synthetic MR volume",
    "Synthetic lesion photo",
  ]);
  expect(index.assets).toHaveLength(18);
  expectEntityMeta([
    ...index.patients.map((p) => p.meta),
    ...index.studies,
    ...index.series.map((s) => s.meta),
    ...index.assets.map((a) => a.meta),
  ]);
});

test("reading chunk k of an asset fetches only the header and that chunk", async ({ page }) => {
  await signInSeeded(page, ADA);
  const index = await seedIndex(page);
  const mr = index.assets.find((a) => (a.meta as { format: string }).format === "nifti");
  if (!mr) throw new Error("no NIfTI asset");
  const ranges: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("X-Amz-Signature")) ranges.push(request.headers().range ?? "none");
  });

  const chunk = mr.chunkSize;
  const second = 37 + (chunk + 16);
  // The NIfTI volume spans two chunks; read 100 bytes of chunk 1.
  const bytes = await readAsset(page, mr, chunk, chunk + 100);
  expect(ranges).toEqual(["bytes=0-36", `bytes=${second}-${mr.size - 1}`]);
  expect(bytes).toEqual([...niftiVolume().subarray(chunk, chunk + 100)]);

  // Cached chunks fetch nothing; chunk 0 fetches only its own bytes.
  ranges.length = 0;
  await readAsset(page, mr, chunk + 10, chunk + 20);
  expect(ranges).toEqual([]);
  const head = await readAsset(page, mr, 0, 352);
  expect(ranges).toEqual([`bytes=37-${second - 1}`]);
  expect(head).toEqual([...niftiVolume().subarray(0, 352)]);
});

test("Chiara's rows are Bologna's only, and her photo decrypts", async ({ page }) => {
  await signInSeeded(page, CHIARA);
  const index = await seedIndex(page);
  expect(index.unreadable).toBe(0);
  expect(index.patients.map((p) => [p.pseudonym, p.site])).toEqual([["SEED-002", "Bologna"]]);
  expect(index.series.map((s) => s.description)).toEqual(["Synthetic lesion photo"]);
  expect(index.assets.map((a) => a.meta)).toEqual([
    { kind: "asset", format: "png", mediaType: "image/png", image: { width: 256, height: 192 } },
  ]);
  expectEntityMeta([...index.patients.map((p) => p.meta), ...index.studies]);
  const [photo] = index.assets;
  if (!photo) throw new Error("no photo");
  const png = photoPng();
  expect(await readAsset(page, photo, 0, png.length)).toEqual([...png]);
});
