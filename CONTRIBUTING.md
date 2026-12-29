# Contributing

Use the Node version in `.node-version` and the pnpm version in `package.json`. Install with `pnpm install --frozen-lockfile`. Run `pnpm verify` for formatting, type-aware lint, strict TypeScript checks, the test suite, CLI compilation and the documentation build. Use `node --test tests/<file>.test.ts` for a focused test.

The CLI in `src/cli.ts` dispatches to Git and forge controllers. Native Source integration lives in `integrations/source/` and `.source/`. Maintain the GitHub consumer interface where callers pin released workflows. Release planning and Markdown rendering share a pure implementation in `src/release/core.ts`. Version adapters plan file changes before the controller writes them. Registry publication verifies and reuses an existing image by digest.

Tests use temporary Git repositories, controlled GitHub responses and synthetic registry data. Never use a production credential or publish a release to exercise local tests.

Open development PRs in Source. Use the scoped conventional title required by
[AGENTS.md](AGENTS.md). Add a `Required action:` line to the description when
release readers need to act. See [provider examples](docs/examples/README.md).
