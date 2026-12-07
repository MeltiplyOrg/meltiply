import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { expect } from "@playwright/test";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const viewports = { desktop: { width: 1280, height: 900 }, phone: { width: 390, height: 844 } };

function gatePostsRead() {
  const original = window.fetch.bind(window);
  const gate = Promise.withResolvers();
  window.releasePosts = () => {
    window.layoutShift = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.layoutShift += entry.value;
    }).observe({ type: "layout-shift" });
    gate.resolve();
  };
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.pathname === "/api/v1/posts") await gate.promise;
    return original(input, init);
  };
}

function tableGeometry() {
  const box = (selector) => {
    const rect = document.querySelector(`main ${selector}`)?.getBoundingClientRect();
    if (!rect) return null;
    const { x, y, width, height } = rect;
    return [x, y, width, height].map(Math.round);
  };
  return {
    head: box("thead tr"),
    group: box("[data-post-group-row]"),
    row: box("[data-post-row]"),
    caption: box("[data-post-row] > td:nth-child(2)"),
  };
}

async function settle(page) {
  const started = await page.evaluate(() => performance.now());
  await page.waitForFunction((since) => performance.now() - since > 600, started);
}

async function measurePostsReveal(browser, origin, { theme, size, reducedMotion }) {
  const context = await browser.newContext({ viewport: viewports[size], reducedMotion });
  await context.addInitScript(gatePostsRead);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/posts?meltiply-theme=${theme}`);
    await page.locator("main [data-post-row]").first().waitFor({ state: "attached" });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await settle(page);
    await page.screenshot({
      path: `artifacts/ui-preview/skeleton-${theme}-${size}-${reducedMotion}.png`,
    });
    await page.addScriptTag({ content: await readFile(axePath, "utf8") });
    const loading = await page.evaluate(async () => {
      const skeleton = document.querySelector("main [data-measured-skeleton]");
      const drawn = skeleton?.querySelector("[skullet-layer]")?.shadowRoot;
      const bones = [...(drawn?.querySelectorAll("[skullet-rect]") ?? [])];
      const token = document.createElement("div");
      token.style.backgroundColor = "var(--muted)";
      document.body.append(token);
      const muted = getComputedStyle(token).backgroundColor;
      token.remove();
      return {
        bones: bones.length,
        offToken: bones.filter((bone) => getComputedStyle(bone).backgroundColor !== muted).length,
        loopingAnimations: bones
          .flatMap((bone) => bone.getAnimations())
          .filter((animation) => animation.effect.getTiming().iterations === Infinity).length,
        violations: (await window.axe.run("main")).violations.map(
          ({ id, nodes }) => `${id}: ${nodes.map((node) => node.target.join(" ")).join(", ")}`,
        ),
      };
    });
    const before = await page.evaluate(tableGeometry);
    await page.evaluate(() => window.releasePosts());
    await expect(page.getByRole("row").nth(1)).toBeVisible();
    await settle(page);
    const after = await page.evaluate(tableGeometry);
    return {
      theme,
      size,
      reducedMotion,
      ...loading,
      before,
      after,
      layoutShift: await page.evaluate(() => window.layoutShift),
      storedShapes: await page.evaluate(() => localStorage.getItem("skullet:shapes")),
    };
  } finally {
    await context.close();
  }
}

function storedShapes() {
  return localStorage.getItem("skullet:shapes");
}

function calendarOverlayDrift() {
  const ghost = document.querySelector("main [data-measured-skeleton] [skullet-ghost] > .grid");
  const live = document.querySelector("main [data-measured-skeleton]").parentElement;
  const cells = [...live.querySelector(":scope > .grid").children];
  const box = (element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return [x, y, width, height].map(Math.round).join();
  };
  return {
    cells: cells.length,
    misaligned: cells.filter((cell, index) => box(cell) !== box(ghost.children[index])).length,
    spilling: [...ghost.children].filter((cell) => {
      const { bottom } = cell.getBoundingClientRect();
      return [...cell.querySelectorAll("*")].some(
        (child) => child.getClientRects().length && child.getBoundingClientRect().bottom > bottom,
      );
    }).length,
  };
}

async function verifyCalendarOverlay(browser, origin, options) {
  const context = await browser.newContext(options);
  await context.addInitScript(gatePostsRead);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/posts?view=calendar`);
    await page.locator("main [skullet-ghost]").waitFor({ state: "attached" });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await settle(page);
    const { cells, ...drift } = await page.evaluate(calendarOverlayDrift);
    assert.ok(cells >= 28, `calendar placeholder covers a month, saw ${cells} cells`);
    assert.deepEqual(drift, { misaligned: 0, spilling: 0 }, `${options.viewport.width}px`);
    assert.equal(
      await page.evaluate(storedShapes),
      null,
      "calendar: no content shape is persisted",
    );
  } finally {
    await context.close();
  }
}

