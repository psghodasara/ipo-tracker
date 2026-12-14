const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const cheerio = require('cheerio');

puppeteer.use(StealthPlugin());

const BASE_URL = 'https://www.ipopremium.in';
const LOG_DIR = path.join(__dirname, '..', 'logs');
const ERROR_LOG_PATH = path.join(LOG_DIR, 'scraper-error.log');
const STATUS_PATH = path.join(LOG_DIR, 'scraper-status.json');

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

// Auto-detect system Chromium on VM/Linux servers; fall back to Puppeteer's bundled Chrome locally
function resolveChromeExecutable() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH && fs.existsSync(process.env.PUPPETEER_EXECUTABLE_PATH)) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }
  const candidates = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];
  return candidates.find((p) => fs.existsSync(p));
}

function ensureLogFiles() {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
  if (!fs.existsSync(ERROR_LOG_PATH)) {
    fs.writeFileSync(ERROR_LOG_PATH, '', 'utf8');
  }
  if (!fs.existsSync(STATUS_PATH)) {
    fs.writeFileSync(STATUS_PATH, JSON.stringify({ hasError: false, lastRun: null, lastError: null }, null, 2));
  }
}

function getScraperStatus() {
  ensureLogFiles();
  try {
    return JSON.parse(fs.readFileSync(STATUS_PATH, 'utf8'));
  } catch {
    return { hasError: false, lastRun: null, lastError: null };
  }
}

function getErrorLogs() {
  ensureLogFiles();
  return fs.readFileSync(ERROR_LOG_PATH, 'utf8');
}

function clearErrorStatus() {
  ensureLogFiles();
  const current = getScraperStatus();
  fs.writeFileSync(
    STATUS_PATH,
    JSON.stringify({ ...current, hasError: false, lastError: null }, null, 2),
    'utf8'
  );
}

function logScraperError(context, err) {
  ensureLogFiles();
  const timestamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  const message = err?.message || String(err);
  const entry = `[${timestamp}] [${context}] ${message}\n`;
  fs.appendFileSync(ERROR_LOG_PATH, entry, 'utf8');

  fs.writeFileSync(
    STATUS_PATH,
    JSON.stringify({
      hasError: true,
      lastRun: new Date().toISOString(),
      lastError: `[${context}] ${message}`
    }, null, 2),
    'utf8'
  );
}

function markRunSuccess(summary) {
  ensureLogFiles();
  fs.writeFileSync(
    STATUS_PATH,
    JSON.stringify({
      hasError: false,
      lastRun: new Date().toISOString(),
      lastError: null,
      lastSummary: summary
    }, null, 2),
    'utf8'
  );
}

// Parse "Dec 11" -> Date object (UTC midnight), handling Dec -> Jan rollover
function parseShortDateObj(text, referenceYear = new Date().getFullYear(), referenceMonth = null) {
  if (!text) return null;
  const match = text.trim().match(/([A-Za-z]{3})\s+(\d{1,2})/);
  if (!match) return null;

  const month = MONTHS[match[1].toLowerCase()];
  const day = parseInt(match[2], 10);
  if (month === undefined || isNaN(day)) return null;

  let year = referenceYear;
  if (referenceMonth !== null && referenceMonth === 11 && month === 0) {
    year += 1;
  }

  return new Date(Date.UTC(year, month, day));
}

// Parse upper price from "₹62–66" or "₹81" (ignoring "₹22.98 cr issue")
function parseUpperPrice(text) {
  if (!text) return null;
  const cleaned = text.replace(/₹?\s*[\d,.]+\s*cr.*/i, '');
  const nums = cleaned.replace(/,/g, '').match(/\d+(\.\d+)?/g);
  return nums && nums.length > 0 ? Number(nums[nums.length - 1]) : null;
}

function parseIntClean(text) {
  if (!text) return null;
  const match = text.replace(/,/g, '').match(/\d+/);
  return match ? parseInt(match[0], 10) : null;
}

