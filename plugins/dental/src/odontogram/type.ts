/**
 * `it.unimore.aimagelab.dental.odontogram@1`: an FDI tooth chart, one status per charted tooth,
 * at patient or study level (a chart describes the mouth, not one image), so it is offered with
 * any modality. Every member of `AnnotationTypePlugin` a form-like type can have is set here; the
 * README's table says what each one does.
 */
import type { AnnotationTypePlugin } from "@yggdrasil/plugin-api";
import type { PluginHost } from "@yggdrasil/plugin-api/author";
import { messages } from "../messages.ts";
import { OdontogramDisplay, OdontogramEditor, OdontogramInput } from "./components.tsx";
import {
  agreement,
  bodyProblems,
  conditionValue,
  configProblems,
  consensus,
  DEFAULT_CONFIG,
  extentOf,
  numberKeys,
  type OdontogramBody,
  type OdontogramConfig,
  overlaps,
  references,
  validate,
} from "./model.ts";

export const ODONTOGRAM_ID = "it.unimore.aimagelab.dental.odontogram";

export function odontogramType(
  h: PluginHost,
): AnnotationTypePlugin<OdontogramBody, OdontogramConfig> {
  return {
    id: ODONTOGRAM_ID,
    version: "1.0.0",
    // The English texts, and the IDs of the plugin's catalog that translate them (1.10.0).
    name: messages.odontogramName.defaultMessage,
    nameId: messages.odontogramName.id,
    ...h.api.typeHelp(messages.odontogramDescription, messages.odontogramExample),
    body: h.api.schemaCheck<OdontogramBody>(`urn:${ODONTOGRAM_ID}:body:1`, bodyProblems),
    config: h.api.schemaCheck<OdontogramConfig>(`urn:${ODONTOGRAM_ID}:config:1`, configProblems),
    defaultConfig: DEFAULT_CONFIG,
    levels: ["patient", "study"],
    selector: { required: false },
    validate,
    conditionValue,
    references,
    numberKeys,
    aggregation: "majority-vote",
    consensus: (bodies, rule) => consensus(bodies, rule),
    agreement,
    extent: { kind: "count", of: extentOf },
    compare: { measure: "overlap", of: (a, b) => overlaps(a, b) },
    input: OdontogramInput,
    display: OdontogramDisplay,
    configEditor: OdontogramEditor,
    // Per status: a written guideline and example images, which the wizard edits and the task
    // panel shows as cards.
    guidelines: h.api.itemGuidelines<OdontogramConfig>("statuses"),
  };
}
