/** The plugin's ingest worker (spec §5): read and de-identify uploaded meshes. */
import { createIngest } from "@yggdrasil/ingest";
import { serveIngest } from "@yggdrasil/plugin-api";
import { MESH_INGEST } from "./ingest.ts";

serveIngest(createIngest(MESH_INGEST));
