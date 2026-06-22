import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { safeScreenshotName, screenshotPublicPath } from './utils.js';

const MENU_LINK_SELECTOR = [
  'header nav a',
  'header a',
  'nav a',
  '[role="navigation"] a',
  '.navbar a',
  '.main-navigation a',
  '.site-navigation a',
  '.primary-menu a',
  '.menu a',
  '#menu a'
].join(',');

const MOBILE_MENU_SELECTORS = [
  'button[aria-label*="menu" i]',
  'button[aria-controls*="menu" i]',
  'button[aria-controls*="nav" i]',
  'button[aria-label*="navigation" i]',
  '.menu-toggle',
  '.navbar-toggler',
  '.hamburger',
  '.mobile-menu-toggle',
  '.mobile-nav-toggle',
  '[data-bs-toggle="collapse"]',
  '[data-toggle="collapse"]',
  '[data-target*="menu" i]'
];

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function matchesMenuLabel(text, type) {
  const value = cleanText(text);
  if (type === 'contact') {
    return value === 'contact' || value === 'contact us' || /^contact\b/.test(value);
  }
  return value === 'news' || /^news\b/.test(value);
}

async function findMenuAnchor(page, type) {
  const anchors = page.locator(MENU_LINK_SELECTOR);
  const count = Math.min(await anchors.count(), 300);
  for (let index = 0; index < count; index += 1) {
    const anchor = anchors.nth(index);
    try {
      if (!(await anchor.isVisible())) continue;
      const isFooterLink = await anchor.evaluate((element) => Boolean(element.closest('footer, .site-footer, #footer, [role="contentinfo"]'))).catch(() => false);
      if (isFooterLink) continue;
      const box = await anchor.boundingBox();
      const viewport = page.viewportSize();
      if (!box || (viewport && box.y > viewport.height + 120)) continue;
      const text = [
        await anchor.innerText().catch(() => ''),
        await anchor.getAttribute('aria-label'),
        await anchor.getAttribute('title')
      ].filter(Boolean).join(' ');
      if (!matchesMenuLabel(text, type)) continue;
      return {
        index,
        text: cleanText(text),
        href: await anchor.getAttribute('href')
      };
    } catch {
      // Ignore detached or inaccessible elements and continue looking.
    }
  }
  return null;
}

async function openMobileMenu(page) {
  for (const selector of MOBILE_MENU_SELECTORS) {
    const candidates = page.locator(selector);
    const count = Math.min(await candidates.count(), 20);
    for (let index = 0; index < count; index += 1) {
      const button = candidates.nth(index);
      try {
        if (!(await button.isVisible())) continue;
        await button.click({ timeout: 5000 });
        await page.waitForTimeout(700);
        return { found: true, opened: true, selector };
      } catch {
        // Try another visible menu button.
      }
    }
  }
  return { found: false, opened: false, selector: null };
}

async function bodyLooksBlank(page) {
  const info = await page.evaluate(() => {
    const body = document.body;
    if (!body) return { textLength: 0, visualElements: 0 };
    const textLength = (body.innerText || '').replace(/\s+/g, '').length;
    const visualElements = body.querySelectorAll('img,video,canvas,svg,iframe,main,article,section').length;
    return { textLength, visualElements };
  }).catch(() => ({ textLength: 0, visualElements: 0 }));
  return info.textLength < 20 && info.visualElements === 0;
}

async function probeFinalPage(page, fallbackUrl) {
  const finalUrl = page.url() && page.url() !== 'about:blank' ? page.url() : fallbackUrl;
  if (!finalUrl) return { ok: false, statusCode: null, url: null, error: 'No target URL was available.' };

  if (/^(mailto:|tel:|sms:|whatsapp:)/i.test(finalUrl)) {
    return { ok: true, statusCode: null, url: finalUrl, error: null };
  }

  if (!/^https?:/i.test(finalUrl)) {
    return { ok: false, statusCode: null, url: finalUrl, error: `Unsupported link protocol: ${finalUrl}` };
  }

  try {
    const response = await page.request.get(finalUrl, {
      timeout: config.navigationTimeoutMs,
      failOnStatusCode: false,
      maxRedirects: 10
    });
    const statusCode = response.status();
    const ok = statusCode < 400;
    return {
      ok,
      statusCode,
      url: response.url() || finalUrl,
      error: ok ? null : `HTTP ${statusCode}`
    };
  } catch (error) {
    return { ok: false, statusCode: null, url: finalUrl, error: error.message || 'Request failed.' };
  }
}

