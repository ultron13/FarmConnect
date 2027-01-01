---
name: security-operations
description: "Work as FarmConnect's SecOps: security events, alerts, audit trail, payment fraud, account takeover, leaked personal information or keys, incident response, vulnerability reports, or the software supply chain."
---

# Seeing it, and answering

`security-review` is about not letting it happen. This is about noticing and answering.

## Events

- A refusal is an event as much as a change: a failed sign-in, a throttled caller, a bad payment signature, a refused approval.
- Record who, what, when and the result. Never the password, code, card, ID number or full address.
- Audit entries are append-only. A change's entry is in the same transaction as the change. A refusal's entry has its own, so that it stays when the request is undone.
- What can be repeated at will is counted over a stretch of time, or whoever is refused fills the database.
- An event nobody is told about is not detection. Each alert says what to do.

## Watch for

| Sign | It may be |
| --- | --- |
| New bank account, then a payout request | A stolen seller account |
| Many small payments, or many cards on one account | Stolen cards being tested |
| Buyer and seller sharing a phone, device or bank account | Invented sales, reviews or referrals |
| One account opening many ID documents | Misuse by staff |
| Payments the provider has and we do not, or the reverse | Lost or forged messages |

A sign is a reason to pause and look, not proof. A person decides before somebody loses an account or income, and they are told how to appeal.

## Incidents

1. **Stop the harm.** Pause payouts, listings or the affected feature. Keep the evidence.
2. **Stolen account:** end its sessions, hold payouts, and reach the owner by a contact that is older than the theft.
3. **Leaked key:** revoke it first, then find what it did and how it leaked. Removing it from a file does not undo the leak.
4. **Personal information exposed:** tell the owner at once. South African law requires telling the Information Regulator and the people affected; `sa-compliance` has the route. Write down what, whose, when and how it was found.
5. **Money wrong:** stop payouts and compare with the provider before correcting anything. Correct with new ledger entries.
6. **Unsafe food:** stop its sale, find every buyer of that batch, and tell them. Do not wait for certainty about the cause.
7. Afterwards, add a test that would have caught it, and correct the skill that should have.

Notifying a regulator or the public is the owner's decision, with legal advice. Prepare it; do not send it.

## Supply chain

- Actions by commit hash, images by digest, packages through a lockfile. Workflow tokens read only, except the job that needs more.
- Secrets never enter the repository. A real one that did is revoked first and removed second.
- **This repository is public.** An unfixed weakness in a running system goes to the owner privately, never into an issue, pull request, commit message or skill.
- Scan and attack only local systems.
