/** The plugin's ingest worker (spec §5): read and de-identify uploaded recordings. */
import { createIngest } from "@yggdrasil/ingest";
import { serveIngest } from "@yggdrasil/plugin-api";
import { SIGNAL_INGEST } from "./ingest.ts";

serveIngest(createIngest(SIGNAL_INGEST));