async function clickExistingMenuLink(context, page, match) {
  if (!match) return { status: 'missing', url: null, statusCode: null, error: null };

  const anchor = page.locator(MENU_LINK_SELECTOR).nth(match.index);
  let href;
  try {
    href = match.href ? new URL(match.href, page.url()).toString() : null;
  } catch {
    href = match.href || null;
  }

  if (!href) {
    return { status: 'error', url: null, statusCode: null, error: 'The menu item has no link URL.' };
  }
  if (/^(mailto:|tel:|sms:|whatsapp:)/i.test(href)) {
    return { status: 'working', url: href, statusCode: null, error: null };
  }
  if (!/^https?:/i.test(href)) {
    return { status: 'error', url: href, statusCode: null, error: `Unsupported link protocol: ${href}` };
  }

  let popup = null;
  try {
    await anchor.evaluate((element) => {
      element.setAttribute('target', '_blank');
      element.setAttribute('rel', 'noopener');
    });

    const popupPromise = context.waitForEvent('page', { timeout: 7000 }).catch(() => null);
    await anchor.click({ timeout: 7000 });
    popup = await popupPromise;

    if (!popup) {
      const currentUrl = page.url();
      if (currentUrl !== 'about:blank' && (currentUrl !== href || href.includes('#'))) {
        const blank = await bodyLooksBlank(page);
        return blank
          ? { status: 'error', url: currentUrl, statusCode: null, error: 'The linked page appears blank.' }
          : { status: 'working', url: currentUrl, statusCode: null, error: null };
      }
      return { status: 'error', url: href, statusCode: null, error: 'Click did not open the linked page.' };
    }

    popup.setDefaultTimeout(config.checkTimeoutMs);
    popup.setDefaultNavigationTimeout(config.navigationTimeoutMs);
    let documentResponse = null;
    popup.on('response', (response) => {
      try {
        if (response.request().resourceType() === 'document' && response.frame() === popup.mainFrame()) {
          documentResponse = response;
        }
      } catch {
        // Ignore response objects that are no longer available.
      }
    });
    await popup.waitForLoadState('domcontentloaded', { timeout: config.navigationTimeoutMs }).catch(() => {});
    await popup.waitForTimeout(250).catch(() => {});

    const probe = documentResponse
      ? {
          ok: documentResponse.status() < 400,
          statusCode: documentResponse.status(),
          url: documentResponse.url() || popup.url() || href,
          error: documentResponse.status() < 400 ? null : `HTTP ${documentResponse.status()}`
        }
      : await probeFinalPage(popup, href);
    const blank = probe.ok ? await bodyLooksBlank(popup) : false;
    if (!probe.ok || blank) {
      return {
        status: 'error',
        url: probe.url || href,
        statusCode: probe.statusCode,
        error: blank ? 'The linked page appears blank.' : probe.error
      };
    }

    return { status: 'working', url: probe.url || href, statusCode: probe.statusCode, error: null };
  } catch (error) {
    return { status: 'error', url: href, statusCode: null, error: `Click failed: ${error.message}` };
  } finally {
    if (popup) await popup.close().catch(() => {});
  }
}

