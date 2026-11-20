import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { loadCatalogPlugins } from "./catalogPlugins.ts";
import { localeReady } from "./i18n/index.ts";
import { registry } from "./plugins.ts";
import { applyTheme } from "./theme.ts";

// The theme chosen in this browser is on <html> before anything renders (no inline script: CSP).
applyTheme();

const root = document.getElementById("root");
if (!root) {
  throw new Error("index.html is missing the #root element");
}

// The installation's catalog plugins join the registry before anything reads it; the interface
// language's catalog is in before the first render.
await Promise.all([loadCatalogPlugins(registry), localeReady()]);

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
