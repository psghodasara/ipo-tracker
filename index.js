require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { PrismaClient } = require('@prisma/client');
const path = require('path');
const cron = require('node-cron');
const { syncIposFromWeb, getScraperStatus, getErrorLogs, clearErrorStatus } = require('./services/chittorgarhScraper');

const app = express();
const prisma = new PrismaClient();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- HELPERS ---

const parseDate = (dateString) => dateString ? new Date(dateString).toISOString() : null;

// Auto-compute Indian Financial Year (April 1 - March 31) -> e.g. "2026-27"
function getFinancialYear(dateInput) {
  const d = dateInput ? new Date(dateInput) : new Date();
  const year = d.getFullYear();
  const month = d.getMonth(); // 0 = Jan, 3 = April
  return month >= 3
    ? `${year}-${String(year + 1).slice(-2)}`
    : `${year - 1}-${String(year).slice(-2)}`;
}

// Adjust Bank or DP cash balance atomically inside a Prisma transaction
async function adjustAccountBalance(tx, accountType, accountId, delta) {
  if (!accountType || !accountId || !delta) return;
  if (accountType === 'BANK') {
    await tx.bankAccountDetail.update({
      where: { id: Number(accountId) },
      data: { balance: { increment: Number(delta) } }
    });
  } else if (accountType === 'DP') {
    await tx.dpAccountDetail.update({
      where: { id: Number(accountId) },
      data: { balance: { increment: Number(delta) } }
    });
  }
}

// Health Check Route (Note: express.static serves public/index.html for '/')
app.get('/api/health', (req, res) => {
  res.json({ message: 'IPO Tracker Backend is running perfectly.' });
});

// --- APPLICANT MASTER API ---

app.get('/api/applicant-master', async (req, res) => {
  try {
    const applicants = await prisma.applicantMaster.findMany();
    res.json(applicants);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch applicant master list.' });
  }
});

app.post('/api/applicant-master', async (req, res) => {
  const { name, aadhaarNo, panNo, mobileNo, address } = req.body;
  try {
    const applicant = await prisma.applicantMaster.create({
      data: { name, aadhaarNo, panNo, mobileNo, address }
    });
    res.status(201).json({ message: 'Applicant created successfully.', data: applicant });
  } catch (error) {
    res.status(400).json({ error: 'Failed to save. Applicant Name must be unique.' });
  }
});

app.put('/api/applicant-master/:id', async (req, res) => {
  const { id } = req.params;
  const { name, aadhaarNo, panNo, mobileNo, address } = req.body;
  try {
    const updatedApplicant = await prisma.applicantMaster.update({
      where: { id: Number(id) },
      data: { name, aadhaarNo, panNo, mobileNo, address }
    });
    res.json({ message: 'Applicant updated successfully.', data: updatedApplicant });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update applicant. Ensure the name remains unique.' });
  }
});

// --- BANK ACCOUNT ROUTES ---

app.get('/api/bank-accounts', async (req, res) => {
  try {
    const banks = await prisma.bankAccountDetail.findMany({
      include: { applicant: true }
    });
    res.json(banks);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch bank accounts.' });
  }
});

app.put('/api/bank-accounts/:id', async (req, res) => {
  const { id } = req.params;
  const { bankName, accountNo, isDefault, applicantId } = req.body;
  try {
    if (isDefault) {
      await prisma.bankAccountDetail.updateMany({
        where: { applicantId: Number(applicantId) },
        data: { isDefault: false }
      });
    }
    const updatedBank = await prisma.bankAccountDetail.update({
      where: { id: Number(id) },
      data: { bankName, accountNo, isDefault }
    });
    res.json(updatedBank);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update bank account.' });
  }
});

app.post('/api/bank-accounts', async (req, res) => {
  const { applicantId, bankName, accountNo, isDefault } = req.body;
  try {
    if (isDefault) {
      await prisma.bankAccountDetail.updateMany({
        where: { applicantId: Number(applicantId) },
        data: { isDefault: false }
      });
    }
    const bank = await prisma.bankAccountDetail.create({
      data: { applicantId: Number(applicantId), bankName, accountNo, isDefault }
    });
    res.status(201).json(bank);
  } catch (error) {
    res.status(500).json({ error: 'Failed to create bank account.' });
  }
});