function cleanIpoName(rawName) {
  return rawName
    .replace(/\((MAINBOARD\vert{}NSE\s*SME\vert{}BSE\s*SME)\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractIpoType(text) {
  const upper = (text || '').toUpperCase();
  if (upper.includes('NSE SME')) return 'NSE SME';
  if (upper.includes('BSE SME')) return 'BSE SME';
  if (upper.includes('MAINBOARD')) return 'Mainboard';
  return null;
}

// Check if an existing DB IPO record already has all required fields populated
function isIpoComplete(ipo) {
  return Boolean(
    ipo &&
    ipo.price > 0 &&
    ipo.lotSize > 0 &&
    ipo.individualQty &&
    ipo.bHniQty &&
    ipo.openDate &&
    ipo.closeDate &&
    ipo.allotmentDate &&
    ipo.listingDate &&
    ipo.ipoSize &&
    ipo.ipoType &&
    ipo.sourceUrl
  );
}

async function scrapeDetailPage(page, candidate) {
  await page.goto(candidate.url, { waitUntil: 'networkidle2', timeout: 30000 });
  const html = await page.content();
  const $ = cheerio.load(html);
  const pageText = $('body').text();

  let price = candidate.homePrice;
  let ipoSize = candidate.homeIpoSize;

  $('*').each((_, el) => {
    const label = $(el).text().trim().toUpperCase();
    if (label === 'PRICE BAND') {
      const cardText = $(el).parent().text().replace(/\s+/g, ' ').trim();
      const parsedPrice = parseUpperPrice(cardText);
      if (parsedPrice) price = parsedPrice;

      const sizeMatch = cardText.match(/₹\s*[\d,.]+\s*cr/i);
      if (sizeMatch) ipoSize = sizeMatch[0].replace(/\s+/g, ' ').trim();
    }
  });

  let lotSize = candidate.homeLotSize;
  $('*').each((_, el) => {
    const label = $(el).text().trim().toUpperCase();
    if (label === 'LOT SIZE') {
      const cardText = $(el).parent().text().replace(/\s+/g, ' ').trim();
      const parsedLot = parseIntClean(cardText);
      if (parsedLot) lotSize = parsedLot;
    }
  });

  const currentYear = new Date().getFullYear();
  const openMatch = pageText.match(/Open\s+([A-Za-z]{3}\s+\d{1,2})/i);
  const closeMatch = pageText.match(/Close\s+([A-Za-z]{3}\s+\d{1,2})/i);
  const allotMatch = pageText.match(/Allotment\s+([A-Za-z]{3}\s+\d{1,2})/i);
  const listMatch = pageText.match(/Listing\s+([A-Za-z]{3}\s+\d{1,2})/i);

  const openMonthStr = openMatch ? openMatch[1].slice(0, 3).toLowerCase() : null;
  const openMonth = openMonthStr && MONTHS[openMonthStr] !== undefined ? MONTHS[openMonthStr] : null;

  const openDate = openMatch ? parseShortDateObj(openMatch[1], currentYear) : null;
  const closeDate = closeMatch ? parseShortDateObj(closeMatch[1], currentYear, openMonth) : null;
  const allotmentDate = allotMatch ? parseShortDateObj(allotMatch[1], currentYear, openMonth) : null;
  const listingDate = listMatch ? parseShortDateObj(listMatch[1], currentYear, openMonth) : null;

  let individualQty = null;
  let sHniQty = null;
  let bHniQty = null;

  $('table').each((_, table) => {
    const headers = $(table).find('th').map((__, th) =>$(th).text().trim().toUpperCase()).get();
    if (headers.includes('CATEGORY') && headers.includes('SHARES')) {
      const sharesIdx = headers.indexOf('SHARES');
      $(table).find('tbody tr').each((__, row) => {
        const cells = $(row).find('td');
        if (cells.length > sharesIdx) {
          const cat = $(cells[0]).text().trim().toLowerCase();
          const shares = parseIntClean($(cells[sharesIdx]).text());
          if (cat.includes('retail') || cat.includes('individual')) {
            individualQty = shares;
          } else if (cat === 'shni' || cat === 's-hni') {
            sHniQty = shares;
          } else if (cat === 'bhni' || cat === 'b-hni') {
            bHniQty = shares;
          }
        }
      });
    }
  });

  return {
    name: candidate.name,
    ipoType: candidate.ipoType,
    sourceUrl: candidate.url,
    price,
    lotSize,
    individualQty,
    sHniQty,
    bHniQty,
    openDate,
    closeDate,
    allotmentDate,
    listingDate,
    ipoSize
  };
}

let isRunning = false;

async function syncIposFromWeb(prisma) {
  if (isRunning) {
    return { status: 'already_running' };
  }
  isRunning = true;
  let browser;
  let hadItemError = false;

  try {
    const executablePath = resolveChromeExecutable();
    browser = await puppeteer.launch({
      headless: 'new',
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForSelector('table tbody tr', { timeout: 15000 });

    const homeHtml = await page.content();
    const $ = cheerio.load(homeHtml);

    const candidates = [];
    $('table tbody tr').each((_, row) => {
      const cells = $(row).find('td');
      if (cells.length < 9) return;

      const col0Text = $(cells[0]).text().replace(/\s+/g, ' ').trim();
      const linkEl = $(cells[0]).find('a[href*="/view/ipo/"]').first();
      const href = linkEl.attr('href');
      if (!href) return;

      const homePrice = parseUpperPrice($(cells[3]).text().trim());
      const homeLotSize = parseIntClean($(cells[4]).text().trim());
      const rawSize = $(cells[5]).text().trim();
      const homeIpoSize = (!rawSize || rawSize === '-' || rawSize === '₹0.00 cr') ? null : rawSize;

      // Skip incomplete/future IPOs without valid price & lot size
      if (!homePrice || homePrice <= 0 || !homeLotSize || homeLotSize <= 0) {
        return;
      }

      candidates.push({
        name: cleanIpoName(linkEl.text().trim() || col0Text),
        ipoType: extractIpoType(col0Text),
        homePrice,
        homeLotSize,
        homeIpoSize,
        url: href.startsWith('http') ? href : `${BASE_URL}${href}`
      });
    });

    // Load existing IPOs from DB to skip already-complete records
    const existingIpos = await prisma.ipo.findMany();
    let createdCount = 0;
    let updatedCount = 0;
    let skippedExistingCount = 0;

    for (const item of candidates) {
      const existing = existingIpos.find(
        dbIpo =>
          (dbIpo.sourceUrl && dbIpo.sourceUrl === item.url) ||
          dbIpo.name.trim().toLowerCase() === item.name.toLowerCase()
      );

      if (existing && isIpoComplete(existing)) {
        skippedExistingCount++;
        continue;
      }

      try {
        const scraped = await scrapeDetailPage(page, item);

        if (existing) {
          await prisma.ipo.update({
            where: { id: existing.id },
            data: {
              ipoType: existing.ipoType || scraped.ipoType,
              sourceUrl: existing.sourceUrl || scraped.sourceUrl,
              price: scraped.price || existing.price,
              lotSize: scraped.lotSize || existing.lotSize,
              individualQty: existing.individualQty || scraped.individualQty,
              sHniQty: existing.sHniQty || scraped.sHniQty,
              bHniQty: existing.bHniQty || scraped.bHniQty,
              openDate: existing.openDate || scraped.openDate,
              closeDate: existing.closeDate || scraped.closeDate,
              allotmentDate: existing.allotmentDate || scraped.allotmentDate,
              listingDate: existing.listingDate || scraped.listingDate,
              ipoSize: existing.ipoSize || scraped.ipoSize
            }
          });
          updatedCount++;
        } else {
          await prisma.ipo.create({ data: scraped });
          createdCount++;
        }

        await new Promise(res => setTimeout(res, 1200));
      } catch (itemErr) {
        hadItemError = true;
        logScraperError(`Detail Scrape: ${item.name}`, itemErr);
      }
    }

    const summary = `Added ${createdCount}, Updated ${updatedCount}, Skipped ${skippedExistingCount} complete IPOs.`;
    if (!hadItemError) {
      markRunSuccess(summary);
    }
    return { status: 'completed', summary };
  } catch (fatalErr) {
    logScraperError('Homepage Scrape', fatalErr);
    return { status: 'error', error: fatalErr.message };
  } finally {
    if (browser) await browser.close();