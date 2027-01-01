---
name: security-review
description: "Review or change anything security-sensitive in FarmConnect: sign-in, roles, sessions, payments, ID documents, home addresses, uploads, organisations, approvals, tenders, webhooks or outbound requests. Use before merging changes in these areas."
---

# Security review

FarmConnect handles people's money, identity documents and home addresses. Assume a dishonest buyer, a dishonest seller and a stolen phone.

## What must stay true

- **Identity comes from the session.** A user, organisation, farmer or approver named in a request says what is asked about, never who is asking.
- **Roles are granted, never claimed.** Registration makes a customer. Nobody can change their own role, limit or credit.
- **Nobody approves their own order**, even with a second role or account. Record who asked, who approved, and the limit at that moment.
- **The database keeps organisations apart**, even if the application forgets a filter.
- **A private seller's home is hidden** until the order is paid *and the seller has accepted it*, and is then shown only to that buyer, close to the time of collection. Otherwise anybody can pay, look and cancel. Limit whoever keeps cancelling after seeing an address. A rounded distance can still be worked out by asking from many places: round the seller's position once, store that, and measure from it.
- **Photos lose their location data** before anybody else can see them.
- **Bids are sealed until the deadline.** No ranking, count or price is shown before then, staff included. Every opening is recorded.
- **Trust marks are earned.** "Verified purchase" comes from a completed order, and a badge from a completed check.

## Checklist

- [ ] Permission checked on the server, with a test for the role that must be refused
- [ ] Asking for somebody else's record by its number gives 404, and a test shows it
- [ ] Prices, fees, discounts, points and limits worked out on the server
- [ ] Payment messages verified as `money-and-payments` says
- [ ] Passwords hashed with a current algorithm; reset links work once, expire, and do not say whether an account exists
- [ ] Sellers, staff and approvers use an authenticator app or passkey; SMS is not their only second step
- [ ] Refresh tokens live in a secure, HttpOnly cookie, change on each use, and an old one used again ends the session
- [ ] A change of bank account needs a fresh sign-in, a notice to the old contact, and a pause before the next payout
- [ ] Uploads are checked by content and size, stored privately, and opened through short-lived links
- [ ] ID documents are seen by few, each viewing is recorded, and they are deleted as soon as the check has its result
- [ ] Limits on sign-in, codes, messages, searches and anything a stranger can call
- [ ] An outbound request to an address somebody typed cannot reach our own network
- [ ] Nothing secret or personal in logs, errors, addresses or analytics
- [ ] The insecure choice needs a setting, and is off by default

Never loosen a check to make a test pass. If a control is wrong, change it in its own commit that says why.