app.delete('/api/bank-accounts/:id', async (req, res) => {
  try {
    await prisma.bankAccountDetail.delete({ where: { id: Number(req.params.id) } });
    res.json({ message: 'Bank account deleted successfully.' });
  } catch (error) {
    res.status(400).json({ error: 'Cannot delete: This Bank Account is linked to an active IPO application.' });
  }
});

// --- DP ACCOUNT ROUTES ---

app.get('/api/dp-accounts', async (req, res) => {
  try {
    const dps = await prisma.dpAccountDetail.findMany({
      include: { applicant: true }
    });
    res.json(dps);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch DP accounts.' });
  }
});

app.put('/api/dp-accounts/:id', async (req, res) => {
  const { id } = req.params;
  const { dpName, dpId, isDefault, applicantId } = req.body;
  try {
    if (isDefault) {
      await prisma.dpAccountDetail.updateMany({
        where: { applicantId: Number(applicantId) },
        data: { isDefault: false }
      });
    }
    const updatedDp = await prisma.dpAccountDetail.update({
      where: { id: Number(id) },
      data: { dpName, dpId, isDefault }
    });
    res.json(updatedDp);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update DP account.' });
  }
});

app.post('/api/dp-accounts', async (req, res) => {
  const { applicantId, dpName, dpId, isDefault } = req.body;
  try {
    if (isDefault) {
      await prisma.dpAccountDetail.updateMany({
        where: { applicantId: Number(applicantId) },
        data: { isDefault: false }
      });
    }
    const dp = await prisma.dpAccountDetail.create({
      data: { applicantId: Number(applicantId), dpName, dpId, isDefault }
    });
    res.status(201).json(dp);
  } catch (error) {
    res.status(500).json({ error: 'Failed to create DP account.' });
  }
});

app.delete('/api/dp-accounts/:id', async (req, res) => {
  try {
    await prisma.dpAccountDetail.delete({ where: { id: Number(req.params.id) } });
    res.json({ message: 'DP account deleted successfully.' });
  } catch (error) {
    res.status(400).json({ error: 'Cannot delete: This DP Account is linked to an active IPO application.' });
  }
});

// --- IPO MASTER ROUTES ---

app.post('/api/ipos', async (req, res) => {
  const { name, ipoType, sourceUrl, openDate, closeDate, price, lotSize, individualQty, sHniQty, bHniQty, allotmentDate, listingDate, ipoSize } = req.body;
  try {
    const ipo = await prisma.ipo.create({
      data: {
        name,
        ipoType: ipoType || null,
        sourceUrl: sourceUrl || null,
        price: Number(price),
        lotSize: Number(lotSize),
        individualQty: individualQty ? Number(individualQty) : null,
        sHniQty: sHniQty ? Number(sHniQty) : null,
        bHniQty: bHniQty ? Number(bHniQty) : null,
        ipoSize,
        openDate: parseDate(openDate),
        closeDate: parseDate(closeDate),
        allotmentDate: parseDate(allotmentDate),
        listingDate: parseDate(listingDate)
      }
    });
    res.status(201).json(ipo);
  } catch (error) {
    res.status(500).json({ error: 'Failed to create IPO record.' });
  }
});

app.get('/api/ipos', async (req, res) => {
  try {
    const ipos = await prisma.ipo.findMany({ orderBy: { id: 'desc' } });
    res.json(ipos);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch IPOs.' });
  }
});

app.put('/api/ipos/:id', async (req, res) => {
  const { id } = req.params;
  const { name, ipoType, sourceUrl, openDate, closeDate, price, lotSize, individualQty, sHniQty, bHniQty, allotmentDate, listingDate, ipoSize } = req.body;
  try {
    const updatedIpo = await prisma.ipo.update({
      where: { id: Number(id) },
      data: {
        name,
        ipoType: ipoType || null,
        sourceUrl: sourceUrl || null,
        price: Number(price),
        lotSize: Number(lotSize),
        individualQty: individualQty ? Number(individualQty) : null,
        sHniQty: sHniQty ? Number(sHniQty) : null,
        bHniQty: bHniQty ? Number(bHniQty) : null,
        ipoSize,
        openDate: parseDate(openDate),
        closeDate: parseDate(closeDate),
        allotmentDate: parseDate(allotmentDate),
        listingDate: parseDate(listingDate)
      }
    });
    res.json(updatedIpo);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update IPO.' });
  }
});

