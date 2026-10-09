# Yggdrasil

**Yggdrasil by AImageLab** is an open-source, patient-centred platform to collect, view, annotate, process and export 2D and 3D medical images. Files are de-identified and end-to-end encrypted in the browser, so the hosting operator stores only ciphertext.

> **Status: Phase 1b complete, awaiting the external cryptography review (gate G2).** Yggdrasil 4 is a from-scratch rewrite. Its MVP (Phase 1) and the pre-review hardening and completion (Phase 1b: the internal security review's fixes, YGG1 1.1, autosave everywhere, export, and the Phase 1 follow-ups) are built and tested end to end. Nothing here is ready for patient data: until the external cryptography review passes and its findings are fixed, only public or synthetic datasets may be used. The review package is in [docs/security/](docs/security/README.md); the next step is G2, which is in the owner's hands ([docs/plan/README.md](docs/plan/README.md), "Owner's actions").

## How it works

- **The manifest is the product.** A project's versioned JSON manifest decides which modalities, annotation tasks, processors and guides appear.
- **Zero-knowledge by default.** De-identification and encryption run on the uploader's device. The server keeps ciphertext, wrapped keys and a documented list of plaintext metadata.
- **Everything is a plugin.** Modalities, annotation types, processors and exporters share one public contract.
- **Machines are annotators too.** External processors pull jobs over HTTPS, decrypt only what they are granted, and post results as proposals.
- **Work saves itself.** Every answer, shape and stroke autosaves, encrypted, to the device and then to the server; there is no Save button.
- **Export on purpose.** Project admins export a chosen subset as a plain zip that an export worker the project trusts packages, behind a link that expires.

The full specification is in [docs/spec/yggdrasil-4-platform-specification.md](docs/spec/yggdrasil-4-platform-specification.md).

## Repository

| Path | Contents |
| --- | --- |
| `apps/api` | Python FastAPI server (metadata, wrapped keys, presigned URLs) |
| `apps/web` | React + TypeScript single-page app |
| `apps/landing` | Landing page and documentation site (Astro + Starlight) |
| `packages/`, `plugins/`, `specs/`, `sdk/` | Shared libraries, plugins, public contracts and the processor SDK (built work package by work package) |
| `deploy/` | Docker Compose files, service configuration, the smoke suite, the restore drill and the reproducibility check |
| `docs/` | Specification, architecture decisions, the implementation plan and the security review package |

## Development

Prerequisites: Node 26, pnpm 12, [uv](https://docs.astral.sh/uv/), Docker with Compose.

```bash
make setup     # install JS and Python dependencies
make dev-up    # start Postgres, Garage (S3) and Mailpit
make check     # lint, type-check and test everything
make dev-api   # API on http://127.0.0.1:8000
make dev-web   # web app; open http://localhost:5173 (passkeys need a host name)
make seed      # an encrypted demo project with synthetic images (after dev-up)
make e2e       # the browser suite (after dev-up)
```

The implementation plan and its progress are tracked in [docs/plan/README.md](docs/plan/README.md). See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

[AGPL-3.0-only](LICENSE). Contributions are accepted under the [Developer Certificate of Origin](https://developercertificate.org/); there is no CLA and no dual licensing.

Developed by [AImageLab](https://aimagelab.unimore.it), University of Modena and Reggio Emilia.
