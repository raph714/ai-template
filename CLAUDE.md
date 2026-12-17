# Working on this repo

## Git: commit straight to `dev`

Claude is the only one writing code here. By default:

- Commit to `dev` and push to `origin dev`. Don't create feature branches or PRs, even if the session was given its own working branch.
- This is the repo owner's standing permission to push to `dev`.
- Use another branch, or open a PR, only when the owner asks for it in the conversation.
- Never push to `main`. Releases go out by merging the Release PR (see [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md)).
- Write every commit message as a Conventional Commit (`feat:`, `fix:`, `docs:`, ...). There's no PR title check, and release-please reads these messages.
- Every push to `dev` deploys to staging.

See [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) for CI/CD and hosting, and [docs/EVENT_DATA_SPEC.md](docs/EVENT_DATA_SPEC.md) for the event data plan.

## Replies

Keep updates short. After changing a doc or code, a line or two on what changed is enough; the owner reads the diff.

Don't end with to-dos, setup reminders or checklists for the owner. If something isn't set up, it will fail and the owner will ask.