app.delete('/api/ipos/:id', async (req, res) => {
  try {
    await prisma.ipo.delete({ where: { id: Number(req.params.id) } });
    res.json({ message: 'IPO deleted successfully.' });
  } catch (error) {
    res.status(400).json({ error: 'Cannot delete: This IPO has linked applications.' });
  }
});

// --- IPO APPLICATION ROUTES ---

app.post('/api/applications', async (req, res) => {
  const { ipoId, applicantId, bankAccountId, dpAccountId, applicationType, appliedQty, rate, totalAppliedAmount } = req.body;
  try {
    const transactionResult = await prisma.$transaction(async (tx) => {
      const application = await tx.application.create({
        data: {
          ipoId: Number(ipoId),
          applicantId: Number(applicantId),
          bankAccountId: Number(bankAccountId),
          dpAccountId: Number(dpAccountId),
          applicationType,
          appliedQty: Number(appliedQty),
          rate: Number(rate),
          totalAppliedAmount: Number(totalAppliedAmount)
        }
      });

      await tx.bankAccountDetail.update({
        where: { id: Number(bankAccountId) },
        data: {
          blockedAmount: {
            increment: Number(totalAppliedAmount)
          }
        }
      });

      return application;
    });

    res.status(201).json(transactionResult);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to submit IPO application.' });
  }
});

app.get('/api/applications', async (req, res) => {
  try {
    const applications = await prisma.application.findMany({
      include: {
        ipo: true,
        applicant: true,
        bankAccount: true,
        dpAccount: true,
        allotment: {
          include: { sales: true }
        }
      },
      orderBy: { applicationDate: 'desc' }
    });
    res.json(applications);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch applications.' });
  }
});

app.get('/api/applications/:id', async (req, res) => {
  try {
    const application = await prisma.application.findUnique({
      where: { id: Number(req.params.id) },
      include: {
        ipo: true,
        applicant: true,
        bankAccount: true,
        dpAccount: true,
        allotment: {
          include: { sales: true }
        }
      }
    });
    if (!application) return res.status(404).json({ error: 'Application not found' });
    res.json(application);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch application details.' });
  }
});

app.delete('/api/applications/:id', async (req, res) => {
  try {
    await prisma.$transaction(async (tx) => {
      const appRecord = await tx.application.findUnique({
        where: { id: Number(req.params.id) },
        include: { allotment: { include: { sales: true } } }
      });
      if (!appRecord) throw new Error('Application not found.');

      if (appRecord.status === 'Applied') {
        await tx.bankAccountDetail.update({
          where: { id: appRecord.bankAccountId },
          data: { blockedAmount: { decrement: appRecord.totalAppliedAmount } }
        });
      }

      if (appRecord.allotment) {
        await tx.sale.deleteMany({ where: { allotmentId: appRecord.allotment.id } });
        await tx.allotment.delete({ where: { id: appRecord.allotment.id } });
      }

      await tx.application.delete({ where: { id: appRecord.id } });
    });

    res.json({ message: 'Application deleted and funds adjusted successfully.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to delete application.' });
  }
});

// --- DP PORTFOLIO ROUTE ---

app.get('/api/dp-portfolio', async (req, res) => {
  try {
    const dpAccounts = await prisma.dpAccountDetail.findMany({
      include: {
        applicant: true,
        applications: {
          where: { status: { in: ['Allotted', 'Partially Allotted'] } },
          include: {
            ipo: true,
            allotment: { include: { sales: true } }
          }
        }
      }
    });

    const portfolio = dpAccounts.map(dp => {
      let totalDpHoldingValue = 0;
      const scripts = [];

      dp.applications.forEach(app => {
        if (app.allotment) {
          const soldQty = app.allotment.sales.reduce((sum, s) => sum + s.soldQty, 0);
          const remainingQty = app.allotment.allottedQty - soldQty;
          if (remainingQty > 0) {
            const purchaseValue = remainingQty * app.allotment.allottedRate;
            totalDpHoldingValue += purchaseValue;
            scripts.push({
              ipoName: app.ipo.name,
              allottedQty: app.allotment.allottedQty,
              soldQty,
              remainingQty,
              allottedRate: app.allotment.allottedRate,
              purchaseValue
            });
          }
        }
      });

      return {
        id: dp.id,
        applicantName: dp.applicant.name,
        dpName: dp.dpName,
        dpId: dp.dpId,
        cashBalance: dp.balance || 0,
        totalDpHoldingValue,
        scripts
      };
    });

    res.json(portfolio);
  } catch (error) {
    res.status(500).json({ error: 'Failed to load DP portfolio.' });
  }
});

