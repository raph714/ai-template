#!/usr/bin/env bash
# Sets up the GitHub side of a new site made from this template.
# Run it inside the new repo, after `gh auth login` and `firebase login`.
#
#   scripts/bootstrap.sh <firebase-project-id> [path/to/service-account.json]
#
# Does: default branch dev, FIREBASE_PROJECT_ID variable, deploy secret,
# staging and production environments, FIREBASE_DEPLOY_ENABLED, .firebaserc.
# Doesn't do (console only): create the Firebase project, Blaze plan,
# Auth providers, authorized domains, custom domain, reviewer on production.
# See docs/NEW_SITE_SETUP.md.
set -euo pipefail

project="${1:?usage: scripts/bootstrap.sh <firebase-project-id> [service-account.json]}"
key="${2:-}"
repo="$(gh repo view --json nameWithOwner -q .nameWithOwner)"

echo "Configuring $repo for Firebase project $project"

sed -i.bak "s/your-firebase-project-id/$project/" .firebaserc && rm -f .firebaserc.bak
gh repo edit "$repo" --default-branch dev
gh variable set FIREBASE_PROJECT_ID --body "$project" --repo "$repo"
gh api -X PUT "repos/$repo/environments/staging" --silent
gh api -X PUT "repos/$repo/environments/production" --silent

if [ -n "$key" ]; then
  gh secret set FIREBASE_SERVICE_ACCOUNT < "$key" --repo "$repo"
  gh variable set FIREBASE_DEPLOY_ENABLED --body true --repo "$repo"
  echo "Deploy key saved and deploys enabled."
else
  echo "No key given: deploys stay off. Add FIREBASE_SERVICE_ACCOUNT, then set FIREBASE_DEPLOY_ENABLED=true."
fi

echo "Done. Commit .firebaserc, then follow the remaining steps in docs/NEW_SITE_SETUP.md."
