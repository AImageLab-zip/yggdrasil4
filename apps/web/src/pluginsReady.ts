/**
 * The plugin registry (`plugins.ts`) with the installation's catalog plugins in it
 * (`catalogPlugins.ts`), loaded once, before the first signed-in page renders (the app route
 * waits for it). The public pages (sign-in, sign-up, request, download) never read the registry,
 * so they do not load the plugins, their editors or the schema validators (audit X-49).
 */
let ready: Promise<void> | undefined;

export function pluginsReady(): Promise<void> {
  if (!ready) {
    const loading = Promise.all([import("./plugins.ts"), import("./catalogPlugins.ts")]).then(
      async ([{ registry }, { loadCatalogPlugins }]) => {
        await loadCatalogPlugins(registry);
      },
    );
    // A chunk that failed to load (a new deployment, offline) is tried again on the next page.
    loading.catch(() => {
      if (ready === loading) ready = undefined;
    });
    ready = loading;
  }
  return ready;
}
