import { expect, test } from "@playwright/test";

test("sidebar nav items open the matching views", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Viocode|No board selected/i }).first()).toBeVisible({ timeout: 20_000 });

  const nav = page.locator(".desktop-nav");
  await nav.getByRole("button", { name: /^Rooms/ }).click();
  await expect(page.getByRole("heading", { name: "Rooms", exact: true })).toBeVisible();
  await expect(page.locator(".rooms-list")).toBeVisible();

  await nav.getByRole("button", { name: /^Agents/ }).click();
  await expect(page.getByRole("heading", { name: "Agents", exact: true })).toBeVisible();

  await nav.getByRole("button", { name: /^Saved/ }).click();
  await expect(page.getByRole("heading", { name: "Saved messages" })).toBeVisible();

  await nav.getByRole("button", { name: /^Settings/ }).click();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();

  await nav.getByRole("button", { name: /^Board/ }).click();
  await expect(page.getByRole("button", { name: "New Card", exact: true })).toBeVisible();

  const shell = page.locator(".shell");
  const box = await shell.boundingBox();
  const viewport = page.viewportSize();
  expect(box).toBeTruthy();
  expect(viewport).toBeTruthy();
  expect(Math.round(box!.x)).toBe(0);
  expect(Math.round(box!.y)).toBe(0);
  expect(Math.round(box!.width)).toBe(viewport!.width);
  expect(Math.round(box!.height)).toBe(viewport!.height);
  await expect(page.locator(".traffic")).toHaveCount(0);
  await expect(page.getByText("localhost:5173")).toHaveCount(0);
});
