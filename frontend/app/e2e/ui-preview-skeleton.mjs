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
      const skeleton = document.querySelector("[data-measured-skeleton]");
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

async function verifyDevBoxTools(browser, origin) {
  const context = await browser.newContext({ viewport: viewports.desktop });
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/posts`);
    await page.getByRole("button", { name: "Reject optional", exact: true }).click();
    await expect(page.getByRole("row").nth(1)).toBeVisible();
    await page.getByRole("button", { name: "Expand DevBox", exact: true }).click();
    await page.getByRole("tab", { name: "Skeletons", exact: true }).click();
    const devbox = page.getByRole("region", { name: "Meltiply DevBox", exact: true });
    const skeleton = page.locator("[data-measured-skeleton]");
    await devbox.getByRole("radio", { name: "Skeleton", exact: true }).click();
    await expect(skeleton).toBeVisible();
    await devbox.getByRole("button", { name: "Capture", exact: true }).click();
    const captured = devbox.getByRole("listitem").filter({ hasText: 'measured "Loading posts…"' });
    await expect(captured).toBeVisible();
    await devbox.getByRole("radio", { name: "Rendered", exact: true }).click();
    await expect(skeleton).toHaveCount(0);
    await expect(page.getByRole("row").nth(1)).toBeVisible();
    await settle(page);
    await devbox.getByRole("button", { name: "Compare", exact: true }).click();
    const compared = await captured.filter({ hasText: "→" }).innerText();
    const [, width, height] = /\(Δ(-?[\d.]+),(-?[\d.]+)\)$/.exec(compared) ?? [];
    console.log(compared);
    assert.equal(Number(width), 0, compared);
    assert.ok(Math.abs(Number(height)) <= 4, compared);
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
  await verifyDevBoxTools(browser, origin);
}
