/** Failure codes from specs/ygg1 §5. Every failure is fatal. */
export type Ygg1ErrorCode = "invalid-argument" | "malformed" | "authentication-failed" | "rejected";

export class Ygg1Error extends Error {
  readonly code: Ygg1ErrorCode;

  constructor(code: Ygg1ErrorCode, message: string) {
    super(message);
    this.name = "Ygg1Error";
    this.code = code;
  }
}

export function invalidArgument(message: string): Ygg1Error {
  return new Ygg1Error("invalid-argument", message);
}

export function malformed(message: string): Ygg1Error {
  return new Ygg1Error("malformed", message);
}

export function authenticationFailed(message: string): Ygg1Error {
  return new Ygg1Error("authentication-failed", message);
}

export function rejected(message: string): Ygg1Error {
  return new Ygg1Error("rejected", message);
}
