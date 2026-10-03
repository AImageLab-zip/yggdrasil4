# WP-37 · MVP hardening and G2 package

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** all Phase 1 WPs
- **Spec:** §8 (external cryptography review as a release gate), §12 (WCAG 2.2 AA), §18 (gate G2)

## Goal

Prove the MVP end to end, close the gaps, and prepare the package for the external cryptography review. Real patient data stays out until that review passes.

## Scope

- **Golden-path Playwright E2E:**
  - request → approve → wizard → invite;
  - upload DICOM → annotate a classification, a box and a labelmap;
  - processor proposal → accept.
- **Accessibility:** axe on every route; a keyboard-only pass of the golden path.
- **Authorization sweep:** every endpoint × every role, generated from the OpenAPI document.
- **Security checklist:** headers, rate limits, cookie flags, the Origin check, input size limits, dependency audit (pnpm and uv), secrets scan.
- **Performance pass:** upload and view a large CT series; index scale.
- **Crypto-review package** (`docs/security/`):
  - the frozen YGG1 spec;
  - a threat model including the honest limits;
  - a code map;
  - instructions for running the test vectors.
- **README:** update the status.

## Out of scope

The review itself (G2 is external) and Phase 2 features.

## Acceptance

- Everything is green in CI.
- The user has reviewed the package before it goes to reviewers.

## Handoff notes

_To be written by the session that executes this WP._
