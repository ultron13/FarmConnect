import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import type { Running } from "../../server/src/app.js";
import { database, settings, type TestDatabase } from "../database.js";

// The built application, as the demo runs it: `npm run build` comes first.
const built = (file: string): string => new URL(`../../dist/server/src/${file}.js`, import.meta.url).href;
const { start } = await import(built("app")) as typeof import("../../server/src/app.js");
const { readConfig } = await import(built("config")) as typeof import("../../server/src/config.js");
const { migrate } = await import(built("migrate")) as typeof import("../../server/src/migrate.js");
const { seed } = await import(built("seed")) as typeof import("../../server/src/seed.js");

let made: TestDatabase;
let running: Running;

test.beforeAll(async () => {
  made = await database();
  await migrate(made.adminUrl, made.roles, made.passwords);
  await seed(made.adminUrl);
  running = await start(
    readConfig(settings(made, { WORK_SECONDS: "1", CANCEL_LIMIT: "3" })),
    fileURLToPath(new URL("../../dist/client", import.meta.url)));
});
test.afterAll(async () => {
  await running?.stop();
  await made?.drop();
});

const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }).click();
/** Each person has a browser of their own. */
async function as(page: Page, who: RegExp): Promise<Page> {
  const own = await (await page.context().browser()!.newContext({ viewport: { width: 360, height: 740 }, baseURL: running.url })).newPage();
  own.on("pageerror", (error) => { throw error; });
  await own.goto("/");
  await press(own, who);
  await expect(own.getByRole("button", { name: "Change person" })).toBeVisible();
  return own;
}
/** Whatever sticks out of the page to the right. */
const tooWide = (page: Page) => page.evaluate(() => [...document.querySelectorAll("body *")]
  .filter((element) => element.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
  .map((element) => `${element.tagName} ${element.className} ${element.textContent?.slice(0, 30)}`));
const picture = async (page: Page, name: string) => {
  if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/${name}.png`, fullPage: true });
};

async function list(farmer: Page, name: string, price: string, count: string): Promise<void> {
  await press(farmer, "My produce");
  await farmer.getByText("List something new").click();
  await farmer.getByLabel("What is it?").fill(name);
  await farmer.getByLabel(/^Sold per/).fill("5 kg crate");
  await farmer.getByLabel("Price in rand").fill(price);
  await farmer.getByLabel("How many?").fill(count);
  await press(farmer, "Put it on sale");
  await expect(farmer.getByRole("heading", { name })).toBeVisible();
}

test("tomatoes go from the farm to the buyer, and the money adds up", async ({ page }) => {
  const nomsa = await as(page, /Nomsa/);
  await list(nomsa, "Tomatoes", "80", "3");
  await picture(nomsa, "farmer-produce");

  const thandi = await as(page, /Thandi/);
  await expect(thandi.getByText("Demo: no real orders or payments.")).toBeVisible();
  await press(thandi, "Add Tomatoes to basket");
  await press(thandi, "One more Tomatoes");
  await expect(thandi.getByRole("button", { name: /Order and pay R160\.00/ })).toBeEnabled();
  await picture(thandi, "buyer-market");
  await press(thandi, /Order and pay R160\.00/);

  await expect(thandi.getByRole("heading", { name: "PretendPay" })).toBeVisible();
  await expect(thandi.getByText("Demo: no real orders or payments.")).toBeVisible();
  await picture(thandi, "pretend-pay");
  await press(thandi, "Pay");
  await expect(thandi.getByText("Paid. FarmConnect will check this for itself.")).toBeVisible();
  await thandi.getByRole("link", { name: "Back to FarmConnect" }).click();
  await expect(thandi.getByText("Paid", { exact: true }).first()).toBeVisible();

  await press(nomsa, "Orders");
  await expect(nomsa.getByText("You get R144.00 after our R16.00 commission.")).toBeVisible();
  await press(nomsa, "Accept");
  await press(nomsa, "It is ready to collect");

  await expect(thandi.getByText("Ready to collect", { exact: true })).toBeVisible();
  const code = await thandi.locator(".code output").innerText();
  await picture(thandi, "buyer-ready");

  await nomsa.getByLabel("Buyer's 6-digit code").fill(code === "000000" ? "000001" : "000000");
  await press(nomsa, "Hand over");
  await expect(nomsa.getByText("That code is not right. Ask the buyer to show it again.")).toBeVisible();
  await picture(nomsa, "farmer-wrong-code");
  await nomsa.getByLabel("Buyer's 6-digit code").fill(code);
  await press(nomsa, "Hand over");
  await expect(thandi.getByText("Collected", { exact: true }).first()).toBeVisible();

  await thandi.getByText("Let time pass").click();
  await press(thandi, "1 day");
  await expect(thandi.getByText("Finished", { exact: true }).first()).toBeVisible();
  await press(nomsa, "My money");
  await expect(nomsa.getByText("R144.00")).toBeVisible();

  const lerato = await as(page, /Lerato/);
  await press(lerato, "Money");
  await expect(lerato.getByText("The ledger adds up, and the payment company agrees.")).toBeVisible();
  await picture(lerato, "staff-money");
  for (const one of [nomsa, thandi, lerato]) expect(await tooWide(one)).toEqual([]);
});

test("a declined payment, a second try, a problem, and a decision", async ({ page }) => {
  const yusuf = await as(page, /Yusuf/);
  await list(yusuf, "Eggs", "45.50", "1");
  const thandi = await as(page, /Thandi/);
  await press(thandi, "Add Eggs to basket");
  await press(thandi, /Order and pay R45\.50/);
  await thandi.getByText("Try something that can go wrong").click();
  await press(thandi, "Let the payment be declined");
  await expect(thandi.getByText("Declined or closed. No money was taken.")).toBeVisible();
  await thandi.getByRole("link", { name: "Back to FarmConnect" }).click();
  await expect(thandi.getByText(/^The payment did not go through\. You can try again\./)).toBeVisible();
  await press(thandi, "Pay R45.50");
  await press(thandi, "Pay");
  await thandi.getByRole("link", { name: "Back to FarmConnect" }).click();

  await press(yusuf, "Orders");
  await press(yusuf, "Accept");
  await press(yusuf, "It is ready to collect");
  await press(thandi, "Report a problem");
  await thandi.getByLabel("What is wrong?").fill("Nobody was there at four o'clock.");
  await press(thandi, "Send report");

  const lerato = await as(page, /Lerato/);
  await expect(lerato.getByText("The buyer says: Nobody was there at four o'clock.")).toBeVisible();
  await lerato.getByLabel(/^Your reason/).fill("The farmer agrees that he was late.");
  await picture(lerato, "staff-dispute");
  // One press asks, and changes nothing (FC-071).
  let decisions = 0;
  lerato.on("request", (request) => { if (request.url().endsWith("/decide")) decisions++; });
  await press(lerato, "Give the buyer the money back");
  await expect(lerato.getByText("Give the buyer their money back? This cannot be undone.")).toBeVisible();
  await expect.poll(() => focused(lerato)).toBe("Give the buyer their money back? This cannot be undone.");
  expect(decisions).toBe(0);
  await press(lerato, "Yes, do it");
  await expect(thandi.getByText("R45.50 was sent back.")).toBeVisible();
  await expect(thandi.getByText("Decision: The farmer agrees that he was late.")).toBeVisible();
});

test("the connection is lost after pressing Order, and pressing again orders once", async ({ page }) => {
  const nomsa = await as(page, /Nomsa/);
  await list(nomsa, "Spinach", "20", "5");
  const pieter = await as(page, /Pieter/);
  await press(pieter, "Add Spinach to basket");
  // The order arrives, and its answer is lost.
  await pieter.route("**/api/orders", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await press(pieter, /Order and pay R20\.00/);
  await expect(pieter.getByText(/We cannot tell whether that went through/)).toBeVisible();
  await press(pieter, /Order and pay R20\.00/);
  await expect(pieter.getByRole("heading", { name: "PretendPay" })).toBeVisible();
  await pieter.getByRole("link", { name: "Back to FarmConnect" }).click();
  await expect(pieter.getByRole("heading", { name: /^Order / })).toHaveCount(1);
});

test("it fits a narrow phone with text at twice the size, and a long name", async ({ page }) => {
  const nomsa = await as(page, /Nomsa/);
  await list(nomsa, "Pampoenkoekieskoringmeelpampoenresiesboek", "12345", "1");
  const thandi = await as(page, /Thandi/);
  for (const one of [nomsa, thandi]) {
    await one.setViewportSize({ width: 320, height: 640 });
    await one.evaluate(() => { document.documentElement.style.fontSize = "34px"; });
    expect(await tooWide(one)).toEqual([]);
  }
  await picture(thandi, "narrow-large-text");
});

/** Two people, and one product on sale. */
async function onSale(page: Page, name: string, price = "20", count = "5"): Promise<{ nomsa: Page; thandi: Page }> {
  const nomsa = await as(page, /Nomsa/);
  await list(nomsa, name, price, count);
  return { nomsa, thandi: await as(page, /Thandi/) };
}
/** Orders and pays, and is back at My orders. */
async function buy(buyer: Page, name: string, total: RegExp, how = "Pay"): Promise<void> {
  await press(buyer, "Market");
  await press(buyer, `Add ${name} to basket`);
  await press(buyer, total);
  if (how !== "Pay") await buyer.getByText("Try something that can go wrong").click();
  await press(buyer, how);
  await buyer.getByRole("link", { name: "Back to FarmConnect" }).click();
}
const orderOf = (page: Page, food: string) => page.locator("article", { hasText: food });
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent || document.activeElement?.tagName);

test("an answer that takes longer than the next question still arrives (FC-039)", async ({ page }) => {
  const { thandi } = await onSale(page, "Slow beans");
  await thandi.route("**/api/products*", async (route) => { await new Promise((resolve) => setTimeout(resolve, 5000)); await route.fallback(); });
  await thandi.reload();
  await expect(thandi.getByRole("heading", { name: "Slow beans" })).toBeVisible({ timeout: 9000 });
});

test("something no longer for sale can be taken out of the basket, and the rest is ordered (FC-040)", async ({ page }) => {
  const { nomsa, thandi } = await onSale(page, "Gone pears");
  await list(nomsa, "Kept plums", "30", "2");
  await press(thandi, "Add Gone pears to basket");
  await press(thandi, "Add Kept plums to basket");
  await nomsa.locator("li", { hasText: "Gone pears" }).getByRole("button", { name: "Take off sale" }).click();
  await thandi.reload();
  const basket = thandi.getByRole("region", { name: "Your basket" });
  await expect(basket.getByText("1 × Gone pears")).toBeVisible();
  await expect(basket.getByText(/is no longer for sale\. Take it out/)).toBeVisible();
  await press(thandi, "Remove Gone pears from the basket");
  await press(thandi, /Order and pay R30\.00/);
  await expect(thandi.getByRole("heading", { name: "PretendPay" })).toBeVisible();
});

test("the order is made but payment cannot open: the buyer sees both (FC-041)", async ({ page }) => {
  const { thandi } = await onSale(page, "Unpaid peas");
  await thandi.route("**/api/orders/*/pay", (route) => route.fulfill({ status: 503, json: { code: "provider_unreachable" } }), { times: 1 });
  await press(thandi, "Add Unpaid peas to basket");
  await press(thandi, /Order and pay R20\.00/);
  await expect(thandi.getByText("The payment company does not answer. No money was taken. Please try again.")).toBeVisible();
  await expect(thandi.getByRole("button", { name: "My orders" })).toHaveAttribute("aria-current", "page");
  await orderOf(thandi, "Unpaid peas").getByRole("button", { name: "Pay R20.00" }).click();
  await expect(thandi.getByRole("heading", { name: "PretendPay" })).toBeVisible();
});

test("one lost answer about the price can be asked for again (FC-042)", async ({ page }) => {
  const { thandi } = await onSale(page, "Lost leeks");
  await thandi.route("**/api/quote", (route) => route.abort(), { times: 1 });
  await press(thandi, "Add Lost leeks to basket");
  await press(thandi, "Ask for the price again");
  await expect(thandi.getByRole("button", { name: /Order and pay R20\.00/ })).toBeEnabled();
});

test("both sides are heard, and the code proves the handover (FC-043)", async ({ page }) => {
  const { nomsa, thandi } = await onSale(page, "Disputed dates");
  await buy(thandi, "Disputed dates", /Order and pay R20\.00/);
  await press(nomsa, "Orders");
  const theirs = orderOf(nomsa, "Disputed dates"), mine = orderOf(thandi, "Disputed dates");
  await theirs.getByRole("button", { name: "Accept" }).click();
  await theirs.getByRole("button", { name: "It is ready to collect" }).click();
  const code = await mine.locator(".code output").innerText();
  await mine.getByRole("button", { name: "Report a problem" }).click();
  await mine.getByLabel("What is wrong?").fill("They are too small.");
  await mine.getByRole("button", { name: "Send report" }).click();
  await expect(theirs.getByText("The buyer says: They are too small.")).toBeVisible();
  await theirs.getByLabel(/^What happened/).fill("They are the size that I listed.");
  await picture(nomsa, "farmer-dispute");
  await theirs.getByRole("button", { name: "Send your side" }).click();
  await expect(mine.getByText("The farmer says: They are the size that I listed.")).toBeVisible();
  await theirs.getByLabel("Buyer's 6-digit code").fill(code);
  await theirs.getByRole("button", { name: "Prove the handover" }).click();
  await expect(theirs.getByText("The buyer's code proved the handover.").first()).toBeVisible();
  const lerato = await as(page, /Lerato/);
  await expect(orderOf(lerato, "Disputed dates").getByText(/the farmer is paid, because the code proved/)).toBeVisible();
  await picture(lerato, "staff-both-sides");
  expect(await tooWide(nomsa)).toEqual([]);
});

test("time that passes in one window passes in the other (FC-054)", async ({ page }) => {
  const { nomsa, thandi } = await onSale(page, "Timely turnips");
  const time = (one: Page) => one.getByText(/^Demo time:/);
  await thandi.getByText("Let time pass").click();
  const before = await time(nomsa).innerText();
  await press(thandi, "7 days");
  await expect(time(nomsa)).not.toHaveText(before);
  await expect(time(nomsa)).toHaveText(await time(thandi).innerText());
  await nomsa.getByText("List something new").click();
  const today = await nomsa.getByLabel("Harvested on").inputValue();
  expect(today).toBe(await nomsa.getByLabel("Harvested on").getAttribute("max"));
});

test("a keyboard keeps its place, and hears what happened (FC-055)", async ({ page }) => {
  const { nomsa, thandi } = await onSale(page, "Keyed kale");
  const add = thandi.getByRole("button", { name: "Add Keyed kale to basket" });
  await add.focus();
  await thandi.keyboard.press("Enter");
  await expect.poll(() => focused(thandi)).toBe("One more Keyed kale");
  await thandi.getByRole("button", { name: "One less Keyed kale" }).focus();
  await thandi.keyboard.press("Enter");
  await expect.poll(() => focused(thandi)).toBe("Add Keyed kale to basket");

  await buy(thandi, "Keyed kale", /Order and pay R20\.00/);
  await press(nomsa, "Orders");
  const theirs = orderOf(nomsa, "Keyed kale");
  await theirs.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect.poll(() => focused(nomsa)).toBe("Cancel this order? It cannot be undone.");
  await theirs.getByRole("button", { name: "Go back" }).press("Enter");
  await expect.poll(() => focused(nomsa)).toBe("Cancel");
  await theirs.getByRole("button", { name: "Accept" }).press("Enter");
  await expect.poll(() => focused(nomsa)).toBe("Farmer accepted");
  await theirs.getByRole("button", { name: "Cancel" }).press("Enter");
  await theirs.getByRole("button", { name: "Yes, cancel it" }).press("Enter");
  // It is now under Finished, and the keyboard is at the start of the lists.
  await expect.poll(() => nomsa.evaluate(() => document.activeElement?.id)).toBe("main");
  await expect(nomsa.getByRole("region", { name: "Finished" }).getByText("Keyed kale")).toBeVisible();
});

test("a double press does it once, and cancelling asks first (FC-038)", async ({ page }) => {
  const { nomsa, thandi } = await onSale(page, "Double dill");
  await buy(thandi, "Double dill", /Order and pay R20\.00/);
  const mine = orderOf(thandi, "Double dill");
  await expect(mine.getByText(/You can cancel free of charge until the farmer accepts/)).toBeVisible();
  let cancels = 0;
  thandi.on("request", (request) => { if (request.url().endsWith("/cancel")) cancels++; });
  await mine.getByRole("button", { name: "Cancel" }).click();
  await expect(mine.getByText("Cancel this order? It cannot be undone.")).toBeVisible();
  expect(cancels).toBe(0);
  await press(nomsa, "Orders");
  let accepts = 0;
  await nomsa.route("**/accept", async (route) => { accepts++; await new Promise((resolve) => setTimeout(resolve, 300)); await route.fallback(); });
  await orderOf(nomsa, "Double dill").getByRole("button", { name: "Accept" }).dblclick();
  await expect(orderOf(nomsa, "Double dill").getByText("Farmer accepted", { exact: true }).first()).toBeVisible();
  expect(accepts).toBe(1);
});

test("the next person does not get the last one's basket", async ({ page }) => {
  const { thandi } = await onSale(page, "Private prunes");
  await press(thandi, "Add Private prunes to basket");
  await press(thandi, "Change person");
  await press(thandi, /Pieter/);
  await expect(thandi.getByRole("heading", { name: "Private prunes" })).toBeVisible();
  await expect(thandi.getByRole("region", { name: "Your basket" })).toHaveCount(0);
});

test("a farmer's count does not overwrite a sale made meanwhile (FC-052)", async ({ page }) => {
  const { nomsa, thandi } = await onSale(page, "Counted corn", "20", "9");
  const field = nomsa.getByLabel("Number of Counted corn left");
  await field.fill("12");
  await buy(thandi, "Counted corn", /Order and pay R20\.00/);
  const crate = nomsa.locator("li", { hasText: "Counted corn" });
  await expect(crate.getByText("8 left")).toBeVisible();
  await crate.getByRole("button", { name: "Save" }).click();
  await expect(crate.getByText("Somebody bought some while you were counting. Please look at the new number.")).toBeVisible();
  await expect(field).toHaveValue("8");
});

test("staff see a problem, decide it with a reason, and the trail has it (FC-035, FC-046)", async ({ page }) => {
  const { thandi } = await onSale(page, "Short sage");
  await press(thandi, "Add Short sage to basket");
  await press(thandi, /Order and pay R20\.00/);
  await thandi.getByText("Try something that can go wrong").click();
  await press(thandi, "Pay one rand too little");
  await thandi.getByRole("link", { name: "Back to FarmConnect" }).click();
  await expect(orderOf(thandi, "Short sage").getByText(/took another amount than it should have/)).toBeVisible();
  const lerato = await as(page, /Lerato/);
  await press(lerato, /^To do \(1\)/);
  await expect(lerato.getByText("R19.00")).toBeVisible();
  await lerato.getByLabel(/^What did you find out/).fill("Their typing mistake.");
  await picture(lerato, "staff-to-do");
  await press(lerato, "Give it back now");
  await expect(lerato.getByText("Send the whole payment back to the buyer?")).toBeVisible();
  await press(lerato, "Yes, do it");
  await expect(lerato.getByText("No money problem waits for you.")).toBeVisible();
  await expect(orderOf(thandi, "Short sage").getByText(/It has been sent back/)).toBeVisible();
  await press(lerato, "System");
  await expect(lerato.getByText("The jobs are being done.")).toBeVisible();
  await expect(lerato.locator("li", { hasText: "A payment was given back" }).first()).toContainText("Lerato (FarmConnect staff)");
  await picture(lerato, "staff-system");

  // The alarm really goes off, and really stops.
  const { default: pg } = await import("pg");
  const admin = new pg.Client({ connectionString: made.adminUrl });
  await admin.connect();
  await admin.query("INSERT INTO pretend_provider.transfers (request_key, kind, amount_cents) VALUES ('stray', 'payout', 777)");
  await press(lerato, "Money");
  await press(lerato, "Compare now");
  await expect(lerato.getByText(/list differs from ours/)).toBeVisible();
  await expect(lerato.getByText("We have nothing, they have −R7.77")).toBeVisible();
  await picture(lerato, "staff-alarm");
  expect(await tooWide(lerato)).toEqual([]);
  await press(lerato, /^To do \(1\)/);
  await expect(lerato.getByText(/belongs to no order of ours/)).toBeVisible();
  await expect(lerato.getByRole("button", { name: "Accept this difference" })).toBeVisible();
  await press(lerato, "Money");
  await admin.query("DELETE FROM pretend_provider.transfers WHERE request_key = 'stray'");
  await admin.end();
  await press(lerato, "Compare now");
  await expect(lerato.getByText("The ledger adds up, and the payment company agrees.")).toBeVisible();
});

test("an old answer that arrives late does not undo what the page already shows", async ({ page }) => {
  const { nomsa, thandi } = await onSale(page, "Late lettuce");
  await buy(thandi, "Late lettuce", /Order and pay R20\.00/);
  await press(nomsa, "Orders");
  const theirs = orderOf(nomsa, "Late lettuce");
  await expect(theirs.getByRole("button", { name: "Accept" })).toBeVisible();
  let asked = (): void => undefined, release = (): void => undefined;
  const wasAsked = new Promise<void>((resolve) => { asked = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  const arrived = new Promise<void>((resolve) => {
    void nomsa.route("**/api/parts?show=open", async (route) => {
      const old = await route.fetch();
      asked();
      await released;
      await route.fulfill({ response: old });
      resolve();
    }, { times: 1 });
  });
  await wasAsked;
  await theirs.getByRole("button", { name: "Accept" }).click();
  await expect(theirs.getByText("Farmer accepted", { exact: true }).first()).toBeVisible();
  release();
  await arrived;
  // Long enough to be drawn, and shorter than the next question.
  await nomsa.waitForTimeout(300);
  await expect(theirs.getByRole("button", { name: "Accept" })).toHaveCount(0, { timeout: 1 });
});

test("the bank takes a payment back: the farmer waits, and staff cancel the order (FC-061)", async ({ page }) => {
  const { nomsa, thandi } = await onSale(page, "Returned radish");
  await press(thandi, "Add Returned radish to basket");
  await press(thandi, /Order and pay R20\.00/);
  await press(thandi, "Pay");
  // The keyboard goes on at what became of it (FC-055).
  await expect.poll(() => focused(thandi)).toBe("Paid. FarmConnect will check this for itself.");
  await thandi.getByText("Try something that can go wrong").click();
  await press(thandi, "Let the buyer's bank take it back");
  await expect(thandi.getByText("The buyer's bank took this payment back.")).toBeVisible();
  await thandi.getByRole("link", { name: "Back to FarmConnect" }).click();
  await press(nomsa, "Orders");
  await expect(orderOf(nomsa, "Returned radish").getByText(/^Wait: the buyer's bank took the payment back/)).toBeVisible();
  await picture(nomsa, "farmer-on-hold");
  const lerato = await as(page, /Lerato/);
  await press(lerato, /^To do/);
  await lerato.getByLabel(/^What did you find out/).fill("The bank confirmed it.");
  await press(lerato, "Cancel the order");
  await picture(lerato, "staff-cancel-order");
  await press(lerato, "Yes, do it");
  await expect(lerato.getByText("No money problem waits for you.")).toBeVisible();
  await expect(thandi.getByRole("region", { name: "Finished" }).locator("article", { hasText: "Returned radish" })
    .getByText("Your bank already gave you R20.00 back.")).toBeVisible();
});

test("time passes, and the keyboard keeps its place (FC-055)", async ({ page }) => {
  const thandi = await as(page, /Thandi/);
  await expect.poll(() => thandi.evaluate(() => document.activeElement?.id)).toBe("main");
  await thandi.getByText("Let time pass").click();
  await thandi.getByRole("button", { name: "1 hour" }).press("Enter");
  await expect(thandi.getByRole("button", { name: "1 hour" })).not.toHaveAttribute("aria-disabled");
  expect(await focused(thandi)).toBe("1 hour");
});

test("a basket belongs to one person, however the person changes (FC-068)", async ({ page }) => {
  const { thandi } = await onSale(page, "Personal parsnips");
  await press(thandi, "Add Personal parsnips to basket");
  await expect(thandi.getByRole("region", { name: "Your basket" })).toBeVisible();
  // In another window of the same browser.
  const second = await thandi.context().newPage();
  await second.goto("/");
  await press(second, "Change person");
  await press(second, /Pieter/);
  await expect(thandi.getByText("Pieter (buys)")).toBeVisible();
  await expect(thandi.getByRole("heading", { name: "Personal parsnips" })).toBeVisible();
  await expect(thandi.getByRole("region", { name: "Your basket" })).toHaveCount(0);
});

test("the code does not wipe the answer that the farmer was writing (FC-072)", async ({ page }) => {
  const { nomsa, thandi } = await onSale(page, "Argued apples");
  await buy(thandi, "Argued apples", /Order and pay R20\.00/);
  await press(nomsa, "Orders");
  const theirs = orderOf(nomsa, "Argued apples"), mine = orderOf(thandi, "Argued apples");
  await theirs.getByRole("button", { name: "Accept" }).click();
  await theirs.getByRole("button", { name: "It is ready to collect" }).click();
  const code = await mine.locator(".code output").innerText();
  await mine.getByRole("button", { name: "Report a problem" }).click();
  await mine.getByLabel("What is wrong?").fill("Too sour.");
  await mine.getByRole("button", { name: "Send report" }).click();
  await theirs.getByLabel(/^What happened/).fill("They tasted one first, and");
  await theirs.getByLabel("Buyer's 6-digit code").fill(code);
  await theirs.getByRole("button", { name: "Prove the handover" }).click();
  await expect(theirs.getByText("The buyer's code proved the handover.").first()).toBeVisible();
  await expect(theirs.getByLabel(/^What happened/)).toHaveValue("They tasted one first, and");
});

test("the rule on cancelling is read before paying, and what is sold out cannot be added", async ({ page }) => {
  const { thandi } = await onSale(page, "Ruled rhubarb", "20", "1");
  const pieter = await as(page, /Pieter/);
  await press(pieter, "Add Ruled rhubarb to basket");
  await expect(pieter.getByRole("region", { name: "Your basket" }).getByText(/You can cancel free of charge until the farmer accepts, \d more times in 30 days/)).toBeVisible();
  await press(pieter, /Order and pay R20\.00/);
  await expect(pieter.getByRole("heading", { name: "PretendPay" })).toBeVisible();
  await thandi.reload();
  await expect(thandi.getByRole("button", { name: "Add Ruled rhubarb to basket" })).toBeDisabled();
});

test("staff see it when the jobs have stopped", async ({ page }) => {
  const lerato = await as(page, /Lerato/);
  await lerato.route("**/api/health/ready", (route) => route.fulfill({ status: 503, json: { database: true, jobs: false } }));
  await press(lerato, "System");
  await expect(lerato.getByText("The jobs have stopped: orders do not end, and no money is sent.")).toBeVisible();
  await expect(lerato.getByText("The database answers.")).toBeVisible();
});
