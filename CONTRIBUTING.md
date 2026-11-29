# Contributing

Thanks for helping improve Sentry. This page explains how to set up the project, make a change and open a pull
request.

## Set up

You need Node.js 22 or newer and pnpm 9.12.3.

```text
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @qa/desktop dev:electron
```

The runtime needs a Linux environment: WSL2 with Ubuntu on Windows, with systemd user services, bubblewrap and
socat. The [Desktop README](apps/desktop/README.md) describes the development setup in detail.

## Make a change

1. Branch from `dev`; see [branching and review](docs/development/branching.md). Pull requests go into `dev`,
   and `dev` is merged into `main` for each release.
2. Keep each pull request to one change, and update the documentation it affects.
3. Run the [tests and static checks](docs/development/testing.md) that fit the change:

   ```text
   pnpm format:check
   pnpm lint
   pnpm typecheck
   pnpm test
   ```

4. In the pull request, describe what you changed and what you tested, including any tests that were skipped on
   your platform.

Runs against real AI providers cost money, so automated tests never call them. Don't add tests that do.

## Further reading

- [Architecture](docs/architecture/README.md)
- [Security and threat model](docs/security/V1_THREAT_MODEL.md)
- [Release procedure](docs/releases/RELEASE_CHECKLIST.md)
