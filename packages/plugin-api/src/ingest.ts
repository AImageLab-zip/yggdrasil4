/**
 * The two ends of an ingest worker (`IngestPipeline`): the plugin's worker serves its pipeline,
 * the upload orchestrator talks to each worker it starts.
 */
import type { IngestPipeline } from "./modality.ts";
import { type Endpoint, expose, type Remote, wrap } from "./rpc.ts";

/** Serves `pipeline` from inside an ingest worker; call it once in the worker's module. */
export function serveIngest(
  pipeline: IngestPipeline,
  endpoint: Endpoint = self as unknown as Endpoint,
): void {
  expose(pipeline, endpoint);
}

/** The pipeline served by an ingest worker that `ModalityPlugin.ingest` started. */
export function ingestClient(worker: Endpoint): Remote<IngestPipeline> {
  return wrap<IngestPipeline>(worker);
}