// --- ALLOTMENT PHASE ROUTE (Unblocks ALL + Auto-Debits Bank Ledger) ---

app.post('/api/allotments', async (req, res) => {
  const { applicationId, allottedQty, allottedRate } = req.body;

  try {
    const transactionResult = await prisma.$transaction(async (tx) => {
      const appRecord = await tx.application.findUnique({
        where: { id: Number(applicationId) }
      });

      if (!appRecord) throw new Error('Application not found.');
      if (appRecord.status !== 'Applied') throw new Error('This application has already been processed.');

      const totalAllottedAmount = Number(allottedQty) * Number(allottedRate);
      const refundAmount = appRecord.totalAppliedAmount - totalAllottedAmount;

      let newStatus = 'Allotted';
      if (Number(allottedQty) === 0) {
        newStatus = 'Unallotted';
      } else if (Number(allottedQty) < appRecord.appliedQty) {
        newStatus = 'Partially Allotted';
      }

      const allotment = await tx.allotment.create({
        data: {
          applicationId: Number(applicationId),
          allottedQty: Number(allottedQty),
          allottedRate: Number(allottedRate),
          totalAllottedAmount: totalAllottedAmount
        }
      });

      await tx.application.update({
        where: { id: Number(applicationId) },
        data: { status: newStatus }
      });

      // Release 100% of blocked funds from Bank Account
      await tx.bankAccountDetail.update({
        where: { id: appRecord.bankAccountId },
        data: {
          blockedAmount: {
            decrement: appRecord.totalAppliedAmount
          }
        }
      });

      // Auto-post debit to Bank Account ledger if shares were allotted
      if (totalAllottedAmount > 0) {
        const ipoInfo = await tx.ipo.findUnique({ where: { id: appRecord.ipoId } });
        const txDate = new Date();
        await tx.accountTransaction.create({
          data: {
            transactionDate: txDate,
            financialYear: getFinancialYear(txDate),
            txType: 'IPO_ALLOTMENT_DEBIT',
            fromAccountType: 'BANK',
            fromAccountId: appRecord.bankAccountId,
            toAccountType: null,
            toAccountId: null,
            amount: totalAllottedAmount,
            remarks: `IPO Allotment: ${ipoInfo ? ipoInfo.name : 'IPO'} (${allottedQty} @ ₹${allottedRate})`,
            referenceId: allotment.id
          }
        });
        await adjustAccountBalance(tx, 'BANK', appRecord.bankAccountId, -totalAllottedAmount);
      }

      return { newStatus, refundAmount };
    });

    res.status(201).json(transactionResult);
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: error.message || 'Failed to process allotment.' });
  }
});

// --- EXIT PHASE (SELLING) ROUTE (Auto-Credits DP Ledger) ---

app.post('/api/sales', async (req, res) => {
  const { applicationId, soldQty, soldRate, totalSaleAmount } = req.body;

  try {
    const transactionResult = await prisma.$transaction(async (tx) => {
      const appRecord = await tx.application.findUnique({
        where: { id: Number(applicationId) },
        include: { allotment: { include: { sales: true } } }
      });

      if (!appRecord || !appRecord.allotment) {
        throw new Error('Allotment not found.');
      }

      const totalSoldSoFar = appRecord.allotment.sales.reduce((sum, s) => sum + s.soldQty, 0);
      const remainingQty = appRecord.allotment.allottedQty - totalSoldSoFar;
      const currentSoldQty = Number(soldQty);

      if (currentSoldQty > remainingQty) {
        throw new Error(`Cannot sell more than you hold. Remaining shares: ${remainingQty}`);
      }

      const sale = await tx.sale.create({
        data: {
          allotmentId: appRecord.allotment.id,
          soldQty: currentSoldQty,
          soldRate: Number(soldRate),
          totalSaleAmount: Number(totalSaleAmount)
        }
      });

      // Auto-post credit to DP Account ledger (entered price is net of charges)
      const ipoInfo = await tx.ipo.findUnique({ where: { id: appRecord.ipoId } });
      const saleTxDate = sale.saleDate || new Date();
      await tx.accountTransaction.create({
        data: {
          transactionDate: saleTxDate,
          financialYear: getFinancialYear(saleTxDate),
          txType: 'IPO_SALE_CREDIT',
          fromAccountType: null,
          fromAccountId: null,
          toAccountType: 'DP',
          toAccountId: appRecord.dpAccountId,
          amount: Number(totalSaleAmount),
          remarks: `IPO Sale: ${ipoInfo ? ipoInfo.name : 'IPO'} (${currentSoldQty} @ ₹${soldRate})`,
          referenceId: sale.id
        }
      });
      await adjustAccountBalance(tx, 'DP', appRecord.dpAccountId, Number(totalSaleAmount));

      if (totalSoldSoFar + currentSoldQty === appRecord.allotment.allottedQty) {
        await tx.application.update({
          where: { id: Number(applicationId) },
          data: { status: 'Sold' }
        });
      }

      return sale;
    });

    res.status(201).json(transactionResult);
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: error.message || 'Failed to process sale.' });
  }
});

