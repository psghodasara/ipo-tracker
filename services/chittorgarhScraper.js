const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

const LIST_API_URL =
  'https://webnodejs.chittorgarh.com/cloud/report/data-read/82/1/12/2026/2026-27/0/mainboard/0?search=&v=23-40';

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
  Accept: 'application/json, text/html, */*',
  Referer: 'https://www.chittorgarh.com/',
  Origin: 'https://www.chittorgarh.com'
};

const LOG_DIR = path.join(__dirname, '..', 'logs');
const ERROR_LOG_FILE = path.join(LOG_DIR, 'scraper-error.log');
const STATUS_FILE = path.join(LOG_DIR, 'scraper-status.json');

function ensureLogDir() {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
}

function writeStatus(status) {
  ensureLogDir();
  fs.writeFileSync(STATUS_FILE, JSON.stringify(status, null, 2));
}

function appendErrorLog(message) {
  ensureLogDir();
  const ts = new Date().toISOString();
  fs.appendFileSync(ERROR_LOG_FILE, `[${ts}] ERROR: ${message}\n`);
}

function getScraperStatus() {
  try {
    if (!fs.existsSync(STATUS_FILE)) {
      return { hasError: false, lastRun: null, lastSummary: 'Never run' };
    }
    return JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
  } catch {
    return { hasError: false, lastRun: null, lastSummary: 'Status unreadable' };
  }
}

function getErrorLogs() {
  try {
    if (!fs.existsSync(ERROR_LOG_FILE)) return '';
    return fs.readFileSync(ERROR_LOG_FILE, 'utf8');
  } catch {
    return 'Unable to read error log file.';
  }
}

function clearErrorStatus() {
  const current = getScraperStatus();
  writeStatus({ ...current, hasError: false });
}

// --- PARSING HELPERS ---

function parseUpperPrice(text) {
  if (!text) return null;
  const nums = String(text).replace(/,/g, '').match(/\d+(\.\d+)?/g);
  return nums && nums.length > 0 ? Number(nums[nums.length - 1]) : null;
}

function parseIntClean(text) {
  if (!text) return null;
  const match = String(text).replace(/,/g, '').match(/\d+/);
  return match ? parseInt(match[0], 10) : null;
}

function extractHref(htmlFragment) {
  if (!htmlFragment) return null;
  const match = String(htmlFragment).match(/href="([^"]+)"/i);
  return match ? match[1] : null;
}

function parseDateSafe(val) {
  if (!val) return null;
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}

function extractDateAfterLabel(pageText, labelRegex) {
  const match = pageText.match(
    new RegExp(labelRegex + '\\s*(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)?,?\\s*(\\d{1,2}\\s+[A-Za-z]{3,9}\\s+\\d{4})', 'i')
  );
  return match ? parseDateSafe(match[1]) : null;
}

// --- FETCHERS ---

async function fetchMainboardList() {
  const res = await fetch(LIST_API_URL, { headers: HEADERS });
  if (!res.ok) throw new Error(`Chittorgarh list API HTTP ${res.status}`);
  const data = await res.json();
  const rows = data.reportTableData || [];

  return rows
    .map((row) => {
      const sourceUrl = extractHref(row['Company']);
      const price = parseUpperPrice(row['Issue Price (Rs.)']);
      const rawSize = row['Total Issue Amount (Incl.Firm reservations) (Rs.cr.)'];
      return {
        name: (row['~IPO'] || '').trim(),
        ipoType: (row['Issue Category'] || 'Mainboard').trim(),
        sourceUrl,
        price,
        ipoSize: rawSize ? `₹${rawSize} Cr` : null,
        openDate: parseDateSafe(row['~Issue_Open_Date']),
        closeDate: parseDateSafe(row['~IssueCloseDate']),
        listingDate: parseDateSafe(row['~ListingDate'])
      };
    })
    .filter((item) => item.name && item.sourceUrl && item.price && item.price > 0);
}

