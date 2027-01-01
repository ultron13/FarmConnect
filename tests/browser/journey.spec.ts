import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import type { Running } from "../../server/src/app.js";
import { database, SECRET, type TestDatabase } from "../database.js";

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
  await migrate(made.adminUrl, made.roles, made.password);
  await seed(made.adminUrl);
  running = await start(
    readConfig({ DATABASE_URL: made.appUrl, PRETEND_PROVIDER_SECRET: SECRET, PORT: "0", WORK_SECONDS: "1" }),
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
  await expect(thandi.getByText("Declined. No money was taken.")).toBeVisible();
  await thandi.getByRole("link", { name: "Back to FarmConnect" }).click();
  await expect(thandi.getByText("The payment did not go through. No money was taken. You can try again.")).toBeVisible();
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
  await expect(lerato.getByText("Reported: Nobody was there at four o'clock.")).toBeVisible();
  await lerato.getByLabel(/^Your reason/).fill("The farmer agrees that he was late.");
  await picture(lerato, "staff-dispute");
  await press(lerato, "Give the buyer the money back");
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
