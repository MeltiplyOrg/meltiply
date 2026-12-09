import { expect, test, type Page } from "@playwright/test";

import {
  installPerformanceCollector,
  measureJourney,
  medianMetrics,
  typedContentMatches,
  withinBudget,
  type JourneyBudget,
  type JourneyMetrics,
} from "./performance-harness";
import { signIn, waitForWorkspace } from "./workspace-session";

// Budget placement follows what each journey can actually observe (both
// traps fired in hosted CI at the previous head): lcpMs only on journeys
// that start with a fresh page load (LCP entries are delivered once per
// load, so a continuation journey like coldSignIn reads lcpMs 0), and
// inpMs only where CI proved event-timing entries are delivered before
// the snapshot. Single-click journeys (mediaNavigation, composerOpen)
// and CDP keyboard typing (composerTyping) can read inpMs 0 even when
// fast, so their responsiveness stays covered by elapsedMs/longTaskMs;
// the collector still records inpMs into the attached JSON for baselines.
const budgets = {
  coldSignIn: {
    apiMs: 9_000,
    cls: 0.2,
    elapsedMs: 18_000,
    inpMs: 500,
    longTaskMs: 4_000,
  },
  composerOpen: { apiMs: 2_500, cls: 0.08, elapsedMs: 4_000, longTaskMs: 1_500 },
  composerTyping: { apiMs: 500, cls: 0.02, elapsedMs: 3_000, longTaskMs: 1_000 },
  mediaNavigation: { apiMs: 3_000, cls: 0.08, elapsedMs: 5_000, longTaskMs: 1_500 },
  // No inpMs budget here or on warmPosts: those journeys perform no
  // discrete interaction, so worst-interaction stays 0 (never observed)
  // and a budgeted inpMs would fail closed on a healthy run.
  signInScreen: {
    apiMs: 3_000,
    cls: 0.15,
    elapsedMs: 8_000,
    lcpMs: 4_000,
    longTaskMs: 2_500,
  },
  warmPosts: {
    apiMs: 5_000,
    cls: 0.06,
    elapsedMs: 7_000,
    lcpMs: 4_000,
    longTaskMs: 2_000,
  },
} satisfies Record<string, JourneyBudget>;

const credentials = {
  email: "alpha@meltiply.local",
  name: "Alpha Creator",
  password: "MeltiplyLocal1!",
};

function postRows(page: Page) {
  return page.getByRole("table", { name: "Posts table", exact: true }).locator("[data-post-row]");
}

async function waitForPosts(page: Page): Promise<void> {
  await waitForWorkspace(page);
  await expect(page.locator("main")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
  await expect(postRows(page).first()).toBeVisible({
    timeout: 20_000,
  });
}

async function openFirstPostMedia(page: Page): Promise<void> {
  const row = postRows(page).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByRole("heading", { name: /Attachments/i }).first()).toBeVisible({
    timeout: 10_000,
  });
}

async function openComposer(page: Page): Promise<void> {
  await page.locator("main header").getByRole("button", { name: "Create post" }).click();
  await expect(page.getByPlaceholder(/what do you want to publish/i)).toBeVisible();
}

async function measureRepeated(
  page: Page,
  action: () => Promise<void>,
  repetitions = 3,
): Promise<JourneyMetrics> {
  const samples: JourneyMetrics[] = [];
  for (let index = 0; index < repetitions; index += 1) {
    samples.push(await measureJourney(page, action));
  }
  return medianMetrics(samples);
}

async function assertJourneyBudget(
  attachmentName: string,
  metrics: JourneyMetrics,
  budget: JourneyBudget,
  failureMessage: string,
): Promise<void> {
  await test.info().attach(attachmentName, {
    body: JSON.stringify(metrics, null, 2),
    contentType: "application/json",
  });
  expect(withinBudget(metrics, budget), failureMessage).toBe(true);
}