// --- ACCOUNT TRANSACTION LEDGER ROUTES ---

// CREATE: Transfer, Opening Balance, External Deposit, or Withdrawal
app.post('/api/account-transactions', async (req, res) => {
  const { transactionDate, txType, fromAccountType, fromAccountId, toAccountType, toAccountId, amount, remarks } = req.body;
  const amt = Number(amount);

  if (!amt || amt <= 0) {
    return res.status(400).json({ error: 'Amount must be greater than 0.' });
  }
  if (
    txType === 'TRANSFER' &&
    fromAccountType === toAccountType &&
    Number(fromAccountId) === Number(toAccountId)
  ) {
    return res.status(400).json({ error: 'From and To accounts cannot be the same.' });
  }

  try {
    const txDate = transactionDate ? new Date(transactionDate) : new Date();
    const record = await prisma.$transaction(async (tx) => {
      const created = await tx.accountTransaction.create({
        data: {
          transactionDate: txDate,
          financialYear: getFinancialYear(txDate),
          txType,
          fromAccountType: fromAccountType || null,
          fromAccountId: fromAccountId ? Number(fromAccountId) : null,
          toAccountType: toAccountType || null,
          toAccountId: toAccountId ? Number(toAccountId) : null,
          amount: amt,
          remarks: remarks || null
        }
      });

      if (created.fromAccountType && created.fromAccountId) {
        await adjustAccountBalance(tx, created.fromAccountType, created.fromAccountId, -amt);
      }
      if (created.toAccountType && created.toAccountId) {
        await adjustAccountBalance(tx, created.toAccountType, created.toAccountId, amt);
      }

      return created;
    });

    res.status(201).json(record);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to record transaction.' });
  }
});

