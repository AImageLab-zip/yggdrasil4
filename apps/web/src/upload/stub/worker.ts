/** The stub ingest worker (tests only; see `stub.ts`). */
import { serveIngest } from "@yggdrasil/plugin-api";
import { createStubIngest } from "./stub.ts";

serveIngest(createStubIngest());
