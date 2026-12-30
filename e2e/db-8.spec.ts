import { expect, test, type Locator, type Page } from "@playwright/test";
import { signIn } from "./helpers.ts";

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "database table, desktop only");
});

const id = () => {
  const hex = Date.now().toString(16).padStart(12, "0") + "7" + Math.random().toString(16).slice(2, 5).padEnd(3, "0") + "8" + Math.random().toString(16).slice(2, 5).padEnd(3, "0") + Math.random().toString(16).slice(2, 14).padEnd(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};

async function mutate(page: Page, m: Record<string, unknown>) {
  const res = await page.request.post("/api/mutations", { data: m });
  expect(res.ok(), JSON.stringify(m)).toBe(true);
}

/** The local calendar day `n` days from today, as YYYY-MM-DD (the server runs on the same machine). */
function day(n: number): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** How the browser writes a YYYY-MM-DD day. */
const local = (page: Page, value: string) =>
  page.evaluate((v) => {
    const [y, m, d] = v.split("-").map(Number) as [number, number, number];
    return new Date(y, m - 1, d).toLocaleDateString();
  }, value);

async function funding(page: Page, data: [string, string | null][]) {
  await signIn(page);
  const database = id();
  const due = id();
  await mutate(page, { type: "database.create", id: database, parentId: null, title: `Funding ${Math.random().toString(36).slice(2, 8)}` });
  await mutate(page, { type: "property.create", id: due, databaseId: database, name: "Due", propertyType: "date" });
  const rows: Record<string, string> = {};
  for (const [title, value] of data) {
    const row = (rows[title] = id());
    await mutate(page, { type: "row.create", id: row, databaseId: database, title });
    if (value !== null) await mutate(page, { type: "cell.set", rowId: row, propertyId: due, value });
  }
  return { database, due, rows };
}

test("DB-8: a saved view with \"before today\" shows only overdue rows", async ({ page }) => {
  const { database, due } = await funding(page, [["Late", day(-2)], ["Now", day(0)], ["Next", day(5)], ["Open", null]]);
  await mutate(page, { type: "view.create", id: id(), databaseId: database, name: "Overdue", filters: [{ property: due, op: "before", value: "today" }], sort: null });
  await page.goto(`/p/${database}`);
  const table = page.getByRole("table", { name: "Rows" });
  await expect(table.getByRole("row")).toHaveCount(5);
  await page.getByRole("tab", { name: "Overdue" }).click();
  await expect(page.getByRole("button", { name: "Due before today", exact: true })).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table.getByRole("link", { name: "Late" })).toBeVisible();
});

test("DB-8: the filter editor offers a date, today and days from or ago", async ({ page }) => {
  const { database } = await funding(page, [["Late", day(-2)], ["Now", day(0)], ["Next", day(5)], ["Far", day(60)]]);
  await page.goto(`/p/${database}`);
  const table = page.getByRole("table", { name: "Rows" });
  await page.getByRole("button", { name: "+ Filter" }).click();
  await page.getByRole("menuitem", { name: "Due" }).click();
  const editor = page.getByRole("dialog", { name: "Filter Due" });
  await editor.getByLabel("Operator").selectOption("before");
  await editor.getByLabel("Value").selectOption("days from today");
  await editor.getByLabel("Days", { exact: true }).fill("30");
  await expect(page.getByRole("button", { name: "Due before 30 days from today", exact: true })).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(4);
  await editor.getByLabel("Value").selectOption("days ago");
  await editor.getByLabel("Days", { exact: true }).fill("1");
  await expect(page.getByRole("button", { name: "Due before 1 day ago", exact: true })).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(2);
  await editor.getByLabel("Value").selectOption("today");
  await expect(page.getByRole("button", { name: "Due before today", exact: true })).toBeVisible();
  await editor.getByLabel("Operator").selectOption("is");
  await editor.getByLabel("Value").selectOption("a date");
  await editor.getByLabel("Date", { exact: true }).fill(day(5));
  await expect(page.getByRole("button", { name: `Due is ${await local(page, day(5))}`, exact: true })).toBeVisible();
  await expect(table.getByRole("link", { name: "Next" })).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(2);
});

