/**
 * A small typed RPC over `postMessage`, between the page and its workers: the crypto worker
 * (`apps/web/src/crypto/`) and modality plugins' ingest workers (`IngestPipeline`).
 *
 * The worker `expose`s an object of functions; the page `wrap`s the worker into an object with
 * the same functions, each returning a promise. Arguments and results travel by structured
 * clone (so `Uint8Array`, `Map` and non-extractable `CryptoKey`s work); `transfer` moves buffers
 * instead of copying them. Errors cross as `RpcError`s that keep the thrower's `code`.
 */

/** Exposed functions; parameters are `never[]` so that every function signature fits. */
export type Handlers = Record<string, (...args: never[]) => unknown>;

/** The page's view of exposed handlers: the same functions, asynchronous. */
export type Remote<H extends Handlers> = {
  readonly [K in keyof H]: (...args: Parameters<H[K]>) => Promise<Awaited<ReturnType<H[K]>>>;
};

/** Either side of a `MessageChannel`, a `Worker`, or a worker's global scope. */
export interface Endpoint {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  addEventListener(type: "error" | "messageerror", listener: (event: Event) => void): void;
  start?: () => void;
}

interface Request {
  readonly id: number;
  readonly method: string;
  readonly args: unknown[];
}

type Response =
  | { readonly id: number; readonly ok: true; readonly value: unknown }
  | {
      readonly id: number;
      readonly ok: false;
      readonly error: { name: string; message: string; code: string };
    };

/** A failure on the other side. `code` is the thrower's `code` (a YGG1 code, `locked`, …). */
export class RpcError extends Error {
  readonly code: string;

  constructor(code: string, message: string, name = "RpcError") {
    super(message);
    this.name = name;
    this.code = code;
  }
}

const transfers = new WeakMap<object, Transferable[]>();

/** Marks `value` (an argument or a result) to be sent with `transferables` moved, not copied. */
export function transfer<T extends object>(value: T, transferables: Transferable[]): T {
  transfers.set(value, transferables);
  return value;
}

function transferablesOf(values: readonly unknown[]): Transferable[] {
  return values.flatMap((value) =>
    typeof value === "object" && value !== null ? (transfers.get(value) ?? []) : [],
  );
}

function serializeError(error: unknown): { name: string; message: string; code: string } {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return {
      name: error.name,
      message: error.message,
      code: typeof code === "string" ? code : "internal",
    };
  }
  return { name: "Error", message: String(error), code: "internal" };
}

/**
 * Serves `handlers` on `endpoint`. Calls wait for `ready` first, so the worker can start
 * listening at once and still finish its initialisation before handling anything.
 */
export function expose(handlers: Handlers, endpoint: Endpoint, ready?: Promise<unknown>): void {
  endpoint.addEventListener("message", (event: MessageEvent) => {
    const { id, method, args } = event.data as Request;
    void (async (): Promise<Response> => {
      try {
        await ready;
        const handler = Object.hasOwn(handlers, method) ? handlers[method] : undefined;
        if (!handler) throw new RpcError("unknown-method", `no method ${method}`);
        return { id, ok: true, value: await handler(...(args as never[])) };
      } catch (error) {
        return { id, ok: false, error: serializeError(error) };
      }
    })().then((response) => {
      const value = response.ok ? [response.value] : [];
      endpoint.postMessage(response, transferablesOf(value));
    });
  });
  endpoint.start?.();
}

/** The handlers served on `endpoint`, as asynchronous functions. */
export function wrap<H extends Handlers>(endpoint: Endpoint): Remote<H> {
  let next = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();

  endpoint.addEventListener("message", (event: MessageEvent) => {
    const response = event.data as Response;
    const call = pending.get(response.id);
    if (!call) return;
    pending.delete(response.id);
    if (response.ok) call.resolve(response.value);
    else
      call.reject(new RpcError(response.error.code, response.error.message, response.error.name));
  });
  // A worker that fails to load or to deserialize a message would leave calls hanging.
  const failAll = (event: Event) => {
    const detail = event instanceof ErrorEvent ? event.message : event.type;
    for (const call of pending.values()) call.reject(new RpcError("worker-failed", detail));
    pending.clear();
  };
  endpoint.addEventListener("error", failAll);
  endpoint.addEventListener("messageerror", failAll);
  endpoint.start?.();

  return new Proxy({} as Remote<H>, {
    get(_, method) {
      if (typeof method !== "string" || method === "then") return undefined;
      return (...args: unknown[]) =>
        new Promise((resolve, reject) => {
          const id = next++;
          pending.set(id, { resolve, reject });
          const request: Request = { id, method, args };
          endpoint.postMessage(request, transferablesOf(args));
        });
    },
  });
}
