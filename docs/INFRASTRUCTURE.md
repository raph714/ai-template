# Infrastructure and release pipeline

**In short:** two long-lived branches (`dev` → `main`), Conventional Commits, **GitHub Actions** for CI/CD, **release-please** for versions and changelogs, and **Firebase Hosting** in a single Firebase project, with staging as a long-lived preview channel.

```
 feature/*  ──PR──▶  dev  ──────────────▶  main  ─────────────▶  tag vX.Y.Z
     │                │                     │                       │
  preview URL      CI + deploy to        release-please          build once → "release" channel
  per PR           "staging" channel     opens "Release PR"      → smoke test → clone to live
                                         (version + changelog)
```

## 1. Branching model

| Branch | Purpose |
|--------|---------|
| `main` | What is live in production. Always releasable. |
| `dev` | Default branch; integration; auto-deploys to staging. |
| `feature/*`, `fix/*` | Optional short-lived branches off `dev`, only when asked for. |

Branch rules (required PRs and checks) need a paid GitHub plan on a private repo, so they aren't enabled. The process below is by convention.

- **Default: commit straight to `dev`.** Claude is the only one writing code, so work goes directly onto `dev` with Conventional Commit messages, and each push deploys to staging. There are no PRs into `dev` by default, so there are no per-PR preview URLs or PR title checks either. See `CLAUDE.md`.
- When a feature branch is asked for, open a PR into `dev` and **squash merge** it, so the PR becomes one Conventional Commit.
- Promote `dev` → `main` with a PR titled e.g. `chore: promote dev to main`, using a **merge commit** so `main` keeps the individual commits that release-please reads.
- After a release, merge `main` back into `dev` so `dev` has the release commit and changelog.
- Hotfixes: branch from `main`, PR into `main`, then merge `main` back into `dev`.

## 2. Commits and versions

