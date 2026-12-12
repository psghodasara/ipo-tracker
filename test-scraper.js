const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const cheerio = require('cheerio');

puppeteer.use(StealthPlugin());

const BASE_URL = 'https://www.ipopremium.in';

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

// Parse "Dec 11" -> "YYYY-MM-DD", handling Dec -> Jan year rollover
function parseShortDate(text, referenceYear = new Date().getFullYear(), referenceMonth = null) {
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

  const mm = String(month + 1).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

// Parse upper price from "₹62–66" or "₹81" (ignoring "₹22.98 cr issue" text)
function parseUpperPrice(text) {
  if (!text) return null;
  // Strip out any "₹22.98 cr..." portion before extracting price numbers
  const cleaned = text.replace(/₹?\s*[\d,.]+\s*cr.*/i, '');
  const nums = cleaned.replace(/,/g, '').match(/\d+(\.\d+)?/g);
  return nums && nums.length > 0 ? Number(nums[nums.length - 1]) : null;
}

// Parse first integer from "118 shares" or "4,000"
function parseIntClean(text) {
  if (!text) return null;
  const match = text.replace(/,/g, '').match(/\d+/);
  return match ? parseInt(match[0], 10) : null;
}

// Clean IPO Name (remove "(MAINBOARD)", "(NSE SME)", "(BSE SME)" suffixes)
function cleanIpoName(rawName) {
  return rawName
    .replace(/\((MAINBOARD|NSE\s*SME|BSE\s*SME)\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Detect IPO Type from badge text or raw company text
function extractIpoType(text) {
  const upper = (text || '').toUpperCase();
  if (upper.includes('NSE SME')) return 'NSE SME';
  if (upper.includes('BSE SME')) return 'BSE SME';
  if (upper.includes('MAINBOARD')) return 'Mainboard';
  return null;
}

async function scrapeDetailPage(page, candidate) {
  await page.goto(candidate.url, { waitUntil: 'networkidle2', timeout: 30000 });
  const html = await page.content();
  const $ = cheerio.load(html);

  const pageText = $('body').text();

  // 1. Price & Issue Size (from PRICE BAND card: "₹62–66" and "₹22.98 cr issue")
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

  // 2. Base Lot Size (from LOT SIZE card: "2000 shares")
  let lotSize = candidate.homeLotSize;
  $('*').each((_, el) => {
    const label = $(el).text().trim().toUpperCase();
    if (label === 'LOT SIZE') {
      const cardText = $(el).parent().text().replace(/\s+/g, ' ').trim();
      const parsedLot = parseIntClean(cardText);
      if (parsedLot) lotSize = parsedLot;
    }
  });

  // 3. Timeline Dates: Open, Close, Allotment, Listing
  const currentYear = new Date().getFullYear();
  const openMatch = pageText.match(/Open\s+([A-Za-z]{3}\s+\d{1,2})/i);
  const closeMatch = pageText.match(/Close\s+([A-Za-z]{3}\s+\d{1,2})/i);
  const allotMatch = pageText.match(/Allotment\s+([A-Za-z]{3}\s+\d{1,2})/i);
  const listMatch = pageText.match(/Listing\s+([A-Za-z]{3}\s+\d{1,2})/i);

  const openMonthStr = openMatch ? openMatch[1].slice(0, 3).toLowerCase() : null;
  const openMonth = openMonthStr && MONTHS[openMonthStr] !== undefined ? MONTHS[openMonthStr] : null;

  const openDate = openMatch ? parseShortDate(openMatch[1], currentYear) : null;
  const closeDate = closeMatch ? parseShortDate(closeMatch[1], currentYear, openMonth) : null;
  const allotmentDate = allotMatch ? parseShortDate(allotMatch[1], currentYear, openMonth) : null;
  const listingDate = listMatch ? parseShortDate(listMatch[1], currentYear, openMonth) : null;

  // 4. Category Min Quantities from "Lot Size & Investment" table
  // Mainboard uses "Retail", while SME IPOs use "Individual"
  let individualQty = null;
  let sHniQty = null;
  let bHniQty = null;

  $('table').each((_, table) => {
    const headers = $(table).find('th').map((__, th) => $(th).text().trim().toUpperCase()).get();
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
    price,
    lotSize,
    individualQty,
    sHniQty,
    bHniQty,
    openDate,
    closeDate,
    allotmentDate,
    listingDate,
    ipoSize,
    sourceUrl: candidate.url
  };
}

async function run() {
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    console.log('Step 1: Fetching homepage table from ipopremium.in...');
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForSelector('table tbody tr', { timeout: 15000 });

    const homeHtml = await page.content();
    const $ = cheerio.load(homeHtml);

    const candidates = [];
    let skippedCount = 0;

    $('table tbody tr').each((_, row) => {
      const cells = $(row).find('td');
      if (cells.length < 9) return;

      const col0Text = $(cells[0]).text().replace(/\s+/g, ' ').trim();
      const linkEl = $(cells[0]).find('a[href*="/view/ipo/"]').first();
      const href = linkEl.attr('href');
      if (!href) return;

      const rawName = linkEl.text().trim() || col0Text;
      const ipoType = extractIpoType(col0Text);

      // Column 3: Price ("₹774–819" or "-")
      const homePrice = parseUpperPrice($(cells[3]).text().trim());

      // Column 4: Lot Size ("18" or "-")
      const homeLotSize = parseIntClean($(cells[4]).text().trim());

      // Column 5: Issue Size ("₹306.72 cr" or "₹0.00 cr" or "-")
      const rawSize = $(cells[5]).text().trim();
      const homeIpoSize = (!rawSize || rawSize === '-' || rawSize === '₹0.00 cr') ? null : rawSize;

      // STRICT FILTER: Skip future/incomplete IPOs missing valid price or lot size
      if (!homePrice || homePrice <= 0 || !homeLotSize || homeLotSize <= 0) {
        skippedCount++;
        return;
      }

      candidates.push({
        name: cleanIpoName(rawName),
        ipoType,
        homePrice,
        homeLotSize,
        homeIpoSize,
        url: href.startsWith('http') ? href : `${BASE_URL}${href}`
      });
    });

    console.log(`Found ${candidates.length} complete IPOs (skipped ${skippedCount} incomplete/future IPOs).\n`);

    const results = [];
    for (const item of candidates) {
      console.log(`Scraping details: ${item.name} (${item.ipoType || 'Unknown'})...`);
      const fullData = await scrapeDetailPage(page, item);
      results.push(fullData);
      await new Promise(res => setTimeout(res, 1200));
    }

    console.log('\n--- VERIFIED SCRAPED IPO DATA ---');
    console.log(JSON.stringify(results, null, 2));
  } catch (error) {
    console.error('Scraping failed:', error.message);
  } finally {
    await browser.close();
  }
}

run();