const entrySurfaces = [
  {
    path: "/sign-in?previewScenario=signed-out",
    hold: "setup-status",
    label: "Checking installation…",
    action: "Sign in",
  },
  {
    path: "/invitations/accept?token=preview-invitation&previewScenario=signed-out",
    hold: "workspace-invitations",
    label: "Checking invitation…",
    action: "Create account",
  },
  { path: "/posts", hold: "get-session", label: "Loading Meltiply…" },
];

function gateRead(fragment) {
  const original = window.fetch.bind(window);
  const gate = Promise.withResolvers();
  window.releaseRead = gate.resolve;
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.pathname.includes(fragment)) await gate.promise;
    return original(input, init);
  };
}

function actionBox({ action, inSample }) {
  const button = [...document.querySelectorAll("button")].find(
    (element) =>
      element.textContent.trim() === action &&
      Boolean(element.closest("[skullet-ghost]")) === inSample,
  );
  const { x, y, width, height } = button.getBoundingClientRect();
  return [x, y, width, height].map(Math.round);
}

async function verifyEntrySurface(browser, origin, { path, hold, label, action }) {
  const context = await browser.newContext({ viewport: viewports.desktop });
  await context.addInitScript(gateRead, hold);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}${path}`);
    await page.locator("[data-measured-skeleton] [skullet-layer]").waitFor({ state: "attached" });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await settle(page);
    await expect(page.getByRole("status").filter({ hasText: label })).toHaveCount(1);
    await expect(page.locator("[data-measured-skeleton]")).toHaveCount(1);
    await page.addScriptTag({ content: await readFile(axePath, "utf8") });
    const violations = await page.evaluate(async () =>
      (await window.axe.run("#root")).violations.map(({ id }) => id),
    );
    assert.deepEqual(violations, [], `${path}: axe`);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("skullet:shapes")),
      null,
      `${path}: no content shape is persisted`,
    );
    if (!action) return;
    const before = await page.evaluate(actionBox, { action, inSample: true });
    await page.evaluate(() => window.releaseRead());
    await expect(page.getByRole("button", { name: action, exact: true })).toBeVisible();
    await settle(page);
    const after = await page.evaluate(actionBox, { action, inSample: false });
    assert.deepEqual(after, before, `${path}: the main action keeps its place`);
  } finally {
    await context.close();
  }
}

const dashboardSurfaces = [
  { path: "/channels", hold: "/api/v1/platforms", label: "Loading…" },
  { path: "/analytics", hold: "/api/v1/analytics/", label: "Loading analytics…" },
  { path: "/queues", hold: "/api/v1/queues", label: "Loading Queues…" },
  {
    path: "/settings?section=publishing",
    hold: "/api/v1/publishing-preferences",
    label: "Loading publishing preferences…",
  },
  { path: "/settings?section=administration", hold: "/members", label: "Loading members…" },
  {
    path: "/settings?section=administration",
    hold: "/audit",
    label: "Loading audit entries…",
    tab: "Audit",
  },
];

async function verifyDashboardSurface(browser, origin, { path, hold, label, tab }) {
  const context = await browser.newContext({ viewport: viewports.desktop });
  await context.addInitScript(gateRead, hold);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}${path}`);
    if (tab) await page.getByRole("tab", { name: tab, exact: true }).click();
    const skeleton = page.locator(`main [data-measured-skeleton="${label}"]`);
    await expect(skeleton.locator("[skullet-layer]").first()).toBeAttached();
    await settle(page);
    assert.equal(await page.evaluate(storedShapes), null, `${path} ${label}: loading shapes`);
    await page.evaluate(() => window.releaseRead());
    await expect(skeleton).toHaveCount(0);
    await settle(page);
    assert.equal(await page.evaluate(storedShapes), null, `${path} ${label}: revealed shapes`);
  } finally {
    await context.close();
  }
}

const devBoxSurfaces = [
  {
    path: "/posts?view=table",
    label: "Loading posts…",
    loaded: (page) => page.getByRole("row").nth(1),
    heightDelta: [0, 0],
  },
  {
    path: "/posts?view=grid",
    label: "Loading posts…",
    loaded: (page) => page.getByRole("checkbox", { name: "Select all visible posts" }),
    heightDelta: [0, 0],
  },
  {
    path: "/queues",
    label: "Loading Queues…",
    loaded: (page) => page.getByRole("heading", { name: "Morning momentum" }).first(),
    heightDelta: [450, 490],
  },
  {
    path: "/channels",
    label: "Loading…",
    loaded: (page) => page.getByText("Alpha Channel", { exact: true }).first(),
    heightDelta: [440, 480],
  },
  {
    path: "/analytics",
    label: "Loading analytics…",
    loaded: (page) => page.getByRole("heading", { name: "Performance trend" }),
    heightDelta: [1900, 2100],
  },
];

