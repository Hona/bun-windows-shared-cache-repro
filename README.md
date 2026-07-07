# Windows parallel install repro

Reproduction for [oven-sh/bun#28062](https://github.com/oven-sh/bun/issues/28062), with npm and pnpm controls.

The harness starts independent projects concurrently against one cold shared cache or store. It uses no workspace, shared lockfile, lifecycle scripts, or shared `node_modules` directory.

Environment:

- Windows `10.0.26200.8737`
- Bun `1.3.14+0d9b296af`
- npm `11.11.0`
- pnpm `11.10.0` through Corepack

Generic fixture:

```json
{
  "dependencies": {
    "express": "5.1.0",
    "lodash": "4.17.21",
    "zod": "4.1.8"
  }
}
```

## Run

Requires Node.js plus the package managers being tested.

```sh
node stress.mjs bun 5 8 generic
node stress.mjs npm 5 8 generic
node stress.mjs pnpm-corepack 5 8 generic
```

Arguments are `<manager> <rounds> <parallel installs> <fixture>`. Managers are `bun`, `npm`, `pnpm`, `pnpm-corepack`, or `all`. Fixtures are `generic` or `original`.

Every round creates a new shared cache/store and separate project directories. Successful exit codes are additionally checked for an installed package manifest. Failure output and a JSON summary are written under `work/`.

## Results

| Manager | Attempts | Failures |
| --- | ---: | ---: |
| Bun 1.3.14 | 32 | 32 |
| npm 11.11.0 | 40 | 0 |
| pnpm 11.10.0 | 40 | 0 |

The Bun command was stopped after four complete rounds because all 32 installs had already failed and the run exceeded five minutes. Failures were package-cache publication races such as `ENOTEMPTY` while moving a package into the cache and `ENOENT` while reopening a cache package/version directory.

The issue's original `@opencode-ai/plugin@1.2.25` fixture was also run with two concurrent installs over 10 cold-cache rounds:

| Manager | Installs | Failures |
| --- | ---: | ---: |
| Bun 1.3.14 | 20 | 7 |
| npm 11.11.0 | 20 | 0 |
| pnpm 9.14.4 | 20 | 0 |

An older pnpm 9.14.4 eight-way generic run stalled under store contention. Current pnpm 11.10.0 completed the same 40-install test without failures.

## Interpretation

Windows has stricter directory replacement and sharing behavior than POSIX, but process-safe cache publication is possible. npm uses a lockless, content-addressable cache designed to tolerate process races, while pnpm links from a content-addressable store. Bun's failures occur when concurrent processes race to publish the same extracted package directory.
