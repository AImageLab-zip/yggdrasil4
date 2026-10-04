/** The plugin's ingest worker (spec §5): parse, group and de-identify uploads. */
import { createIngest } from "@yggdrasil/ingest";
import { serveIngest } from "@yggdrasil/plugin-api";
import { IMAGE2D_INGEST } from "./ingest.ts";

serveIngest(createIngest(IMAGE2D_INGEST));