async function inspectMenu(context, homeUrl, mode, existingPage = null) {
  const overviewPage = existingPage || await context.newPage();
  const shouldClosePage = !existingPage;
  overviewPage.setDefaultTimeout(config.checkTimeoutMs);
  overviewPage.setDefaultNavigationTimeout(config.navigationTimeoutMs);

  let menuButton = { found: mode === 'desktop', opened: mode === 'desktop', selector: null };
  try {
    if (!existingPage) {
      const response = await overviewPage.goto(homeUrl, { waitUntil: 'domcontentloaded', timeout: config.navigationTimeoutMs });
      if (!response || response.status() >= 500) {
        return {
          menuButton,
          contact: { status: 'error', url: homeUrl, statusCode: response?.status() ?? null, error: 'Homepage could not be prepared for menu testing.' },
          news: { status: 'error', url: homeUrl, statusCode: response?.status() ?? null, error: 'Homepage could not be prepared for menu testing.' }
        };
      }
    }

    if (mode === 'mobile') menuButton = await openMobileMenu(overviewPage);

    const visibleContact = await findMenuAnchor(overviewPage, 'contact');
    const visibleNews = await findMenuAnchor(overviewPage, 'news');

    if (mode === 'mobile' && menuButton.found && !menuButton.opened && !visibleContact && !visibleNews) {
      return {
        menuButton,
        contact: { status: 'menu_unavailable', url: null, statusCode: null, error: 'Mobile menu could not be opened.' },
        news: { status: 'menu_unavailable', url: null, statusCode: null, error: 'Mobile menu could not be opened.' }
      };
    }

    const contact = await clickExistingMenuLink(context, overviewPage, visibleContact);
    const news = await clickExistingMenuLink(context, overviewPage, visibleNews);
    return { menuButton, contact, news };
  } catch (error) {
    return {
      menuButton,
      contact: { status: 'error', url: homeUrl, statusCode: null, error: error.message || 'Menu test failed.' },
      news: { status: 'error', url: homeUrl, statusCode: null, error: error.message || 'Menu test failed.' }
    };
  } finally {
    if (shouldClosePage) await overviewPage.close().catch(() => {});
  }
}

function isCertError(error) {
  const text = String(error?.message || error || '').toLowerCase();
  return text.includes('cert_') || text.includes('certificate') || text.includes('ssl');
}

function addMenuIssues(issues, label, result) {
  for (const [type, title] of [['contact', 'Contact'], ['news', 'News']]) {
    const item = result[type];
    if (!item) continue;
    if (item.status === 'missing') issues.push(`${label} ${title}: Not added.`);
    if (item.status === 'error') issues.push(`${label} ${title}: Added but the link has an error${item.error ? ` (${item.error})` : ''}.`);
    if (item.status === 'menu_unavailable') issues.push(`${label} menu could not be opened.`);
  }
}

async function takeScreenshot(page, runId, websiteId, websiteName, mode) {
  const dir = path.resolve(config.screenshotDir, `run-${runId}`);
  await fs.mkdir(dir, { recursive: true });
  const filename = `${websiteId}-${safeScreenshotName(websiteName)}-${mode}.png`;
  const absolute = path.join(dir, filename);
  await page.screenshot({ path: absolute, fullPage: true, animations: 'disabled' });
  return screenshotPublicPath(absolute);
}

