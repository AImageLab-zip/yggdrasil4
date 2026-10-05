import type { APIRoute } from "astro";
// The mark has one source: docs/brand/logo.svg.
import logo from "../../../../docs/brand/logo.svg?raw";

export const GET: APIRoute = () =>
  new Response(logo, { headers: { "Content-Type": "image/svg+xml" } });
