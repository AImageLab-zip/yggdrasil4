/** The host the app gives plugins (apps/web/src/pluginHost.ts), built from the real libraries. */
import * as api from "@yggdrasil/plugin-api";
import { PLUGIN_API_VERSION } from "@yggdrasil/plugin-api";
import type { PluginHost } from "@yggdrasil/plugin-api/author";
import * as ui from "@yggdrasil/ui";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as intl from "react-intl";
import plugin from "../src/index.tsx";
import type { MarkerBody, MarkerConfig } from "../src/marker/type.tsx";
import type { OdontogramBody, OdontogramConfig } from "../src/odontogram/model.ts";

export const host: PluginHost = {
  apiVersion: PLUGIN_API_VERSION,
  react,
  jsxRuntime,
  intl,
  ui,
  api,
};
export const contribution = plugin(host);

const typeOf = (id: string) => {
  const type = contribution.annotationTypes?.find((candidate) => candidate.id === id);
  if (!type) throw new Error(`the plugin registers no ${id}`);
  return type;
};

export const odontogram = typeOf(
  "it.unimore.aimagelab.dental.odontogram",
) as api.AnnotationTypePlugin<OdontogramBody, OdontogramConfig>;
export const marker = typeOf(
  "it.unimore.aimagelab.dental.tooth-marker",
) as api.AnnotationTypePlugin<MarkerBody, MarkerConfig>;

const [photoSet] = contribution.modalities ?? [];
if (!photoSet) throw new Error("the plugin registers no modality");
export const modality: api.ModalityPlugin = photoSet;
