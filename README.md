# Yggdrasil

**Yggdrasil by AImageLab** is an open-source, patient-centred platform to collect, view, annotate, process and export 2D and 3D medical images. Files are de-identified and end-to-end encrypted in the browser, so the hosting operator stores only ciphertext.

> **Status: MVP complete, awaiting the external cryptography review (gate G2).** Yggdrasil 4 is a from-scratch rewrite; its Phase 1 (the MVP) is built and tested end to end. Nothing here is ready for patient data: until the external cryptography review passes and its findings are fixed, only public or synthetic datasets may be used. The review package is in [docs/security/](docs/security/README.md).

## How it works

- **The manifest is the product.** A project's versioned JSON manifest decides which modalities, annotation tasks, processors and guides appear.
- **Zero-knowledge by default.** De-identification and encryption run on the uploader's device. The server keeps ciphertext, wrapped keys and a documented list of plaintext metadata.
- **Everything is a plugin.** Modalities, annotation types, processors and exporters share one public contract.
- **Machines are annotators too.** External processors pull jobs over HTTPS, decrypt only what they are granted, and post results as proposals.

The full specification is in [docs/spec/yggdrasil-4-platform-specification.md](docs/spec/yggdrasil-4-platform-specification.md).

## Repository

| Path | Contents |
| --- | --- |
| `apps/api` | Python FastAPI server (metadata, wrapped keys, presigned URLs) |
| `apps/web` | React + TypeScript single-page app |
| `apps/landing` | Landing page and documentation site (Astro + Starlight) |
| `packages/`, `plugins/`, `specs/`, `sdk/` | Shared libraries, plugins, public contracts and the processor SDK (built work package by work package) |
| `deploy/` | Docker Compose files and service configuration |
| `docs/` | Specification, architecture decisions, the implementation plan and the security review package |

## Development

Prerequisites: Node 26, pnpm 12, [uv](https://docs.astral.sh/uv/), Docker with Compose.

```bash
make setup     # install JS and Python dependencies
make dev-up    # start Postgres, Garage (S3) and Mailpit
make check     # lint, type-check and test everything
make dev-api   # API on http://127.0.0.1:8000
make dev-web   # web app on http://127.0.0.1:5173
```

The implementation plan and its progress are tracked in [docs/plan/README.md](docs/plan/README.md). See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

[AGPL-3.0-only](LICENSE). Contributions are accepted under the [Developer Certificate of Origin](https://developercertificate.org/); there is no CLA and no dual licensing.

Developed by [AImageLab](https://aimagelab.unimore.it), University of Modena and Reggio Emilia.