async function fetchDetailData(item) {
  const res = await fetch(item.sourceUrl, { headers: HEADERS });
  if (!res.ok) throw new Error(`Detail HTTP ${res.status} for ${item.name}`);
  const html = await res.text();
  const $ = cheerio.load(html);
  const pageText = $('body').text().replace(/\s+/g, ' ');

  let lotSize = null;
  let individualQty = null;
  let sHniQty = null;
  let bHniQty = null;

  // Extract Retail / sHNI / bHNI quantities from "Application | Lots | Shares | Amount" table
  $('table').each((_, table) => {
    const headers = $(table)
      .find('tr')
      .first()
      .find('th, td')
      .map((__, c) => $(c).text().replace(/\s+/g, ' ').trim().toUpperCase())
      .get();

    if (headers.includes('APPLICATION') && headers.includes('SHARES')) {
      const sharesIdx = headers.indexOf('SHARES');
      $(table)
        .find('tr')
        .slice(1)
        .each((__, tr) => {
          const cells = $(tr)
            .find('td')
            .map((___, td) => $(td).text().replace(/\s+/g, ' ').trim())
            .get();
          if (cells.length <= sharesIdx) return;

          const label = cells[0].toLowerCase();
          const shares = parseIntClean(cells[sharesIdx]);
          if (label.includes('retail (min)')) {
            individualQty = shares;
            lotSize = shares;
          } else if (label.includes('s-hni (min)')) {
            sHniQty = shares;
          } else if (label.includes('b-hni (min)')) {
            bHniQty = shares;
          }
        });
    }
  });

  // Fallback lot size from top summary card ("56 Shares")
  if (!lotSize) {
    const lotMatch = pageText.match(/LOT SIZE\s+(\d[\d,]*)\s*Shares/i);
    if (lotMatch) {
      lotSize = parseIntClean(lotMatch[1]);
      individualQty = lotSize;
    }
  }

  // Fallback sHNI / bHNI calculation if table row was absent
  if (lotSize && item.price) {
    const costPerLot = lotSize * item.price;
    if (!sHniQty) sHniQty = Math.ceil(200001 / costPerLot) * lotSize;
    if (!bHniQty) bHniQty = Math.ceil(1000001 / costPerLot) * lotSize;
  }

  // Extract Allotment Date from the IPO Timetable strip
  const allotmentDate = extractDateAfterLabel(pageText, 'Allotment');

  return {
    ...item,
    lotSize,
    individualQty,
    sHniQty,
    bHniQty,
    allotmentDate
  };
}

function isIpoComplete(ipo) {
  return Boolean(
    ipo.price &&
    ipo.lotSize &&
    ipo.individualQty &&
    ipo.sHniQty &&
    ipo.bHniQty &&
    ipo.openDate &&
    ipo.closeDate &&
    ipo.allotmentDate &&
    ipo.listingDate &&
    ipo.ipoSize &&
    ipo.ipoType
  );
}

// --- MAIN SYNC FUNCTION ---

async function syncIposFromWeb(prisma) {
  let added = 0;
  let updated = 0;
  let skipped = 0;

  try {
    const list = await fetchMainboardList();
    // Only check the top 20 most recent Mainboard IPOs per daily run to stay polite and fast
    const recentList = list.slice(0, 20);

    for (const item of recentList) {
      const existing = await prisma.ipo.findFirst({
        where: {
          OR: [{ sourceUrl: item.sourceUrl }, { name: item.name }]
        }
      });

      if (existing && isIpoComplete(existing)) {
        skipped++;
        continue;
      }

      const detail = await fetchDetailData(item);

      // Strict inclusion filter: skip incomplete IPOs missing price or lotSize
      if (!detail.price || !detail.lotSize) {
        skipped++;
        continue;
      }

      if (existing) {
        await prisma.ipo.update({
          where: { id: existing.id },
          data: {
            ipoType: detail.ipoType || existing.ipoType,
            sourceUrl: detail.sourceUrl,
            price: detail.price,
            lotSize: detail.lotSize,
            individualQty: detail.individualQty,
            sHniQty: detail.sHniQty,
            bHniQty: detail.bHniQty,
            ipoSize: detail.ipoSize || existing.ipoSize,
            openDate: detail.openDate || existing.openDate,
            closeDate: detail.closeDate || existing.closeDate,
            allotmentDate: detail.allotmentDate || existing.allotmentDate,
            listingDate: detail.listingDate || existing.listingDate
          }
        });
        updated++;
      } else {
        await prisma.ipo.create({
          data: {
            name: detail.name,
            ipoType: detail.ipoType,
            sourceUrl: detail.sourceUrl,
            price: detail.price,
            lotSize: detail.lotSize,
            individualQty: detail.individualQty,
            sHniQty: detail.sHniQty,
            bHniQty: detail.bHniQty,
            ipoSize: detail.ipoSize,
            openDate: detail.openDate,
            closeDate: detail.closeDate,
            allotmentDate: detail.allotmentDate,
            listingDate: detail.listingDate
          }
        });
        added++;
      }

      // Polite 1-second delay between detail page fetches
      await new Promise((r) => setTimeout(r, 1000));
    }

    const summary = `Synced from Chittorgarh: Added ${added}, Updated ${updated}, Skipped ${skipped} complete/incomplete IPOs.`;
    writeStatus({ hasError: false, lastRun: new Date().toISOString(), lastSummary: summary });
    return { status: 'completed', summary, added, updated, skipped };
  } catch (error) {
    const msg = error.message || String(error);
    appendErrorLog(msg);
    writeStatus({ hasError: true, lastRun: new Date().toISOString(), lastError: msg });
    return { status: 'error', error: msg };
  }
}

module.exports = {
  syncIposFromWeb,
  getScraperStatus,
  getErrorLogs,
  clearErrorStatus,
  fetchMainboardList,
  fetchDetailData
};