function answerProfileAfterOnboarding() {
  const original = window.fetch.bind(window);
  let onboarding;
  window.orderNextProfileRead = () => {
    onboarding = Promise.withResolvers();
  };
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input, location.href);
    if (pathname === "/api/v1/users/me") await onboarding?.promise;
    const response = await original(input, init);
    if (pathname === "/api/v1/onboarding") onboarding?.resolve();
    return response;
  };
}

async function verifyDevBoxTools(browser, origin, { path, label, loaded, heightDelta }) {
  const context = await browser.newContext({ viewport: viewports.desktop });
  await context.addInitScript(answerProfileAfterOnboarding);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}${path}`);
    await page.getByRole("button", { name: "Reject optional", exact: true }).click();
    const content = loaded(page);
    await expect(content).toBeVisible();
    const skeleton = page.locator("main [data-measured-skeleton]");
    await expect(skeleton).toHaveCount(0);
    await page.getByRole("button", { name: "Expand DevBox", exact: true }).click();
    await page.getByRole("tab", { name: "Skeletons", exact: true }).click();
    const devbox = page.getByRole("region", { name: "Meltiply DevBox", exact: true });
    await page.evaluate(() => window.orderNextProfileRead());
    await devbox.getByRole("radio", { name: "Skeleton", exact: true }).click();
    await expect(skeleton).toBeVisible();
    await expect(skeleton).toHaveAttribute("data-measured-skeleton", label);
    await settle(page);
    const slot = await skeleton.evaluate((element) => {
      const { width, height } = element.parentElement.getBoundingClientRect();
      return [width, height].map((side) => Math.round(side * 10) / 10).join("×");
    });
    await devbox.getByRole("button", { name: "Capture", exact: true }).click();
    const captured = devbox
      .getByRole("listitem")
      .filter({ hasText: `measured "${label}" — ${slot} ` });
    await expect(captured).toHaveCount(1);
    await devbox.getByRole("radio", { name: "Rendered", exact: true }).click();
    await expect(skeleton).toHaveCount(0);
    await expect(content).toBeVisible();
    await settle(page);
    await devbox.getByRole("button", { name: "Compare", exact: true }).click();
    assert.equal(await page.evaluate(storedShapes), null, `${path}: no content shape is persisted`);
    const diffed = captured.filter({ hasText: "→" });
    await expect(diffed, `${path}: Compare reports the captured slot`).toHaveCount(1);
    const compared = await diffed.innerText();
    const [, width, height] = /\(Δ(-?[\d.]+),(-?[\d.]+)\)$/.exec(compared) ?? [];
    console.log(path, compared);
    assert.equal(Number(width), 0, compared);
    const [least, most] = heightDelta;
    assert.ok(Number(height) >= least && Number(height) <= most, compared);
  } finally {
    await context.close();
  }
}

export async function verifyPostsSkeleton(browser, origin) {
  const reports = [];
  for (const theme of ["light", "dark"])
    for (const size of ["desktop", "phone"])
      reports.push(
        await measurePostsReveal(browser, origin, { theme, size, reducedMotion: "no-preference" }),
      );
  reports.push(
    await measurePostsReveal(browser, origin, {
      theme: "light",
      size: "desktop",
      reducedMotion: "reduce",
    }),
  );
  console.log(JSON.stringify(reports));
  for (const report of reports) {
    const scenario = `${report.theme} ${report.size} ${report.reducedMotion}`;
    assert.ok(report.bones > 0, `${scenario}: the skeleton draws bones`);
    assert.equal(report.offToken, 0, `${scenario}: bones take the muted token`);
    assert.deepEqual(report.violations, [], `${scenario}: axe`);
    assert.equal(
      report.loopingAnimations > 0,
      report.reducedMotion === "no-preference",
      `${scenario}: only reduced motion holds the skeleton still`,
    );
    assert.deepEqual(report.after, report.before, `${scenario}: rows keep their geometry`);
    assert.equal(report.layoutShift, 0, `${scenario}: no layout shift on reveal`);
    assert.equal(report.storedShapes, null, `${scenario}: no content shape is persisted`);
  }
  await verifyCalendarOverlay(browser, origin, { viewport: viewports.desktop });
  await verifyCalendarOverlay(browser, origin, { viewport: viewports.phone, hasTouch: true });
  for (const surface of entrySurfaces) await verifyEntrySurface(browser, origin, surface);
  for (const surface of dashboardSurfaces) await verifyDashboardSurface(browser, origin, surface);
  for (const surface of devBoxSurfaces) await verifyDevBoxTools(browser, origin, surface);
}