export async function monitorWebsite(browser, { website, runId }) {
  const issues = [];
  const screenshots = [];
  const consoleErrors = [];
  const pageErrors = [];
  const resourceFailures = [];

  const desktopContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    ignoreHTTPSErrors: false
  });
  const desktopPage = await desktopContext.newPage();
  desktopPage.setDefaultTimeout(config.checkTimeoutMs);
  desktopPage.setDefaultNavigationTimeout(config.navigationTimeoutMs);
  desktopPage.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 1000));
  });
  desktopPage.on('pageerror', (error) => pageErrors.push(String(error.message || error).slice(0, 1000)));
  desktopPage.on('requestfailed', (request) => {
    try {
      const resourceUrl = new URL(request.url());
      const websiteHost = new URL(website.url).hostname;
      if (resourceUrl.hostname === websiteHost && ['stylesheet', 'script', 'image'].includes(request.resourceType())) {
        resourceFailures.push(`${request.resourceType()}: ${request.url()} (${request.failure()?.errorText || 'failed'})`);
      }
    } catch {
      // Ignore malformed third-party resource URLs.
    }
  });
  desktopPage.on('response', (response) => {
    try {
      const resourceUrl = new URL(response.url());
      const websiteHost = new URL(website.url).hostname;
      if (resourceUrl.hostname === websiteHost
          && response.status() >= 400
          && ['stylesheet', 'script', 'image'].includes(response.request().resourceType())) {
        resourceFailures.push(`${response.request().resourceType()}: ${response.url()} (HTTP ${response.status()})`);
      }
    } catch {
      // Ignore malformed third-party resource URLs.
    }
  });

  let homepage = {
    ok: false,
    statusCode: null,
    loadTimeMs: null,
    sslValid: null,
    blank: false,
    finalUrl: website.url,
    error: null
  };

  try {
    const started = Date.now();
    const response = await desktopPage.goto(website.url, {
      waitUntil: 'domcontentloaded',
      timeout: config.navigationTimeoutMs
    });
    homepage.loadTimeMs = Date.now() - started;
    homepage.statusCode = response?.status() ?? null;
    homepage.finalUrl = desktopPage.url();
    homepage.sslValid = true;
    homepage.blank = await bodyLooksBlank(desktopPage);
    homepage.ok = Boolean(response) && homepage.statusCode < 400 && !homepage.blank;

    if (!response) issues.push('Main website did not return a document response.');
    else if (homepage.statusCode >= 400) issues.push(`Main website returned HTTP ${homepage.statusCode}.`);
    if (homepage.blank) issues.push('Main website appears blank.');
    if (homepage.loadTimeMs > config.slowPageMs) issues.push(`Main website is slow (${homepage.loadTimeMs} ms).`);
  } catch (error) {
    homepage.error = error.message || 'Homepage navigation failed.';
    homepage.sslValid = !isCertError(error);
    homepage.loadTimeMs = homepage.loadTimeMs ?? null;
    issues.push(`Main website could not be opened: ${homepage.error}`);
  }

  let desktop = {
    menuButton: { found: true, opened: true, selector: null },
    contact: { status: 'skipped', url: null },
    news: { status: 'skipped', url: null }
  };
  let mobile = {
    menuButton: { found: false, opened: false, selector: null },
    contact: { status: 'skipped', url: null },
    news: { status: 'skipped', url: null }
  };

  if (homepage.statusCode !== null && homepage.statusCode < 500) {
    desktop = await inspectMenu(desktopContext, website.url, 'desktop', desktopPage);
    addMenuIssues(issues, 'Desktop', desktop);

    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      ignoreHTTPSErrors: false
    });
    try {
      mobile = await inspectMenu(mobileContext, website.url, 'mobile');
      addMenuIssues(issues, 'Mobile', mobile);

      if (config.screenshotOnIssue && [mobile.contact.status, mobile.news.status].some((status) => status !== 'working')) {
        const mobileShotPage = await mobileContext.newPage();
        await mobileShotPage.goto(website.url, { waitUntil: 'domcontentloaded', timeout: config.navigationTimeoutMs }).catch(() => {});
        await openMobileMenu(mobileShotPage).catch(() => {});
        screenshots.push(await takeScreenshot(mobileShotPage, runId, website.id, website.name, 'mobile'));
        await mobileShotPage.close().catch(() => {});
      }
    } finally {
      await mobileContext.close().catch(() => {});
    }
  }

  if (consoleErrors.length > 0 || pageErrors.length > 0) {
    issues.push(`Browser detected ${consoleErrors.length + pageErrors.length} JavaScript/console error(s) on the homepage.`);
  }
  if (resourceFailures.length > 0) {
    issues.push(`${resourceFailures.length} same-origin image, CSS, or JavaScript resource(s) failed to load.`);
  }

  const homepageCritical = !homepage.ok || homepage.sslValid === false || (homepage.statusCode !== null && homepage.statusCode >= 500);
  const menuHasIssue = [desktop.contact, desktop.news, mobile.contact, mobile.news]
    .some((item) => item && item.status !== 'working');
  const warningHomepage = (homepage.statusCode !== null && homepage.statusCode >= 400) || homepage.loadTimeMs > config.slowPageMs;

  let overallStatus = 'healthy';
  if (homepageCritical) overallStatus = 'critical';
  else if (menuHasIssue || warningHomepage || consoleErrors.length > 0 || pageErrors.length > 0 || resourceFailures.length > 0) overallStatus = 'warning';

  if (config.screenshotOnIssue && overallStatus !== 'healthy') {
    try {
      screenshots.unshift(await takeScreenshot(desktopPage, runId, website.id, website.name, 'desktop'));
    } catch {
      // Screenshot failure should not replace the monitoring result.
    }
  }

  await desktopPage.close().catch(() => {});
  await desktopContext.close().catch(() => {});

  return {
    website: { id: website.id, name: website.name, url: website.url },
    checkedAt: new Date().toISOString(),
    overallStatus,
    homepage,
    desktop,
    mobile,
    consoleErrors: consoleErrors.slice(0, 20),
    pageErrors: pageErrors.slice(0, 20),
    resourceFailures: [...new Set(resourceFailures)].slice(0, 30),
    issues: [...new Set(issues)],
    screenshots: [...new Set(screenshots)]
  };
}