test("DB-8: picking a date in a cell's date picker saves it and shows it in the local format", async ({ page }) => {
  await signIn(page);
  const database = id();
  await mutate(page, { type: "database.create", id: database, parentId: null, title: `Dates ${Math.random().toString(36).slice(2, 8)}` });
  const row = id();
  await mutate(page, { type: "row.create", id: row, databaseId: database, title: "Ann" });
  await page.goto(`/p/${database}`);
  await page.getByRole("button", { name: "+ Add property" }).click();
  const dialog = page.getByRole("dialog", { name: "Add property" });
  await dialog.getByLabel("Property name").fill("Due");
  await dialog.getByLabel("Type").selectOption("Date");
  await dialog.getByRole("button", { name: "Add" }).click();

  await page.getByRole("button", { name: "Due of Ann" }).click();
  const cell = page.getByLabel("Due of Ann");
  await expect(cell).toHaveAttribute("type", "date");
  await cell.fill("2027-03-01");
  await cell.press("Enter");
  const shown = await local(page, "2027-03-01");
  await expect(page.getByRole("button", { name: "Due of Ann" })).toHaveText(shown);
  await page.reload();
  await expect(page.getByRole("button", { name: "Due of Ann" })).toHaveText(shown);
  await page.goto(`/p/${row}`);
  await expect(page.getByLabel("Due of Ann")).toHaveValue("2027-03-01");
});

test("DB-8: typing a date saves once, an incomplete date keeps the saved one, and Escape restores it", async ({ page }) => {
  const { rows } = await funding(page, [["Ann", "2027-03-01"]]);
  await page.goto(`/p/${rows.Ann}`);
  const cell = page.getByLabel("Due of Ann");
  await expect(cell).toHaveValue("2027-03-01");
  let saves = 0;
  page.on("request", (r) => r.url().endsWith("/api/mutations") && r.postData()?.includes("cell.set") && saves++);
  const reloaded = async () => {
    await page.reload();
    return expect(page.getByLabel("Due of Ann"));
  };

  // Typed key by key (the same day and month, so the order of the two does not matter): the year passes through 0002 on the way.
  await cell.focus();
  await page.keyboard.type("05052028");
  expect(saves).toBe(0);
  await cell.press("Enter");
  await (await reloaded()).toHaveValue("2028-05-05");
  expect(saves).toBe(1);

  // A cleared month makes the date incomplete: leaving the cell must not clear the saved one.
  await cell.focus();
  await page.keyboard.press("Backspace");
  await page.getByLabel("Page title").click();
  await expect(page.getByRole("alert")).toHaveText("Enter a complete date");
  await cell.focus();
  await cell.press("Escape");
  await expect(cell).toHaveValue("2028-05-05");
  await (await reloaded()).toHaveValue("2028-05-05");
  expect(saves).toBe(1);
});

/** Records which inputs were asked to open their picker: the browser's own popup can't be driven. */
async function watchPicker(page: Page) {
  await page.addInitScript(() => {
    const opened: string[] = ((window as unknown as { opened: string[] }).opened = []);
    HTMLInputElement.prototype.showPicker = function () {
      opened.push(`${this.type} ${this.getAttribute("aria-label")}`);
    };
  });
  return () => page.evaluate(() => (window as unknown as { opened: string[] }).opened);
}

test("DB-8: every date cell shows a calendar button without hovering or editing, in the table and on the row page", async ({ page }) => {
  const { database, rows } = await funding(page, [["Ann", "2027-03-01"], ["Ben", null]]);
  await page.goto(`/p/${database}`);
  await expect(page.getByRole("button", { name: "Choose Due date of Ann" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose Due date of Ben" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Due of Ann", exact: true })).toHaveText(await local(page, "2027-03-01"));
  await page.goto(`/p/${rows.Ben}`);
  await expect(page.getByRole("button", { name: "Choose Due date of Ben" })).toBeVisible();
});

