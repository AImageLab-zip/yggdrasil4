# Contributing to Yggdrasil

Thank you for helping. This file covers the workflow; [docs/architecture.md](docs/architecture.md) holds the technical decisions every change must respect.

## Setup

Prerequisites: Node 26, pnpm 12, [uv](https://docs.astral.sh/uv/), Docker with Compose.

```bash
make setup    # pnpm install + uv sync
make dev-up   # Postgres 17, Garage (S3) and Mailpit on 127.0.0.1
make check    # what CI runs: lint, type-check, tests
```

`make help` lists every target. Development-only service credentials live in `deploy/dev.env`.

## Workflow

- Work is organised in work packages (WPs) listed in [docs/plan/README.md](docs/plan/README.md). One WP is one branch (`wp/NN-short-name`) and one pull request.
- A pull request merges (squash) only when CI is green. Never merge a red build.
- Keep pull requests focused on their WP. Record deviations from the plan or from `docs/architecture.md` in the WP's handoff notes, with the reason.

## Developer Certificate of Origin

Every commit must be signed off, certifying the [Developer Certificate of Origin](https://developercertificate.org/):

```bash
git commit -s -m "wp-07: add OTP sign-in screen"
```

This appends `Signed-off-by: Your Name <you@example.org>`. CI rejects pull requests with unsigned commits. In this project "signed" always means this DCO sign-off; GPG signatures are optional. There is no CLA: contributions are licensed under AGPL-3.0-only.

## Code standards

- **TypeScript:** strict mode, Biome formatting and linting (`make fmt`).
- **Python:** typed code checked by `mypy --strict`, formatted and linted with ruff.
- **Tests:** every behaviour change comes with tests. Tests run against the real services from `deploy/compose.dev.yml`, never SQLite or mocked storage.
- **Privacy invariants:** plaintext patient data and private keys never reach the server, and the server stores only the metadata listed in spec §4. See [docs/architecture.md](docs/architecture.md).
- **User-facing text:** short, literal and technical ("Upload 3 series"). All strings go through the i18n message catalogs.
- **Cryptography:** only audited libraries. Nothing hand-rolled.

## Reporting security issues

Do not open public issues for vulnerabilities. Follow [SECURITY.md](SECURITY.md).
