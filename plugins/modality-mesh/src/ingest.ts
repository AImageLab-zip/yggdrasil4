import type { IngestConfig } from "@yggdrasil/ingest/accept";

/** What the plugin ingests: surface meshes in STL (binary or ASCII), PLY and OBJ files. */
export const MESH_INGEST: IngestConfig = { formats: ["stl", "ply", "obj"], dicomModalities: [] };
