/**
 * Device approval, the page's side (specs/ygg1 §11.6): the API calls of both devices. The crypto
 * worker holds the ephemeral keys, draws the nonce and checks the commitment; the page only
 * relays what the server stores, which is public values and one HPKE ciphertext.
 */
import { api, type Schemas, unwrap } from "../api/client.ts";
import { fromBase64, toBase64 } from "../crypto/keys.ts";

export interface Approval {
  readonly id: string;
  readonly code: string;
  readonly commitment: Uint8Array;
  readonly nonce: Uint8Array | null;
  readonly publicKey: Uint8Array | null;
  readonly wrapped: Uint8Array | null;
  /** This session asked for it (the new device). */
  readonly mine: boolean;
  readonly expiresAt: string;
}

function fromApi(approval: Schemas["DeviceApproval"]): Approval {
  return {
    id: approval.id,
    code: approval.code,
    commitment: fromBase64(approval.commitment),
    nonce: approval.nonce ? fromBase64(approval.nonce) : null,
    publicKey: approval.publicKey ? fromBase64(approval.publicKey) : null,
    wrapped: approval.wrapped ? fromBase64(approval.wrapped) : null,
    mine: approval.mine,
    expiresAt: approval.expiresAt,
  };
}

/** The code as people read it: two groups of four. */
export function formatCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** The link the new device's QR code carries: the trusted device's Security page, with the code. */
export function approvalLink(code: string): string {
  return `${window.location.origin}/account/security?approve=${encodeURIComponent(code)}`;
}

export async function createApproval(id: string, commitment: Uint8Array): Promise<Approval> {
  const body = { id, commitment: toBase64(commitment) };
  return fromApi(unwrap(await api.POST("/v1/me/device-approvals", { body })));
}

export async function lookupApproval(code: string): Promise<Approval> {
  const body = { code };
  return fromApi(unwrap(await api.POST("/v1/me/device-approvals/lookup", { body })));
}

export async function getApproval(id: string): Promise<Approval> {
  const params = { path: { approval_id: id } };
  return fromApi(unwrap(await api.GET("/v1/me/device-approvals/{approval_id}", { params })));
}

export async function sendNonce(id: string, nonce: Uint8Array): Promise<Approval> {
  const params = { path: { approval_id: id } };
  const body = { nonce: toBase64(nonce) };
  return fromApi(
    unwrap(await api.POST("/v1/me/device-approvals/{approval_id}/nonce", { params, body })),
  );
}

export async function revealKey(id: string, publicKey: Uint8Array): Promise<Approval> {
  const params = { path: { approval_id: id } };
  const body = { publicKey: toBase64(publicKey) };
  return fromApi(
    unwrap(await api.POST("/v1/me/device-approvals/{approval_id}/reveal", { params, body })),
  );
}

export async function sendKey(id: string, wrapped: Uint8Array): Promise<Approval> {
  const params = { path: { approval_id: id } };
  const body = { wrapped: toBase64(wrapped) };
  return fromApi(
    unwrap(await api.POST("/v1/me/device-approvals/{approval_id}/approve", { params, body })),
  );
}

export async function cancelApproval(id: string): Promise<void> {
  const params = { path: { approval_id: id } };
  await api.DELETE("/v1/me/device-approvals/{approval_id}", { params });
}