test("DB-8: one click on the calendar button opens that cell's date picker, and choosing nothing changes nothing", async ({ page }) => {
  const opened = await watchPicker(page);
  const { database, rows } = await funding(page, [["Ann", "2027-03-01"], ["Ben", null]]);
  let saves = 0;
  page.on("request", (r) => r.url().endsWith("/api/mutations") && r.postData()?.includes("cell.set") && saves++);
  await page.goto(`/p/${database}`);
  const button = page.getByRole("button", { name: "Choose Due date of Ben" });
  const input = page.getByLabel("Due of Ben", { exact: true });
  await button.click();
  expect(await opened()).toEqual(["date Due of Ben"]);
  await expect(input).toBeFocused();
  await page.getByLabel("Page title").click();
  await expect(page.getByRole("button", { name: "Due of Ben", exact: true })).toHaveText("");

  // The keyboard reaches it too, and clicking it while editing keeps what is not saved yet.
  await button.press("Enter");
  expect(await opened()).toHaveLength(2);
  await page.keyboard.type("04042027");
  await button.click();
  expect(await opened()).toHaveLength(3);
  await expect(input).toHaveValue("2027-04-04");
  expect(saves).toBe(0);
  await input.press("Enter");
  await expect(page.getByRole("button", { name: "Due of Ben", exact: true })).toHaveText(await local(page, "2027-04-04"));
  expect(saves).toBe(1);

  await page.goto(`/p/${rows.Ann}`);
  await page.getByRole("button", { name: "Choose Due date of Ann" }).click();
  expect(await opened()).toEqual(["date Due of Ann"]);
  await page.getByLabel("Page title").click();
  await expect(page.getByLabel("Due of Ann", { exact: true })).toHaveValue("2027-03-01");
  expect(saves).toBe(1);
});

/** Firefox forgets that a date is incomplete as soon as the page writes to the input. This makes Chromium do the same. */
async function forgetsLikeFirefox(page: Page) {
  await page.addInitScript(() => {
    const written = new WeakSet<Element>();
    window.addEventListener("input", (e) => written.delete(e.target as Element), true);
    const proto = HTMLInputElement.prototype;
    for (const name of ["value", "defaultValue"] as const) {
      const real = Object.getOwnPropertyDescriptor(proto, name)!;
      Object.defineProperty(proto, name, { ...real, set(v) { written.add(this as Element); real.set!.call(this, v); } });
    }
    const setAttribute = proto.setAttribute;
    proto.setAttribute = function (name, v) {
      if (name === "value") written.add(this);
      setAttribute.call(this, name, v);
    };
    const validity = Object.getOwnPropertyDescriptor(proto, "validity")!;
    Object.defineProperty(proto, "validity", {
      ...validity,
      get() {
        const state = validity.get!.call(this) as ValidityState;
        return written.has(this as Element) ? { badInput: false, valid: state.valid } : state;
      },
    });
  });
}

test("DB-8: a half-deleted date keeps the saved one in a browser that forgets after a write, and clearing every part empties it", async ({ page }) => {
  await forgetsLikeFirefox(page);
  const { database } = await funding(page, [["Ann", "2027-03-01"]]);
  await page.goto(`/p/${database}`);
  let saves = 0;
  page.on("request", (r) => r.url().endsWith("/api/mutations") && r.postData()?.includes("cell.set") && saves++);
  const text = page.getByRole("button", { name: "Due of Ann", exact: true });
  const input = page.getByLabel("Due of Ann", { exact: true });
  const shown = await local(page, "2027-03-01");

  await text.click();
  await page.keyboard.press("Backspace");
  await page.getByLabel("Page title").click();
  await expect(page.getByRole("alert")).toHaveText("Enter a complete date");
  await input.press("Escape");
  await expect(text).toHaveText(shown);
  await page.reload();
  await expect(text).toHaveText(shown);
  expect(saves).toBe(0);

  await text.click();
  for (const key of ["Backspace", "Tab", "Backspace", "Tab", "Backspace"]) await page.keyboard.press(key);
  await page.getByLabel("Page title").click();
  await expect(text).toHaveText("");
  await page.reload();
  await expect(text).toHaveText("");
  expect(saves).toBe(1);
});

/** The values sent by cell.set from here on. */
function sentCells(page: Page) {
  const sent: string[] = [];
  page.on("request", (r) => {
    const body = r.url().endsWith("/api/mutations") ? r.postDataJSON() : null;
    if (body?.type === "cell.set") sent.push(body.value);
  });
  return sent;
}

