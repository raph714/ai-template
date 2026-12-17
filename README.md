# Site template

A starting point for Firebase Hosting sites: GitHub Actions CI/CD, staging and production deploys, release-please versioning, Firestore rules with a Google-sign-in admin allowlist, and a minimal Cloud Function.

New site? Follow [docs/NEW_SITE_SETUP.md](docs/NEW_SITE_SETUP.md). How the pipeline works: [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md).

## Run locally

```bash
npm ci && npm --prefix functions ci
npm run build
firebase emulators:start --project demo-site
```

`npm run build` renders `public/index.html`; `npm test` runs the tests.

## Contributing (short version)

1. Commit straight to `dev` with a Conventional Commit message (e.g. `feat: add pricing page`).
2. Each push to `dev` deploys to staging.
3. Releases go out when the Release PR on `main` is merged.
