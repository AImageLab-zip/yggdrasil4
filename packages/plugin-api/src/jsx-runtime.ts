/**
 * A JSX runtime for catalog plugins (`jsxImportSource: "@yggdrasil/plugin-api"`, WP-103): JSX
 * compiles to calls into the host's React (`host().jsxRuntime`), so a plugin's elements are the
 * app's elements and its bundle holds no React. Only for plugins built on their own: the app's
 * built-in plugins import React directly.
 */
import type * as React from "react";
import { host } from "./author.ts";

export type { JSX } from "react/jsx-runtime";

const FRAGMENT = Symbol.for("yggdrasil.plugin.fragment");

/** `<>…</>`: the host's `Fragment` once rendered. */
export const Fragment = FRAGMENT as unknown as typeof React.Fragment;

type Type = React.ElementType;

const resolve = (type: unknown): Type =>
  (type === FRAGMENT ? host().jsxRuntime.Fragment : type) as Type;

export function jsx(type: unknown, props: unknown, key?: React.Key): React.ReactElement {
  return host().jsxRuntime.jsx(resolve(type), props, key);
}

export function jsxs(type: unknown, props: unknown, key?: React.Key): React.ReactElement {
  return host().jsxRuntime.jsxs(resolve(type), props, key);
}

/** Development builds (Vitest) compile to `jsxDEV`. */
export function jsxDEV(type: unknown, props: unknown, key?: React.Key): React.ReactElement {
  return jsx(type, props, key);
}
