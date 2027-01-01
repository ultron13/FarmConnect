---
name: web-ui
description: "Design, build or change FarmConnect screens: pages, forms, checkout, seller tools, offline use, low data, translation, accessibility or browser tests."
---

# The web interface

Design for a cheap Android phone, a cracked screen in the sun, prepaid data and a signal that comes and goes. A laptop will manage.

Sentences live in `client/src/words.ts`, and `client/src/ask.ts` turns every failure into one.

## What must stay true

- **Hiding a button is not access control.** The server refuses, and the page explains.
- **No surprises at checkout.** Price, unit, delivery, fees and total in rand are shown before somebody commits. VAT is shown as `sa-compliance` and the server say; the page works out no money.
- **Show every state:** loading, empty, error, offline, and partly done. An error says what happened, whether money was taken, and what to do.
- **Pressing twice does no harm.** The page sends the same idempotency key again after a lost connection, and asks the server what became of the order.
- **Slow is not broken.** Never ask again while an answer is on its way.
- **Offline is honest.** A basket or draft listing may wait on the phone. An order is not "placed" and stock is not "reserved" until the server has said so.
- **A shared phone is normal.** Signing out removes personal data from the device, and private pages are not kept for offline use.
- **Location is asked for when it is needed**, with the reason, and typing a suburb always works instead.

## Data and speed

- Set a page budget and check it in CI. `performance-engineering` has how.
- Send images at the size shown, compressed, and load those below the screen later. Shrink photos on the phone before uploading, and let an upload continue after a break.
- Prefer fonts that are on the phone. Every script has to earn its download.

## Words and languages

- Short, plain sentences. Name the thing and the next step.
- No text inside the code: every sentence has a key, whole sentences are translated, and a person who speaks the language checks them.
- Leave room: translated words can be much longer. Format dates, rand and weights for South Africa.
- Text about payment, allergens or safety is never published from machine translation alone.

## For everybody

- WCAG 2.2 AA: labels on controls, visible focus, a keyboard path, enough contrast, text that can grow, and never colour alone.
- When what was pressed disappears, move the focus to what took its place, and say what happened.
- Something to press is at least 44 pixels high, with space around it.
- Ask for as little as possible, keep what was typed after an error, and use the right keyboard for numbers and phones.

Check at 320 pixels wide, with a slow connection, with text at 200%, and with a name that has no spaces. Then use the page yourself: a passing test does not notice a confusing one.
