import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { localeReady } from "./i18n/index.ts";
import { applyTheme } from "./theme.ts";

// The theme chosen in this browser is on <html> before anything renders (no inline script: CSP).
applyTheme();

const root = document.getElementById("root");
if (!root) {
  throw new Error("index.html is missing the #root element");
}

// The interface language's catalog is in before the first render. The plugins load with the first
// signed-in page (`pluginsReady`), before anything reads the registry.
await localeReady();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
