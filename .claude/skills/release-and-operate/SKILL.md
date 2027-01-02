---
name: release-and-operate
description: "Work on FarmConnect builds, containers, GitHub Actions, hosting, environments, releases, rollbacks, backups, restore, monitoring, alerts or a production incident."
---

# Shipping and operating

Nothing is deployed, and the mock must not be: it refuses production, and answers only on the computer it runs on. Begin with one application, one managed database and one file store. Several regions, clusters and separate services wait until something measured asks for them.

## Building

- One command starts everything on a clean machine, with invented data: `npm run demo`.
- CI runs the same commands as people do. A gate only CI can run is one nobody can reproduce.
- Pin actions to a commit hash, with the version in a comment, and images to a version.
- Images run as an ordinary user and hold no secrets or build tools.
- Production refuses to start with a sample secret or a payment provider's test key. Every other environment refuses a live one.
- Real customer data never leaves production.

## Releasing

- Only a commit whose checks passed on `main` is released, and the very build that was tested is the one that ships.
- The owner approves each release. Publishing, buying and changing live settings are theirs, or done only when they ask by name.
- Migrate first, with a schema that the old version can still use. Then deploy, then check a real purchase path in the provider's test mode or with the owner's agreement.
- Know the way back before going forward. Going back does not undo a migration, a payment or a message that was sent.
- Say in the release notes what a seller, buyer or operator will notice.

## Watching

Alert on what hurts people, and say in each alert what to do:

- Checkouts or payment messages failing, or none at all when there should be some
- Orders past their deadline, and payouts that failed
- The daily comparison with the payment provider not agreeing, or not running
- Backups missing, the disk filling, certificates near their end

One check says that the process is alive, `/api/health/live`, and another that it can reach what it needs and that the jobs are being done, `/api/health/ready`. Nothing in the mock tells anybody by itself yet. No promise such as "99.9%" until it has been measured.

## Backups

- Decide with the owner how much may be lost and how long it may take. Then test it.
- **A backup that was never restored is a hope.** `npm run backup` restores each one as a trial before it says that it was made. One from an older version can be put back, and the start brings it up to date. In real use restore one on a schedule too, check that the ledger balances and isolation still holds, and write down how long it took.
- Keep a copy that the application's own account cannot delete. Files and encryption keys need one as well.
- After a restore, payments made since the backup exist only at the provider. Compare before taking new orders or paying anybody.

## During an incident

Follow `security-operations` if money, access or personal information is involved. Otherwise: stop the harm, go back if that is safe, tell people plainly what is not working, keep the evidence, and add a test afterwards.
