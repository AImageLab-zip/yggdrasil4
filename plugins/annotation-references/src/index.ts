/**
 * Annotation types that refer to something outside the answer itself (WP-84): coded terms of a
 * terminology (`ygg.ontology.term`), links between annotations (`ygg.relation.link`) and files
 * attached to a target (`ygg.attachment.file`). Relations and attachments need the host's
 * services (`useAnnotationServices`): the annotations they may link, and file storage.
 */
import {
  type AnnotationTypePlugin,
  itemGuidelines,
  majoritySubset,
  majorityVote,
  type PayloadProblem,
  renamed,
  renamedSet,
  specsSchema,
} from "@yggdrasil/plugin-api";
import type {
  AttachmentFileBody,
  AttachmentFileConfig,
  OntologyTermBody,
  OntologyTermConfig,
  RelationLinkBody,
  RelationLinkConfig,
} from "@yggdrasil/specs";
import { AttachmentEditor, AttachmentInput, MAX_FILES } from "./attachment.tsx";
import { mediaTypeAccepted } from "./files.ts";
import { OntologyTermEditor, OntologyTermInput } from "./ontology.tsx";
import { RelationEditor, RelationInput } from "./relation.tsx";

const selector = { required: false };

/** `ygg.ontology.term@1`: one term of the task's code list, or several when it allows them. */
export const ontologyTerm: AnnotationTypePlugin<OntologyTermBody, OntologyTermConfig> = {
  id: "ygg.ontology.term",
  version: "1.0.0",
  name: "Ontology term",
  body: specsSchema("urn:ygg:schema:types:ygg.ontology.term:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.ontology.term:config:1"),
  levels: ["patient", "study", "series", "asset", "region"],
  selector,
  validate: (body, config) => {
    const known = new Set(config.terms.map((term) => term.id));
    const problems: PayloadProblem[] = body.terms.flatMap((term, index) =>
      known.has(term) ? [] : [{ pointer: `/terms/${index}`, code: "unknown-term" }],
    );
    if (!config.multiple && body.terms.length > 1) {
      problems.push({ pointer: "/terms", code: "too-many" });
    }
    return problems;
  },
  conditionValue: (body) => body.terms,
  references: {
    defined: (config) => config.terms.map((term) => term.id),
    used: (body) => body.terms,
    rename: (body, map) => ({ ...body, terms: renamedSet(body.terms, map) as typeof body.terms }),
  },
  guidelines: itemGuidelines("terms"),
  aggregation: "majority-vote",
  consensus: (bodies, rule, config) => {
    if (rule !== "majority-vote" || bodies.length === 0) return undefined;
    if (config.multiple) {
      const terms = majoritySubset(bodies.map((body) => body.terms));
      return terms.length > 0 ? { terms: terms as OntologyTermBody["terms"] } : undefined;
    }
    const term = majorityVote(bodies.map((body) => body.terms[0] ?? ""));
    return term ? { terms: [term] } : undefined;
  },
  agreement: {
    scale: "set",
    value: (body) => body.terms,
    categories: (config) => config.terms.map(({ id, name }) => ({ id, name })),
  },
  input: OntologyTermInput,
  configEditor: OntologyTermEditor,
};

/** `ygg.relation.link@1`: the reader's typed links between annotations of a patient or study. */
export const relationLink: AnnotationTypePlugin<RelationLinkBody, RelationLinkConfig> = {
  id: "ygg.relation.link",
  version: "1.0.0",
  name: "Relation",
  body: specsSchema("urn:ygg:schema:types:ygg.relation.link:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.relation.link:config:1"),
  // Links join annotations across studies and series: they belong to the patient or the study.
  levels: ["patient", "study"],
  selector,
  validate: (body, config) => {
    const known = new Set(config.relations.map((relation) => relation.id));
    const symmetric = new Set(
      config.relations.filter((relation) => relation.symmetric).map((relation) => relation.id),
    );
    const seen = new Set<string>();
    return body.links.flatMap((link, index): PayloadProblem[] => {
      const pointer = `/links/${index}`;
      if (!known.has(link.relation))
        return [{ pointer: `${pointer}/relation`, code: "unknown-relation" }];
      if (link.from === link.to) return [{ pointer: `${pointer}/to`, code: "self-link" }];
      const ends = symmetric.has(link.relation)
        ? [link.from, link.to].sort().join(">")
        : `${link.from}>${link.to}`;
      const key = `${link.relation}:${ends}`;
      if (seen.has(key)) return [{ pointer, code: "duplicate-link" }];
      seen.add(key);
      return [];
    });
  },
  references: {
    defined: (config) => config.relations.map((relation) => relation.id),
    used: (body) => [...new Set(body.links.map((link) => link.relation))],
    rename: (body, map) => ({
      ...body,
      links: body.links.map((link) => ({
        ...link,
        relation: renamed(link.relation, map),
      })) as typeof body.links,
    }),
  },
  guidelines: itemGuidelines("relations"),
  aggregation: "none",
  input: RelationInput,
  configEditor: RelationEditor,
};

/** `ygg.attachment.file@1`: files attached to a target, each an encrypted derived asset. */
export const attachmentFile: AnnotationTypePlugin<AttachmentFileBody, AttachmentFileConfig> = {
  id: "ygg.attachment.file",
  version: "1.0.0",
  name: "Attachment",
  body: specsSchema("urn:ygg:schema:types:ygg.attachment.file:body:1"),
  config: specsSchema("urn:ygg:schema:types:ygg.attachment.file:config:1"),
  levels: ["patient", "study", "series", "asset"],
  selector,
  validate: (body, config) => {
    const problems: PayloadProblem[] = [];
    if (body.files.length > (config.maxFiles ?? MAX_FILES)) {
      problems.push({ pointer: "/files", code: "too-many" });
    }
    const seen = new Set<string>();
    for (const [index, file] of body.files.entries()) {
      if (seen.has(file.asset))
        problems.push({ pointer: `/files/${index}`, code: "duplicate-file" });
      seen.add(file.asset);
      if (!mediaTypeAccepted(file.mediaType, config.mediaTypes)) {
        problems.push({ pointer: `/files/${index}/mediaType`, code: "media-type" });
      }
    }
    return problems;
  },
  aggregation: "none",
  assets: (body) => body.files.map((file) => file.asset),
  input: AttachmentInput,
  configEditor: AttachmentEditor,
};

export const referenceTypes = [ontologyTerm, relationLink, attachmentFile] as const;
export { MAX_FILES, sizeText } from "./attachment.tsx";
export { mediaTypeAccepted, mediaTypeOf, safeFileName, sizeParts } from "./files.ts";
