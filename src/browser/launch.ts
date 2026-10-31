import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

let browser: Browser | undefined;
let context: BrowserContext | undefined;
let page: Page | undefined;

/** Browser startup is purely mechanical: no model initialization or observation. */
export async function initBrowser(targetUrl = 'https://example.com') {
  if (!browser?.isConnected()) {
    const headless = process.env.HEADLESS === 'true';
    try {
      browser = await chromium.launch({ headless, ...(headless ? {} : { channel: 'chrome' }) });
    } catch {
      browser = await chromium.launch({ headless, ...(headless ? { channel: 'chrome' } : {}) });
    }
  }
  await context?.close().catch(() => {});
  context = await browser.newContext();
  page = await context.newPage();
  context.on('page', (opened) => {
    page = opened;
  });
  await page.goto(targetUrl, { waitUntil: 'commit', timeout: 15000 });
  console.log(`[browser] ready: ${page.url()}`);
  return { page, browser, context };
}

export function getPage(): Page {
  if (!page || page.isClosed()) throw new Error('browser page is closed or not initialized');
  return page;
}

export function getBrowser(): Browser {
  if (!browser?.isConnected()) throw new Error('browser is not connected');
  return browser;
}

export async function closeBrowser(): Promise<void> {
  await browser?.close();
  browser = undefined;
  context = undefined;
  page = undefined;
}
