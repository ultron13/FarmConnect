---
name: dependency-upgrade
description: "Add, upgrade or audit npm packages, the Node version, container images or GitHub Actions in FarmConnect, or respond to a vulnerability alert."
---

# Dependencies

There are no npm packages yet. The first package file begins with a supported Node version, a lockfile, and an audit that runs on every pull request.

## Upgrading

1. See what is reported: `npm audit`, and the repository's security alerts.
2. Read the advisory. Is the vulnerable code reachable here? Write the answer down.
3. Upgrade one thing at a time, and commit the lockfile with it.
4. For a major version, read the changelog from the version in use to the new one.
5. Run the whole suite. For anything that touches payments, sign-in or the database, also go through that journey by hand in test mode.

## Rules

- **Node stays on a version that still gets security fixes.** Check the [release schedule](https://nodejs.org/en/about/previous-releases) each time, not your memory. Node 18, which the README names, lost them in April 2025.
- CI installs with `npm ci`, so the lockfile decides and not the day.
- Do not add a package for what a few lines do. Check its licence, its last release, who publishes it, and how much it adds to the page that a phone downloads.
- Look closely at packages that run scripts while installing, and at names that are nearly a famous one.
- Never use `npm audit fix --force` without reading what it changes.
- Do not silence a finding without a reason, an owner and a date to look again.
- Pin actions to a commit hash with the version in a comment. Never use an image tagged `latest`.
- A failed job hides what comes after it. Run those steps before calling an upgrade good.
- Before a new major version of the database, restore a backup onto it.
- An automatic pull request is read like a stranger's: what changed, and does CI run the thing that changed?