- **[Conventional Commits](https://www.conventionalcommits.org/)**: `feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `perf:`, `test:`, `ci:`; `feat!:` or a `BREAKING CHANGE:` footer for major bumps. Checked on PR titles; for direct commits to `dev`, the commit message itself must follow the format.
- **[SemVer](https://semver.org/)** tags: `vMAJOR.MINOR.PATCH`. Before 1.0, a `feat` bumps the minor version.

## 3. Releases: release-please

[release-please](https://github.com/googleapis/release-please-action) runs on every push to `main` and is pinned to `target-branch: main` (the repo's default branch is `dev`). It keeps an open **Release PR** that bumps the version and updates `CHANGELOG.md`. Merging that PR creates the tag and GitHub Release and starts the production deploy.

It uses `release-type: simple` for now; switch to `node` once there is a `package.json`. Only `feat:`, `fix:` and `perf:` commits trigger a release.

## 4. Workflows (`.github/workflows/`)

| Workflow | Trigger | What it does |
|----------|---------|--------------|
| `ci.yml` | PRs to `dev`/`main` (except the Release PR, which only changes `CHANGELOG.md` and the version manifest), merge queue | PR-title check; install, test, build the page (`.github/actions/build`); `firebase deploy --except hosting --dry-run` (rules, indexes, Functions) |
| `preview.yml` | PRs into `dev` | Deploys to a Firebase **preview channel** (expires in 7 days) and comments the URL |
| `deploy-staging.yml` | Push to `dev` | Builds and deploys to the `staging` preview channel (30-day expiry, reset on every deploy), then smoke-tests it |
| `release-please.yml` | Push to `main` | Maintains the Release PR; on release, calls `deploy-production.yml` |
| `deploy-production.yml` | Called on release, or run by hand with a tag | Builds the tag **once**, deploys it to a `release` preview channel, smoke-tests it, runs `firebase deploy --except hosting` (rules, indexes, Functions), then `firebase hosting:clone`s that exact release to live. If the smoke test fails, live is untouched |

Practices:

- **Least-privilege tokens:** `permissions: {}` at the top of every workflow; each job asks only for what it needs.
- **Actions pinned to commit SHAs**, with the version in a comment. Dependabot updates them weekly.
- **One deploy key:** previews, staging and production share one Firebase service account (project the Firebase project (`FIREBASE_PROJECT_ID`)), stored as a repo secret. The `production` environment gates production deploys: from `main` only, with a required reviewer's approval.
- **Deploy switch:** deploy jobs only run while the repo variable `FIREBASE_DEPLOY_ENABLED` is `true`. Setup for a new site is in [NEW_SITE_SETUP.md](NEW_SITE_SETUP.md).
- **Smoke tests** retry for up to a minute, since new preview channels return 404 for a few seconds after deploy.
- **Rollback:** in the Firebase console (Hosting → release history), or re-run *Deploy production* with an earlier tag.
- **Credentials:** one service-account JSON key (`FIREBASE_SERVICE_ACCOUNT`) for every deploy. In Google Cloud IAM the account (`github-action-…@<project>.iam.gserviceaccount.com`) has **Firebase Admin**, **Service Account User** (needed for Functions) and **Secret Manager Admin** (so deploys can read the Functions secrets, such as `META_IG_TOKEN`, and let the functions read them). Keyless sign-in (Workload Identity Federation) is a possible later upgrade.
- **Adding Firebase products:** add them to `firebase.json` (e.g. `functions`, `storage`, Firestore `indexes`); release deploys pick them up with no workflow changes. Functions need the Blaze plan.

## 5. Dependencies and security

- **Dependabot** for GitHub Actions now; add `npm` once there is a `package.json`.
- CodeQL, secret-scanning push protection, dependency review and artifact attestations need paid GitHub security features for **private** repos. Turn them on if the repo goes public or the plan includes them.

## 6. Hosting: Firebase Hosting

- **One Firebase project:** the Firebase project (`FIREBASE_PROJECT_ID`). Production is the live site (the custom domain and `<project>.web.app`). The project ID lives in the repo variable `FIREBASE_PROJECT_ID` and `.firebaserc`.
- **Staging and previews** are preview channels on the same site. Their URLs look like `<project>--staging-<random>.web.app`; find them on the workflow run in the Actions tab or under Hosting in the Firebase console.
- **Caveat:** previews and staging use the same Firestore, Auth and Functions as production. Point them at test data (or the Firebase emulators) before they write anything real.
- **Feature flags:** to ship unfinished features to production but keep them hidden, use Firebase Remote Config once the app has features to gate.
- `firebase.json` serves `public/`. `public/index.html` isn't in git: `npm run build` renders it from `public/index.template.html` (see `scripts/build-site.mjs`).
- Free Spark plan covers 10 GB storage and 10 GB/month transfer; preview channels expire after 7 days by default (max 30).

## 7. Admin dashboard and permissions

- **URL:** `/admin` (`public/admin/`). Not linked from the site; `noindex` header and meta tag.
- **Sign-in:** Google, through Firebase Auth (`signInWithPopup`). The page loads the Firebase config from Hosting's reserved `/__/firebase/init.json`, so nothing is hard-coded and it works on previews and staging too.
- **Who is an admin:** a Firestore document at `admins/{email}`, keyed by the lowercase Google email. Add or remove admins in the Firebase console; the rules block all writes to `admins` from the app.
- **What actually protects data:** `firestore.rules`, not the page. The page only decides what to show. Every collection the dashboard uses must check `isAdmin()` in the rules. Anything not listed in the rules is closed.
- **Deploying rules:** automatic, along with everything else in `firebase.json` (see Hosting below). With one Firebase project, rules changes reach production only on release, not on pushes to `dev`.
- **Sign-in domains:** Firebase Auth → Settings → Authorized domains must include your custom domain. To sign in on staging or a PR preview, add that channel's host too.

### Adding an admin

1. Firestore → `admins` collection → **Add document**.
2. Document ID: the person's Google email in lowercase (e.g. `someone@gmail.com`).
3. Add any field (e.g. `addedBy`: your email). Only the document's existence matters.

## 8. Rollout plan

- [x] Create `dev`.
- [x] Workflows: CI, PR title check, previews, staging, release-please, production.
- [x] Dependabot for Actions; release-please config.
- [x] Firebase project, deploy key, environments, custom domain.
- [x] First release: `v0.1.0`.
- [x] Admin dashboard shell with Google sign-in and an admin allowlist.
- [ ] Later: keyless auth; branch rules and merge queue if the GitHub plan is upgraded.
