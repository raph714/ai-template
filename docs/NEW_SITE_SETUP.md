# Setting up a new site from this template

## 1. Create the repo

On GitHub: **Use this template → Create a new repository**. Clone it. Rename the package in `package.json` (it becomes the page title) and rewrite `README.md`.

## 2. Create the Firebase project (console)

1. [Firebase console](https://console.firebase.google.com) → add a project. Note its **project ID**.
2. Build → **Firestore Database** → create (production mode; the rules in the repo deploy later).
3. Build → **Authentication** → get started → enable **Google**.
4. If the site uses Cloud Functions: upgrade to the **Blaze** plan.
5. Hosting → get started (just create the site; the workflows deploy it).

## 3. Create the deploy key

1. Google Cloud console → IAM → Service accounts → create `github-action`.
2. Roles: **Firebase Admin**, **Service Account User**, and **Secret Manager Admin** if you use Functions secrets.
3. Keys → add key → JSON. Keep the file out of the repo.

## 4. Wire up GitHub

```bash
scripts/bootstrap.sh <firebase-project-id> path/to/service-account.json
git commit -am "chore: set Firebase project" && git push
```

This sets the default branch to `dev`, the `FIREBASE_PROJECT_ID` variable, the `FIREBASE_SERVICE_ACCOUNT` secret, the `staging` and `production` environments, and turns on `FIREBASE_DEPLOY_ENABLED`.

Then, by hand: Settings → Environments → **production** → add a required reviewer and limit deployment branches to `main`.

## 5. Finish in the console

- Authentication → Settings → **Authorized domains**: add your custom domain (and the staging channel host to sign in there).
- Hosting → **Add custom domain**.
- Firestore → create `admins/{your lowercase email}` (any field) to let yourself into `/admin`.

## 6. First deploy

Push to `dev` → staging deploys. When it looks right, open a PR `dev` → `main` (merge commit). release-please opens the Release PR; merging it deploys production. The first run of the workflows needs `main` to exist: `git push origin dev:main` once, on an empty setup.

## What you'll change per site

`package.json` name, `README.md`, `public/`, `functions/`, `firestore.rules`, and `.firebaserc` (done by the bootstrap script). Everything in `.github/` works as is.
