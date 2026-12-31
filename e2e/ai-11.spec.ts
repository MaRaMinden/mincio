import { expect, test, type Page } from "@playwright/test";
import type { Mutation } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { signIn, twoBrowsersOnOneDatabase, twoBrowsersOnOnePage } from "./helpers.ts";

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "live updates and the table, desktop only");
});

const unique = (name: string) => `${name} ${Math.random().toString(36).slice(2, 8)}`;
const aiSwitch = (page: Page) => page.getByRole("switch", { name: "Hide from AI" });
const under = (page: Page) => page.getByRole("group", { name: "AI access" });

async function mutate(page: Page, m: Mutation) {
  const response = await page.request.post("/api/mutations", { data: m });
  expect(response.ok(), JSON.stringify(m)).toBe(true);
}

/** Clicks `click` and answers the confirmation it asks for; returns what it said. */
async function confirming(page: Page, accept: boolean, click: () => Promise<void>): Promise<string> {
  let said = "";
  page.once("dialog", (dialog) => {
    said = dialog.message();
    void (accept ? dialog.accept() : dialog.dismiss());
  });
  await click();
  expect(said, "a confirmation").not.toBe("");
  return said;
}

const expectOff = async (page: Page, options?: { timeout: number }) => {
  await expect(aiSwitch(page)).not.toBeChecked(options);
  await expect(under(page)).toHaveText("Hide from AI", options);
  await expect(aiSwitch(page)).toBeEnabled();
};
const expectOn = async (page: Page, options?: { timeout: number }) => {
  await expect(aiSwitch(page)).toBeChecked(options);
  await expect(under(page)).toHaveText("Hidden from AI", options);
  await expect(aiSwitch(page)).toBeEnabled();
};
const expectLocked = async (page: Page, parent: string, options?: { timeout: number }) => {
  await expect(under(page)).toHaveText(`Hidden from AI because ${parent} is hidden`, options);
  await expect(aiSwitch(page)).toBeChecked();
  await expect(aiSwitch(page)).toBeDisabled();
};

test("AI-11: the switch under a page's title hides it, shows in browser B within 1 s, and asks before it shows the page again", async ({ browser }) => {
  const title = unique("Personnel");
  const { a, b } = await twoBrowsersOnOnePage(browser, title);
  await expectOff(a);
  await expectOff(b);
  const [heading, group] = [await a.getByLabel("Page title").boundingBox(), await under(a).boundingBox()];
  expect(group!.y).toBeGreaterThanOrEqual(heading!.y + heading!.height - 1);

  await aiSwitch(a).click(); // at once, without a question
  await expectOn(b, { timeout: 1000 });
  await expectOn(a);
  await a.reload();
  await expectOn(a);

  expect(await confirming(a, false, () => aiSwitch(a).click())).toContain(title);
  await expectOn(a);
  await confirming(a, true, () => aiSwitch(a).click());
  await expectOff(b, { timeout: 1000 });
  await expectOff(a);
});

test("AI-11: a sub-page, a sub-database and its row are locked with a link to the page that is hidden, live in browser B", async ({ browser }) => {
  const [top, middle, database, row] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
  const [topTitle, middleTitle] = [unique("Personnel"), unique("Files")];
  const { a, b } = await twoBrowsersOnOneDatabase(browser, async (page) => {
    await mutate(page, { type: "page.create", id: top, parentId: null, title: topTitle });
    await mutate(page, { type: "page.create", id: middle, parentId: top, title: middleTitle });
    await mutate(page, { type: "database.create", id: database, parentId: middle, title: unique("Clients") });
    await mutate(page, { type: "row.create", id: row, databaseId: database, title: "Kim" });
    return database;
  });
  await a.goto(`/p/${top}`);
  for (const id of [middle, database, row]) {
    await b.goto(`/p/${id}`);
    await expectOff(b);
    await aiSwitch(a).click();
    await expectLocked(b, topTitle, { timeout: 1000 });
    await confirming(a, true, () => aiSwitch(a).click());
    await expectOff(b, { timeout: 1000 });
  }

  await aiSwitch(a).click();
  await expectOn(a);
  await expectLocked(b, topTitle);
  await under(b).getByRole("link", { name: topTitle }).click();
  await expect(b.getByLabel("Page title")).toHaveValue(topTitle);
  await expectOn(b);
});

test("AI-11: the link of a locked switch goes to where hiding can be turned off, also when several pages above and the page itself are marked", async ({ browser }) => {
  const [top, middle, database, row] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
  const [topTitle, middleTitle, databaseTitle] = [unique("Personnel"), unique("Files"), unique("Clients")];
  const { a, b } = await twoBrowsersOnOneDatabase(browser, async (page) => {
    await mutate(page, { type: "page.create", id: top, parentId: null, title: topTitle });
    await mutate(page, { type: "page.create", id: middle, parentId: top, title: middleTitle });
    await mutate(page, { type: "database.create", id: database, parentId: middle, title: databaseTitle });
    await mutate(page, { type: "row.create", id: row, databaseId: database, title: "Kim" });
    for (const id of [top, database, row]) await mutate(page, { type: "page.hideFromAi", id, hidden: true });
    return database;
  });
  // Turned off from the top down in A, the row in B always names the one that is next.
  await b.goto(`/p/${row}`);
  await a.goto(`/p/${row}`);
  for (const title of [topTitle, databaseTitle]) {
    await expectLocked(b, title);
    await expectLocked(a, title);
    await under(a).getByRole("link").click();
    await expect(a.getByLabel("Page title")).toHaveValue(title);
    await expectOn(a);
    await confirming(a, true, () => aiSwitch(a).click());
    await expectOff(a);
    await a.goto(`/p/${row}`);
  }
  await expectOn(b);
  await expectOn(a);
});

