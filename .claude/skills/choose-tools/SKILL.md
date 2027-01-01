---
name: choose-tools
description: "Decide as FarmConnect's architect: adopt, replace or refuse a framework, library, database, hosting, payment, SMS, map or other provider, check a licence or cost, or write an architecture decision record (ADR)."
---

# Choosing a tool

The owner chose the stack for the mock on 1 January 2027: TypeScript throughout, Node 24, NestJS as one application, PostgreSQL, and a React web app. Hosting and the payment provider are still open.

## Ask, in this order

1. **Do we need it yet?** PostgreSQL can do search, distances, queues and reports for a first release. A search engine, time-series database, Kubernetes or separate services each wait for a measured limit.
2. **Does it work here?** For payments, SMS, maps and delivery: South African support, rand pricing, local banks, and the registration that the law asks for. See `sa-compliance`.
3. **What does it cost** each month now, and at ten times the orders? Include the charge for each message, map view and payment. Work it out for baskets of R30, R80 and R150, and say who pays: commission of 5% on R80 is R4, before any fee.
4. **What does it cost the user?** Every library on the page is paid for in prepaid data.
5. **What does it see?** Name the personal information it receives, and the country it is kept in.
6. **Licence.** Apache, MIT and BSD go anywhere. Ask before adding AGPL. SSPL and BUSL are not open source.
7. **Alive?** Last release, who maintains it, open security reports. Read its own pages today; memory is out of date.
8. **How do we leave?** Keep each provider behind one small interface of ours, and be able to export the data.

## Then

- Choose one for each job. Two test frameworks or two web frameworks is a decision not yet made.
- Do not choose something with a plan to replace it later. That is two projects.
- Try the risky part first, in a day, before promising the rest.
- Write an ADR when it is hard to reverse: context, decision, consequences, what was rejected and why. It is **Proposed** until the owner agrees. Numbers are never reused.
- Say which facts you checked, when, and which you only remember.
