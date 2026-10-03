import sodium from "libsodium-wrappers";

let initialised = false;

/** Initialises libsodium. Await it once before calling any other function of this package. */
export async function ready(): Promise<void> {
  await sodium.ready;
  initialised = true;
}

export function lib(): typeof sodium {
  if (!initialised) {
    throw new Error("@yggdrasil/crypto: await ready() before use");
  }
  return sodium;
}
