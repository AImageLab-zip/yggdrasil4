import starlight from "@astrojs/starlight";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, passthroughImageService } from "astro/config";
import { siteUrl, sourceFile, sourceUrl } from "./src/config.ts";

// The landing page (`src/pages/index.astro`) and the docs (Starlight, under /docs/) are one static
// site with no tracking: no cookies, no analytics, no third-party requests (spec §16).
export default defineConfig({
  site: siteUrl,
  trailingSlash: "always",
  // Images are committed already sized and compressed; no build-time image processing.
  image: { service: passthroughImageService() },
  integrations: [
    starlight({
      title: "Yggdrasil",
      description:
        "Collect, view, annotate and process medical images, de-identified and encrypted in the browser.",
      favicon: "/favicon.svg",
      customCss: ["./src/styles/docs.css"],
      components: {
        SiteTitle: "./src/components/DocsSiteTitle.astro",
        Footer: "./src/components/DocsFooter.astro",
      },
      social: [{ icon: "github", label: "Source code", href: sourceUrl }],
      editLink: { baseUrl: sourceFile("apps/landing/") },
      sidebar: [
        { label: "Overview", link: "/docs/" },
        { label: "Install with Docker Compose", link: "/docs/install/" },
        { label: "Privacy and security model", link: "/docs/privacy-security/" },
        { label: "Annotating", link: "/docs/annotate/" },
        { label: "Specifications", link: "/docs/specs/" },
        { label: "Processor SDK quickstart", link: "/docs/processor-sdk/" },
        {
          label: "Plugins",
          items: [
            { label: "Plugins and the plugin catalog", link: "/docs/plugins/" },
            { label: "Writing a task plugin", link: "/docs/task-plugin/" },
            { label: "Writing a modality plugin", link: "/docs/modality-plugin/" },
          ],
        },
        { label: "Bulk upload from the command line", link: "/docs/cli/" },
        { label: "Exporting data", link: "/docs/export/" },
        {
          label: "Policies",
          items: [
            { label: "Security policy", link: "/security/" },
            { label: "Privacy notice", link: "/privacy/" },
            { label: "Terms of use", link: "/terms/" },
          ],
        },
      ],
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
});