// READ: FY-wise summary and detailed transaction list
app.get('/api/account-transactions', async (req, res) => {
  const { fy, accountType, accountId } = req.query;
  try {
    const allTx = await prisma.accountTransaction.findMany({
      orderBy: [{ transactionDate: 'desc' }, { id: 'desc' }]
    });

    const banks = await prisma.bankAccountDetail.findMany({ include: { applicant: true } });
    const dps = await prisma.dpAccountDetail.findMany({ include: { applicant: true } });

    const bankMap = {};
    banks.forEach(b => { bankMap[b.id] = `${b.applicant.name} - ${b.bankName} (${b.accountNo})`; });
    const dpMap = {};
    dps.forEach(d => { dpMap[d.id] = `${d.applicant.name} - ${d.dpName} (${d.dpId})`; });

    const formatAccount = (type, id) => {
      if (!type || !id) return 'External';
      return type === 'BANK' ? (bankMap[id] || `Bank #${id}`) : (dpMap[id] || `DP #${id}`);
    };

    const availableYears = [...new Set(allTx.map(t => t.financialYear))].sort().reverse();

    const filtered = allTx.filter(t => {
      if (fy && fy !== 'ALL' && t.financialYear !== fy) return false;
      if (accountType && accountId) {
        const idNum = Number(accountId);
        const matchFrom = t.fromAccountType === accountType && t.fromAccountId === idNum;
        const matchTo = t.toAccountType === accountType && t.toAccountId === idNum;
        if (!matchFrom && !matchTo) return false;
      }
      return true;
    });

    const enriched = filtered.map(t => ({
      ...t,
      fromLabel: formatAccount(t.fromAccountType, t.fromAccountId),
      toLabel: formatAccount(t.toAccountType, t.toAccountId)
    }));

    let totalInflow = 0;
    let totalOutflow = 0;
    enriched.forEach(t => {
      if (accountType && accountId) {
        const idNum = Number(accountId);
        if (t.toAccountType === accountType && t.toAccountId === idNum) totalInflow += t.amount;
        if (t.fromAccountType === accountType && t.fromAccountId === idNum) totalOutflow += t.amount;
      } else {
        if (!t.fromAccountType && t.toAccountType) totalInflow += t.amount;
        if (t.fromAccountType && !t.toAccountType) totalOutflow += t.amount;
      }
    });

    res.json({
      availableYears,
      summary: {
        totalInflow,
        totalOutflow,
        netFlow: totalInflow - totalOutflow,
        txCount: enriched.length
      },
      transactions: enriched
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to load transactions.' });
  }
});

// DELETE: Reverse balances and remove transaction
app.delete('/api/account-transactions/:id', async (req, res) => {
  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.accountTransaction.findUnique({
        where: { id: Number(req.params.id) }
      });
      if (!existing) throw new Error('Transaction not found.');

      if (existing.fromAccountType && existing.fromAccountId) {
        await adjustAccountBalance(tx, existing.fromAccountType, existing.fromAccountId, existing.amount);
      }
      if (existing.toAccountType && existing.toAccountId) {
        await adjustAccountBalance(tx, existing.toAccountType, existing.toAccountId, -existing.amount);
      }

      await tx.accountTransaction.delete({ where: { id: existing.id } });
    });

    res.json({ message: 'Transaction deleted and balances reversed.' });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Failed to delete transaction.' });
  }
});

// --- DEVELOPER / TESTING TOOLS ROUTES ---

app.delete('/api/dev/reset-transactions', async (req, res) => {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.sale.deleteMany({});
      await tx.allotment.deleteMany({});
      await tx.application.deleteMany({});
      await tx.accountTransaction.deleteMany({});
      await tx.bankAccountDetail.updateMany({ data: { blockedAmount: 0, balance: 0 } });
      await tx.dpAccountDetail.updateMany({ data: { balance: 0 } });
    });

    res.json({ message: 'Transactional data reset successfully.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to reset transactional data.' });
  }
});

// POST: Recalculate blockedAmount on all Bank Accounts from active 'Applied' applications
app.post('/api/dev/recalc-blocked', async (req, res) => {
  try {
    await prisma.$transaction(async (tx) => {
      // 1. Reset all blocked amounts to 0
      await tx.bankAccountDetail.updateMany({ data: { blockedAmount: 0 } });

      // 2. Sum only applications that are genuinely still 'Applied'
      const activeApplied = await tx.application.findMany({
        where: { status: 'Applied' }
      });

      const sums = {};
      activeApplied.forEach(app => {
        sums[app.bankAccountId] = (sums[app.bankAccountId] || 0) + Number(app.totalAppliedAmount || 0);
      });

      for (const [bankId, total] of Object.entries(sums)) {
        await tx.bankAccountDetail.update({
          where: { id: Number(bankId) },
          data: { blockedAmount: total }
        });
      }
    });

    res.json({ message: 'Blocked amounts recalculated from active Applied bids.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to recalculate blocked amounts.' });
  }
});

// --- SCRAPER STATUS, LOGS & MANUAL TRIGGER ROUTES ---

app.get('/api/scraper-status', (req, res) => {
  res.json(getScraperStatus());
});

app.get('/api/scraper-logs', (req, res) => {
  res.json({ logs: getErrorLogs() });
});

app.post('/api/scraper-clear-error', (req, res) => {
  clearErrorStatus();
  res.json({ message: 'Error status cleared.' });
});

app.post('/api/scraper-run', async (req, res) => {
  const result = await syncIposFromWeb(prisma);
  res.json(result);
});

// Schedule automatic IPO sync once daily at 09:30 AM IST
cron.schedule('30 9 * * *', async () => {
  console.log('[CRON] Running daily IPO sync...');
  await syncIposFromWeb(prisma);
}, {
  timezone: 'Asia/Kolkata'
});

// Start the Server
app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});