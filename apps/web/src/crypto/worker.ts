/** The crypto worker: the only place private keys exist in the browser (architecture §4.7). */
import { ready } from "@yggdrasil/crypto";
import { type Endpoint, expose } from "@yggdrasil/plugin-api/rpc";
import { createKeyService } from "./service.ts";

// The worker's global scope receives calls and answers them.
expose(createKeyService(), self as unknown as Endpoint, ready());
