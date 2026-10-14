import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { loadCatalogPlugins } from "./catalogPlugins.ts";
import { registry } from "./plugins.ts";

const root = document.getElementById("root");
if (!root) {
  throw new Error("index.html is missing the #root element");
}

// The installation's catalog plugins join the registry before anything reads it (WP-103).
await loadCatalogPlugins(registry);

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
