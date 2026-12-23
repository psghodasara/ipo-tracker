const fs = require('fs');
const path = require('path');

const API_BASE = 'https://api.ipoalerts.in/ipos';
const LOG_DIR = path.join(__dirname, '..', 'logs');
const ERROR_LOG_PATH = path.join(LOG_DIR, 'scraper-error.log');
const STATUS_PATH = path.join(LOG_DIR, 'scraper-status.json');

function ensureLogFiles() {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
  if (!fs.existsSync(ERROR_LOG_PATH)) fs.writeFileSync(ERROR_LOG_PATH, '', 'utf8');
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
  fs.writeFileSync(STATUS_PATH, JSON.stringify({ ...current, hasError: false, lastError: null }, null, 2), 'utf8');
}

function logScraperError(context, err) {
  ensureLogFiles();
  const timestamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  const message = err?.message || String(err);
  fs.appendFileSync(ERROR_LOG_PATH, `[${timestamp}] [${context}] ${message}\n`, 'utf8');
  fs.writeFileSync(
    STATUS_PATH,
    JSON.stringify({ hasError: true, lastRun: new Date().toISOString(), lastError: `[${context}] ${message}` }, null, 2),
    'utf8'
  );
}

function markRunSuccess(summary) {
  ensureLogFiles();
  fs.writeFileSync(
    STATUS_PATH,
    JSON.stringify({ hasError: false, lastRun: new Date().toISOString(), lastError: null, lastSummary: summary }, null, 2),
    'utf8'
  );
}

function parseUpperPrice(priceRange) {
  if (!priceRange) return null;
  const nums = String(priceRange).replace(/,/g, '').match(/\d+(\.\d+)?/g);
  return nums && nums.length > 0 ? Number(nums[nums.length - 1]) : null;
}

function parseIsoDate(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? null : d;
}

function formatIpoType(type, source) {
  const t = (type || '').toUpperCase();
  const s = (source || '').toUpperCase();
  if (t.includes('SME')) {
    return s === 'NSE' ? 'NSE SME' : s === 'BSE' ? 'BSE SME' : 'SME';
  }
  return 'Mainboard';
}

function mapApiIpoToDb(ipo) {
  const price = parseUpperPrice(ipo.priceRange);
  const lotSize = Number(ipo.minQty) || 0;
  if (!price || price <= 0 || !lotSize || lotSize <= 0) return null;

  const schedule = Array.isArray(ipo.schedule) ? ipo.schedule : [];
  const allotEvent = schedule.find(e => (e.event || '').toLowerCase().includes('allotment'));
  const listEvent = schedule.find(e => (e.event || '').toLowerCase().includes('listing'));

  const costPerLot = price * lotSize;
  const individualQty = lotSize;
  const sHniQty = Math.ceil(200001 / costPerLot) * lotSize;
  const bHniQty = Math.ceil(1000001 / costPerLot) * lotSize;

  return {
    name: ipo.name.trim(),
    ipoType: formatIpoType(ipo.type, ipo.source),
    sourceUrl: ipo.infoUrl || ipo.bseInfoUrl || `https://api.ipoalerts.in/ipos/${ipo.id}`,
    price,
    lotSize,
    individualQty,
    sHniQty,
    bHniQty,
    openDate: parseIsoDate(ipo.startDate),
    closeDate: parseIsoDate(ipo.endDate),
    allotmentDate: parseIsoDate(allotEvent?.date),
    listingDate: parseIsoDate(ipo.listingDate || listEvent?.date),
    ipoSize: ipo.issueSize || null
  };
}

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

async function fetchStatusPages(status, apiKey, maxPages = 10) {
  const results = [];
  let page = 1;
  let totalPages = 1;

  while (page <= totalPages && page <= maxPages) {
    const res = await fetch(`${API_BASE}?status=${status}&page=${page}`, {
      headers: { 'x-api-key': apiKey }
    });

    if (!res.ok) {
      throw new Error(`IPO Alerts API returned HTTP ${res.status} for status=${status}, page=${page}`);
    }

    const data = await res.json();
    totalPages = data?.meta?.totalPages || 1;
    if (Array.isArray(data?.ipos)) {
      results.push(...data.ipos);
    }

    page++;
    if (page <= totalPages) {
      // Respect 6 req/min rate limit safely if fetching multiple pages
      await new Promise(r => setTimeout(r, 1500));
    }
  }

  return results;
}

let isRunning = false;

async function syncIposFromWeb(prisma) {
  if (isRunning) return { status: 'already_running' };
  isRunning = true;

  try {
    const apiKey = process.env.IPOALERTS_API_KEY;
    if (!apiKey) {
      throw new Error('Missing IPOALERTS_API_KEY in environment (.env).');
    }

    // Fetch open IPOs (and up to 5 upcoming IPOs if within quota)
    const openIpos = await fetchStatusPages('open', apiKey, 10);
    // const upcomingIpos = await fetchStatusPages('upcoming', apiKey, 5);
    const allFetched = openIpos;

    const existingIpos = await prisma.ipo.findMany();
    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    for (const raw of allFetched) {
      const mapped = mapApiIpoToDb(raw);
      if (!mapped) continue;

      const existing = existingIpos.find(
        dbIpo =>
          (dbIpo.sourceUrl && dbIpo.sourceUrl === mapped.sourceUrl) ||
          dbIpo.name.trim().toLowerCase() === mapped.name.toLowerCase()
      );

      if (existing && isIpoComplete(existing)) {
        skippedCount++;
        continue;
      }

      if (existing) {
        await prisma.ipo.update({
          where: { id: existing.id },
          data: {
            ipoType: existing.ipoType || mapped.ipoType,
            sourceUrl: existing.sourceUrl || mapped.sourceUrl,
            price: mapped.price || existing.price,
            lotSize: mapped.lotSize || existing.lotSize,
            individualQty: existing.individualQty || mapped.individualQty,
            sHniQty: existing.sHniQty || mapped.sHniQty,
            bHniQty: existing.bHniQty || mapped.bHniQty,
            openDate: existing.openDate || mapped.openDate,
            closeDate: existing.closeDate || mapped.closeDate,
            allotmentDate: existing.allotmentDate || mapped.allotmentDate,
            listingDate: existing.listingDate || mapped.listingDate,
            ipoSize: existing.ipoSize || mapped.ipoSize
          }
        });
        updatedCount++;
      } else {
        await prisma.ipo.create({ data: mapped });
        createdCount++;
      }
    }

    const summary = `Synced from IPO Alerts API: Added ${createdCount}, Updated ${updatedCount}, Skipped ${skippedCount} complete IPOs.`;
    markRunSuccess(summary);
    return { status: 'completed', summary };
  } catch (err) {
    logScraperError('IPO Alerts API Sync', err);
    return { status: 'error', error: err.message };
  } finally {
    isRunning = false;
  }
}

module.exports = {
  syncIposFromWeb,
  getScraperStatus,
  getErrorLogs,
  clearErrorStatus
};