/** What a popup does to its input: sets the value and fires these events, with no key reaching the input. */
const popup = (input: Locator, value: string, events: ("input" | "change")[]) =>
  input.evaluate((el, [v, names]) => {
    // The browser's own setter: a popup does not go through the page's (React watches that one).
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
    for (const name of names as string[]) el.dispatchEvent(new Event(name, { bubbles: true }));
  }, [value, events] as const);

test("DB-8: a day chosen in the picker is saved at once, in the table and on the row page, and leaving sends no second save", async ({ page }) => {
  await watchPicker(page);
  const { database, rows } = await funding(page, [["Ann", "2027-03-01"]]);
  const sent = sentCells(page);
  await page.goto(`/p/${database}`);
  const input = page.getByLabel("Due of Ann", { exact: true });
  await page.getByRole("button", { name: "Choose Due date of Ann" }).click();
  await input.fill("2027-03-20");
  await expect.poll(() => sent).toEqual(["2027-03-20"]);
  await page.getByLabel("Page title").click();
  await expect(page.getByRole("button", { name: "Due of Ann", exact: true })).toHaveText(await local(page, "2027-03-20"));
  expect(sent).toEqual(["2027-03-20"]);

  await page.goto(`/p/${rows.Ann}`);
  await page.getByRole("button", { name: "Choose Due date of Ann" }).click();
  await input.fill("2027-03-21");
  await expect.poll(() => sent).toEqual(["2027-03-20", "2027-03-21"]);
  await page.getByLabel("Page title").click();
  await page.reload();
  await expect(input).toHaveValue("2027-03-21");
  expect(sent).toHaveLength(2);

  // A popup closing, or a reload, can take the focus in the same moment, before the server has answered.
  await input.focus();
  await input.evaluate((el) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "2027-03-22");
    for (const name of ["input", "change"]) el.dispatchEvent(new Event(name, { bubbles: true }));
    (el as HTMLInputElement).blur();
  });
  await page.reload();
  await expect(input).toHaveValue("2027-03-22");
  expect(sent).toEqual(["2027-03-20", "2027-03-21", "2027-03-22"]);
});

test("DB-8: moving about in the picker saves nothing until a day is chosen, and its Clear saves at once", async ({ page }) => {
  const { rows } = await funding(page, [["Ann", "2027-03-01"]]);
  const sent = sentCells(page);
  await page.goto(`/p/${rows.Ann}`);
  const input = page.getByLabel("Due of Ann", { exact: true });
  await input.focus();
  // Chrome: the month arrows and arrow keys only fire "input"; choosing fires "change" too.
  await popup(input, "2027-04-01", ["input"]);
  await popup(input, "2027-04-02", ["input"]);
  await expect(input).toHaveValue("2027-04-02");
  expect(sent).toEqual([]);
  await popup(input, "2027-04-02", ["change"]);
  await expect.poll(() => sent).toEqual(["2027-04-02"]);
  // Firefox's Clear only fires "input".
  await popup(input, "", ["input"]);
  await expect.poll(() => sent).toEqual(["2027-04-02", ""]);
});

test("DB-8: typing and picking in one cell: a typed date waits for Enter, a picked one does not", async ({ page }) => {
  await watchPicker(page);
  const { rows } = await funding(page, [["Ann", "2027-03-01"]]);
  const sent = sentCells(page);
  await page.goto(`/p/${rows.Ann}`);
  const input = page.getByLabel("Due of Ann", { exact: true });
  const button = page.getByRole("button", { name: "Choose Due date of Ann" });

  await input.focus();
  await page.keyboard.type("05052028");
  await button.click();
  expect(sent).toEqual([]);
  await input.fill("2028-06-06");
  await expect.poll(() => sent).toEqual(["2028-06-06"]);

  // Picked, then typed: the typed one passes through years such as 0002, which must not be saved.
  await input.press("Escape");
  await page.getByLabel("Page title").click();
  await input.focus();
  await page.keyboard.type("07072029");
  expect(sent).toEqual(["2028-06-06"]);
  await input.press("Enter");
  await expect.poll(() => sent).toEqual(["2028-06-06", "2029-07-07"]);
});