test("AI-11: a long title of the hidden page above wraps and does not make the page wider than a phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await signIn(page);
  const [parent, child] = [uuidv7(), uuidv7()];
  const title = "Personnel".repeat(20);
  await mutate(page, { type: "page.create", id: parent, parentId: null, title });
  await mutate(page, { type: "page.create", id: child, parentId: parent, title: "Notes" });
  await mutate(page, { type: "page.hideFromAi", id: parent, hidden: true });
  await page.goto(`/p/${child}`);
  await expectLocked(page, title);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test("AI-11: databases and rows have the switch too, and it reaches browser B within 1 s", async ({ browser }) => {
  const row = uuidv7();
  const { a, b, database } = await twoBrowsersOnOneDatabase(browser, async (page) => {
    const id = uuidv7();
    await mutate(page, { type: "database.create", id, parentId: null, title: unique("Clients") });
    await mutate(page, { type: "row.create", id: row, databaseId: id, title: "Kim" });
    return id;
  });
  for (const id of [database, row]) {
    for (const page of [a, b]) {
      await page.goto(`/p/${id}`);
      await expectOff(page);
    }
    await aiSwitch(a).click();
    await expectOn(b, { timeout: 1000 });
    await expectOn(a);
    await confirming(a, true, () => aiSwitch(a).click());
    await expectOff(b, { timeout: 1000 });
  }
  // Not in the row's ··· menu.
  await a.goto(`/p/${database}`);
  await a.getByRole("cell", { name: "Kim", exact: true }).hover();
  await a.getByRole("button", { name: "Actions for Kim" }).click();
  await expect(a.getByRole("menuitem")).toHaveText(["Delete"]);
});

test("AI-11: Hide from AI in the column menu marks the column's header and the property on the row page, live in browser B", async ({ browser }) => {
  const [phone, row] = [uuidv7(), uuidv7()];
  const { a, b } = await twoBrowsersOnOneDatabase(browser, async (page) => {
    const id = uuidv7();
    await mutate(page, { type: "database.create", id, parentId: null, title: unique("Clients") });
    await mutate(page, { type: "property.create", id: phone, databaseId: id, name: "Phone", propertyType: "text" });
    await mutate(page, { type: "property.create", id: uuidv7(), databaseId: id, name: "City", propertyType: "text" });
    await mutate(page, { type: "row.create", id: row, databaseId: id, title: "Kim" });
    return id;
  });
  const header = (page: Page, name: string) => page.getByRole("table", { name: "Rows" }).getByRole("columnheader").filter({ has: page.getByRole("button", { name, exact: true }) });
  const openMenu = (page: Page) => header(page, "Phone").getByRole("button", { name: "Phone", exact: true }).click();
  await expect(header(b, "Phone")).toHaveText("Phone");

  await openMenu(a);
  await a.getByRole("menuitem", { name: "Hide from AI" }).click();
  await expect(header(b, "Phone")).toContainText("Hidden from AI", { timeout: 1000 });
  await expect(header(a, "Phone")).toContainText("Hidden from AI");
  await expect(header(a, "City")).toHaveText("City");

  await b.goto(`/p/${row}`);
  const property = (name: string) => b.getByRole("region", { name: "Properties" }).locator(".property-row").filter({ hasText: name });
  await expect(property("Phone")).toContainText("Hidden from AI");
  await expect(property("City")).not.toContainText("Hidden from AI");
  // People still edit it.
  await b.getByLabel("Phone of Kim").fill("0123");
  await b.getByLabel("Phone of Kim").press("Enter");
  await expect(a.getByLabel("Phone of Kim")).toHaveValue("0123");

  await openMenu(a);
  expect(await confirming(a, false, () => a.getByRole("menuitem", { name: "Show to AI" }).click())).toContain("Phone");
  await expect(header(a, "Phone")).toContainText("Hidden from AI");
  await openMenu(a);
  await confirming(a, true, () => a.getByRole("menuitem", { name: "Show to AI" }).click());
  await expect(property("Phone")).not.toContainText("Hidden from AI", { timeout: 1000 });
  await expect(header(a, "Phone")).toHaveText("Phone");
});

test("AI-11: settings say what hiding does not cover", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Settings" }).click();
  const section = page.getByRole("region", { name: "Hidden from AI" });
  await expect(section).toContainText("Hide from AI");
  await expect(section).toContainText("links");
  await expect(section).toContainText("relation");
});