test.describe("production publishing journeys", () => {
  test.describe.configure({ retries: 0 });
  test.use({
    colorScheme: "light",
    deviceScaleFactor: 1,
    viewport: { height: 900, width: 1440 },
  });
  test.setTimeout(180_000);

  test("measures the separate public landing when its preview is configured", async ({ page }) => {
    const publicBase = process.env.MELTIPLY_E2E_PUBLIC_BASE_URL?.trim();
    test.skip(!publicBase, "Set MELTIPLY_E2E_PUBLIC_BASE_URL to measure the public landing.");
    await installPerformanceCollector(page);
    const landing = await measureJourney(page, async () => {
      await page.goto(`${publicBase}/`);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({
        timeout: 15_000,
      });
    });
    await assertJourneyBudget(
      "public-landing.json",
      landing,
      budgets.signInScreen,
      `public landing exceeded budget: ${JSON.stringify(landing)}`,
    );
  });

  test("signs in to a populated workspace and reaches Posts", async ({ page }) => {
    await installPerformanceCollector(page);
    const signInScreen = await measureJourney(page, async () => {
      await page.goto("/sign-in");
      await expect(page.getByLabel(/email address/i)).toBeVisible({ timeout: 15_000 });
    });
    await assertJourneyBudget(
      "sign-in-screen.json",
      signInScreen,
      budgets.signInScreen,
      `sign-in screen exceeded budget: ${JSON.stringify(signInScreen)}`,
    );

    const cold = await measureJourney(page, async () => {
      await page.getByLabel(/email address/i).fill(credentials.email);
      await page.getByLabel(/^password$/i).fill(credentials.password);
      await page.getByRole("button", { name: /^sign in$/i }).click();
      await page.waitForURL(/\/posts(?:\?|$)/, { timeout: 30_000 });
      await waitForPosts(page);
    });
    await assertJourneyBudget(
      "cold-signed-in-posts.json",
      cold,
      budgets.coldSignIn,
      `cold signed-in Posts exceeded budget: ${JSON.stringify(cold)}`,
    );
  });

  test("warms Posts, opens media, and types in the composer", async ({ page }) => {
    await installPerformanceCollector(page);
    await signIn(page, credentials);
    await waitForPosts(page);

    const warm = await measureRepeated(page, async () => {
      await page.reload();
      await waitForPosts(page);
    });
    await assertJourneyBudget(
      "warm-posts.json",
      warm,
      budgets.warmPosts,
      `warm Posts exceeded budget: ${JSON.stringify(warm)}`,
    );

    const media = await measureJourney(page, () => openFirstPostMedia(page));
    await assertJourneyBudget(
      "posts-to-media.json",
      media,
      budgets.mediaNavigation,
      `Posts-to-media navigation exceeded budget: ${JSON.stringify(media)}`,
    );
    await page.keyboard.press("Escape");

    const composer = await measureJourney(page, () => openComposer(page));
    await assertJourneyBudget(
      "composer-open.json",
      composer,
      budgets.composerOpen,
      `composer opening exceeded budget: ${JSON.stringify(composer)}`,
    );

    const typed = "Launch copy with emoji 🚀 and exact spacing.";
    const textarea = page.getByPlaceholder(/what do you want to publish/i);
    const typing = await measureJourney(page, async () => {
      await textarea.click();
      await page.keyboard.type(typed);
    });
    await assertJourneyBudget(
      "composer-typing.json",
      typing,
      budgets.composerTyping,
      `composer typing exceeded budget: ${JSON.stringify(typing)}`,
    );
    expect(
      typedContentMatches(await textarea.inputValue(), typed),
      "the composer lost or reordered typed content",
    ).toBe(true);
  });

  test("the gate catches delayed readiness, lost input, and layout movement", async ({ page }) => {
    await installPerformanceCollector(page);
    await signIn(page, credentials);
    await waitForPosts(page);

    const browser = page.context().browser();
    if (!browser) throw new Error("the performance journey needs a browser instance");
    const storage = await page.context().storageState();
    const delayedContext = await browser.newContext({
      storageState: storage,
      viewport: { height: 900, width: 1440 },
    });
    const delayedPage = await delayedContext.newPage();
    await installPerformanceCollector(delayedPage);
    let delayedRequests = 0;
    await delayedPage.route("**/api/v1/posts*", async (route) => {
      delayedRequests += 1;
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 9_000);
      await promise;
      await route.continue();
    });
    const delayed = await measureJourney(delayedPage, async () => {
      await delayedPage.goto(`${new URL(page.url()).origin}/posts`);
      await waitForPosts(delayedPage);
    });
    expect(
      delayedRequests,
      "the delayed readiness route never intercepted its request",
    ).toBeGreaterThan(0);
    expect(
      withinBudget(delayed, budgets.warmPosts),
      `delayed readiness was not caught: ${JSON.stringify(delayed)}`,
    ).toBe(false);

    expect(typedContentMatches("launch copy", "launch copy")).toBe(true);
    expect(typedContentMatches("launch cpy", "launch copy")).toBe(false);

    const shifted = await measureJourney(delayedPage, async () => {
      await delayedPage.evaluate(() => {
        const banner = document.createElement("div");
        banner.style.height = "320px";
        banner.style.background = "red";
        document.body.prepend(banner);
      });
      await delayedPage.waitForFunction((budget) => {
        const target = window as Window & { __meltiplyPerf?: { cls: number } };
        return (target.__meltiplyPerf?.cls ?? 0) > budget;
      }, budgets.warmPosts.cls);
    });
    expect(shifted.cls).toBeGreaterThan(budgets.warmPosts.cls);
    await delayedContext.close();
  });
});
