# Contributing to URJARVIS

English | [中文](CONTRIBUTING.zh.md)

Thank you for contributing to **URJARVIS (贾维斯)**! We welcome bug reports, pull requests, Cordis plugins, workstation bridges, and documentation translations from the community.

## Ways to Contribute

- **Report bugs & propose features**: Open an issue on [GitHub Issues](https://github.com/wukonai/urjarvis/issues) with reproduction steps, platform details, and expected behavior.
- **Submit pull requests**: Fix bugs, improve cross-computer dispatch, add model or tool integrations, or refine UI/UX across Desktop, Web, and CLI.
- **Build & share plugins**: Extend URJARVIS through Cordis extension points and tag community plugins with `urjarvis-plugin` or `dsh-plugin` on GitHub.
- **Improve translations**: Keep our 12-language `README` files and bilingual documentation accurate and idiomatic.

## Local Development Workflow

Install dependencies, build workspace artifacts, and run checks before opening a pull request:

```sh
pnpm install
pnpm run build
pnpm run lint
pnpm exec vitest run packages/jarvis apps/desktop/tests/jarvis-brand.spec.ts
```

If you modify `jarvis/winbridge/`, also run the Go test suite:

```sh
cd jarvis/winbridge && GOOS=windows GOARCH=amd64 go vet ./...
```

## Pull Request Guidelines

- Keep pull requests focused on one logical change and include unit tests for changed behavior.
- Never commit API keys, private IP addresses, credentials, or session logs.
- Ensure bilingual `.md` / `.zh.md` pairs stay structurally aligned and pass `pnpm run verify-translation-pairing`.
- By submitting a contribution, you agree that your work is licensed under the repository's [MIT License](LICENSE) (or Apache-2.0 for changes inside `jarvis/bot/`).
