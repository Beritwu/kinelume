# Contributing to kinelume

Contributions to the engine, workbench, documentation, examples, and asset library are welcome.

## Set up the project

Follow [Getting started](./docs/getting-started.md) or [安装与接入](./docs/getting-started.zh-CN.md)
for the Node.js version, media tools, persistent data directory, and MCP client setup.

From the repository root:

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm run dev:doctor
```

## Find the right place

| Contribution                                     | Location                                                                               |
| ------------------------------------------------ | -------------------------------------------------------------------------------------- |
| MCP server, workbench, and render API            | [`apps/`](./apps/)                                                                     |
| Engine, renderers, storage, and shared contracts | [`packages/`](./packages/)                                                             |
| Setup and usage documentation                    | [`docs/`](./docs/), [`README.md`](./README.md), [`README.zh-CN.md`](./README.zh-CN.md) |
| Reusable visual packages and director skills     | [kinelume-assets](https://github.com/Beritwu/kinelume-assets)                          |
| Reproducible rendering and integration checks    | [`e2e/`](./e2e/)                                                                       |

Keep the English and Chinese setup instructions aligned when changing installation steps.
For asset contributions, include the source, license, parameters, and reproduction instructions.
Record verification results separately from file hashes.

## Report a problem

Open an [issue](https://github.com/Beritwu/kinelume/issues) with:

- The release version or commit, operating system, Node.js version, and MCP client.
- The steps to reproduce, expected result, and actual result.
- Relevant logs and a small example project or scene when available.
- Renderer and media-tool versions for rendering problems; screenshots or a short clip for visual issues.

Remove credentials and private project content from shared logs and examples.

## Prepare a pull request

Explain the problem, the resulting behavior, and how you checked the change. Include a screenshot or
rendered sample when the visible output changes. Keep the change focused so it can be reviewed with
its supporting evidence.

For Markdown, configuration, and code formatting:

```bash
pnpm run format:changed
```

Run the relevant checks for the code you changed. The repository also provides the shared local and
CI verification entry point:

```bash
pnpm run ci:verify
```

This full command includes real rendering and integration checks. It requires the configured media
toolchain and companion asset catalog used by [CI](./.github/workflows/ci.yml). In the pull request,
state which checks you ran and any environment requirements that prevented a check from running.

## License

The project uses [Apache License 2.0](./LICENSE). Keep applicable copyright and attribution notices
with contributed code and assets; third-party material keeps its own license. See [NOTICE](./NOTICE).
