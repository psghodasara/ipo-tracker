require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { PrismaClient } = require('@prisma/client');

const app = express();
app.use(express.static('public'));
const prisma = new PrismaClient();
const PORT = process.env.PORT || 3000;

const path = require('path');

const cron = require('node-cron');
const {
  syncIposFromWeb,
  getScraperStatus,
  getErrorLogs,
  clearErrorStatus
} = require('./services/ipoScraper');

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Health Check Route
app.get('/', (req, res) => {
  res.json({ message: 'IPO Tracker Backend is running perfectly.' });
});

// --- APPLICANT MASTER API ---

// 1. Fetch all Applicant Master records
app.get('/api/applicant-master', async (req, res) => {
  try {
    const applicants = await prisma.applicantMaster.findMany();
    res.json(applicants);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch applicant master list.' });
  }
});

// 2. Create a new Applicant Master record
app.post('/api/applicant-master', async (req, res) => {
  const { name, aadhaarNo, panNo, mobileNo, address } = req.body;
  
  try {
    const applicant = await prisma.applicantMaster.create({
      data: { name, aadhaarNo, panNo, mobileNo, address }
    });
    res.status(201).json({ message: 'Applicant created successfully.', data: applicant });
  } catch (error) {
    // Captures unique constraint errors (e.g., if Applicant Name already exists)
    res.status(400).json({ error: 'Failed to save. Applicant Name must be unique.' });
  }
});

// 3. Update an existing Applicant Master record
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
// READ: Fetch all bank accounts (includes linked Applicant Name)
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

// UPDATE: Modify an existing bank account
app.put('/api/bank-accounts/:id', async (req, res) => {
  const { id } = req.params;
  const { bankName, accountNo, isDefault, applicantId } = req.body;
  
  try {
    // Enforce the "Only One Default" rule during updates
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
      // Remove default status from all other bank accounts for this applicant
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
// READ: Fetch all DP accounts (includes linked Applicant Name)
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

// UPDATE: Modify an existing DP account
app.put('/api/dp-accounts/:id', async (req, res) => {
  const { id } = req.params;
  const { dpName, dpId, isDefault, applicantId } = req.body;
  
  try {
    // Enforce the "Only One Default" rule during updates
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

// Applicant API: Fetch all applicants with their bank and DP accounts
app.get('/api/applicants', async (req, res) => {
  try {
    const applicants = await prisma.applicant.findMany({
      include: {
        bankAccounts: true,
        dpAccounts: true
      }
    });
    res.json(applicants);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch applicants.' });
  }
});

// --- IPO MASTER ROUTES ---

// Helper function to safely parse dates from the frontend
const parseDate = (dateString) => dateString ? new Date(dateString).toISOString() : null;

// CREATE: Add a new manual IPO record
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

// READ: Fetch all IPOs
app.get('/api/ipos', async (req, res) => {
  try {
    const ipos = await prisma.ipo.findMany({ orderBy: { id: 'desc' } });
    res.json(ipos);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch IPOs.' });
  }
});

// UPDATE: Modify an existing IPO record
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

// DELETE: Remove an IPO (Blocked if linked to applications)
app.delete('/api/ipos/:id', async (req, res) => {
  try {
    await prisma.ipo.delete({ where: { id: Number(req.params.id) } });
    res.json({ message: 'IPO deleted successfully.' });
  } catch (error) {
    res.status(400).json({ error: 'Cannot delete: This IPO has linked applications.' });
  }
});

// --- IPO APPLICATION ROUTES ---

// CREATE: Apply for an IPO (Includes instant fund blocking)
app.post('/api/applications', async (req, res) => {
  const { ipoId, applicantId, bankAccountId, dpAccountId, applicationType, appliedQty, rate, totalAppliedAmount } = req.body;
  
  try {
    // Run both the application creation and fund blocking inside a single transaction
    const transactionResult = await prisma.$transaction(async (tx) => {
      
      // 1. Create the application record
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

      // 2. Block the funds in the selected bank account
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

// READ: Fetch Applications (for the dashboard and archive)
app.get('/api/applications', async (req, res) => {
  try {
    const applications = await prisma.application.findMany({
      include: {
        ipo: true,
        applicant: true,
        bankAccount: true,
        dpAccount: true,
        // NEW: Pull the allotment and nested sales data for holding/P&L calculations
        allotment: { 
          include: { 
            sales: true 
          } 
        }
      },
      orderBy: { applicationDate: 'desc' }
    });
    res.json(applications);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch applications.' });
  }
});

// --- ALLOTMENT PHASE ROUTES ---

// READ: Fetch a single application by ID (for the update screen)
app.get('/api/applications/:id', async (req, res) => {
  try {
    const application = await prisma.application.findUnique({
      where: { id: Number(req.params.id) },
      include: { 
        ipo: true, 
        applicant: true, 
        bankAccount: true, 
        dpAccount: true,
        // NEW: Pull the allotment and nested sales data for the sell form
        allotment: { 
          include: { 
            sales: true 
          } 
        }
      }
    });
    if (!application) return res.status(404).json({ error: 'Application not found' });
    res.json(application);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch application details.' });
  }
});

// DELETE: Remove an Application and safely unblock funds
app.delete('/api/applications/:id', async (req, res) => {
  try {
    await prisma.$transaction(async (tx) => {
      const appRecord = await tx.application.findUnique({
        where: { id: Number(req.params.id) },
        include: { allotment: { include: { sales: true } } }
      });

      if (!appRecord) throw new Error('Application not found.');

      // If the status is still 'Applied', the funds are currently blocked. We must release them.
      if (appRecord.status === 'Applied') {
        await tx.bankAccountDetail.update({
          where: { id: appRecord.bankAccountId },
          data: { 
            blockedAmount: { decrement: appRecord.totalAppliedAmount } 
          }
        });
      }

      // Maintain relational integrity by deleting child records first
      if (appRecord.allotment) {
        await tx.sale.deleteMany({ where: { allotmentId: appRecord.allotment.id } });
        await tx.allotment.delete({ where: { id: appRecord.allotment.id } });
      }

      // Finally, delete the application
      await tx.application.delete({ where: { id: appRecord.id } });
    });

    res.json({ message: 'Application deleted and funds adjusted successfully.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to delete application.' });
  }
});

// READ: Fetch DP Accounts with dynamic script-by-script holding portfolio
app.get('/api/dp-portfolio', async (req, res) => {
  try {
    const dpAccounts = await prisma.dpAccountDetail.findMany({
      include: {
        applicant: true,
        applications: {
          where: {
            status: { in: ['Allotted', 'Partially Allotted'] }
          },
          include: {
            ipo: true,
            allotment: {
              include: { sales: true }
            }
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
        totalDpHoldingValue,
        scripts
      };
    });

    res.json(portfolio);
  } catch (error) {
    res.status(500).json({ error: 'Failed to load DP portfolio.' });
  }
});

// CREATE: Process Allotment & Unblock Funds
app.post('/api/allotments', async (req, res) => {
  const { applicationId, allottedQty, allottedRate } = req.body;

  try {
    const transactionResult = await prisma.$transaction(async (tx) => {
      // 1. Fetch the original application to get the applied amounts and linked bank account
      const appRecord = await tx.application.findUnique({
        where: { id: Number(applicationId) }
      });

      if (!appRecord) throw new Error('Application not found.');
      if (appRecord.status !== 'Applied') throw new Error('This application has already been processed.');

      // 2. Calculate the math
      const totalAllottedAmount = Number(allottedQty) * Number(allottedRate);
      const refundAmount = appRecord.totalAppliedAmount - totalAllottedAmount;

      // 3. Determine the exact new status
      let newStatus = 'Allotted';
      if (Number(allottedQty) === 0) {
          newStatus = 'Unallotted';
      } else if (Number(allottedQty) < appRecord.appliedQty) {
          newStatus = 'Partially Allotted';
      }

      // 4. Create the Allotment record
      const allotment = await tx.allotment.create({
        data: {
          applicationId: Number(applicationId),
          allottedQty: Number(allottedQty),
          allottedRate: Number(allottedRate),
          totalAllottedAmount: totalAllottedAmount
        }
      });

      // 5. Update the Application status
      await tx.application.update({
        where: { id: Number(applicationId) },
        data: { status: newStatus }
      });

      // 6. Release unused funds back to the Bank Account's blocked amount
      if (refundAmount > 0) {

        // Inside app.post('/api/allotments') transaction:
        // Release ALL blocked funds from the Bank Account (refund goes to balance, allotted goes to equity)
        await tx.bankAccountDetail.update({
          where: { id: appRecord.bankAccountId },
          data: { 
            blockedAmount: { 
              decrement: refundAmount 
            } 
          }
        });
      }
      return { newStatus, refundAmount };
    });

    res.status(201).json(transactionResult);
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: error.message || 'Failed to process allotment.' });
  }
});

// --- EXIT PHASE (SELLING) ROUTE ---

// CREATE: Process a Sale and conditionally update status to 'Sold'
app.post('/api/sales', async (req, res) => {
  const { applicationId, soldQty, soldRate, totalSaleAmount } = req.body;

  try {
    const transactionResult = await prisma.$transaction(async (tx) => {
      // 1. Fetch application and its sales history
      const appRecord = await tx.application.findUnique({
        where: { id: Number(applicationId) },
        include: { allotment: { include: { sales: true } } }
      });

      if (!appRecord || !appRecord.allotment) {
        throw new Error('Allotment not found.');
      }

      // 2. Calculate remaining shares
      const totalSoldSoFar = appRecord.allotment.sales.reduce((sum, s) => sum + s.soldQty, 0);
      const remainingQty = appRecord.allotment.allottedQty - totalSoldSoFar;
      const currentSoldQty = Number(soldQty);

      if (currentSoldQty > remainingQty) {
        throw new Error(`Cannot sell more than you hold. Remaining shares: ${remainingQty}`);
      }

      // 3. Create the partial or full sale record
      const sale = await tx.sale.create({
        data: {
          allotmentId: appRecord.allotment.id,
          soldQty: currentSoldQty,
          soldRate: Number(soldRate),
          totalSaleAmount: Number(totalSaleAmount)
        }
      });

      // 4. If everything is sold, mark the application as 'Sold' to move it to the Archive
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

// --- DEVELOPER / TESTING TOOLS ROUTES ---

// DELETE: Reset all transaction tables while keeping Master Data intact
app.delete('/api/dev/reset-transactions', async (req, res) => {
  try {
    await prisma.$transaction(async (tx) => {
      // 1. Delete Sales (Must be deleted first as they depend on Allotments)
      await tx.sale.deleteMany({});
      
      // 2. Delete Allotments (Must be deleted before Applications)
      await tx.allotment.deleteMany({});
      
      // 3. Delete Applications (Leaves Master Data untouched)
      await tx.application.deleteMany({});
      
      // 4. Reset all Bank Account blocked amounts back to ₹0
      await tx.bankAccountDetail.updateMany({
        data: { blockedAmount: 0 }
      });
    });
    
    res.json({ message: 'Transactional data reset successfully.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to reset transactional data.' });
  }
});

// --- DEVELOPER / TESTING TOOLS ROUTES ---

// DELETE: Reset all transaction tables while keeping Master Data intact
app.delete('/api/dev/reset-transactions', async (req, res) => {
  try {
    await prisma.$transaction(async (tx) => {
      // 1. Delete Sales (Must be deleted first as they depend on Allotments)
      await tx.sale.deleteMany({});
      
      // 2. Delete Allotments (Must be deleted before Applications)
      await tx.allotment.deleteMany({});
      
      // 3. Delete Applications (Leaves Master Data untouched)
      await tx.application.deleteMany({});
      
      // 4. Reset all Bank Account blocked amounts back to ₹0
      await tx.bankAccountDetail.updateMany({
        data: { blockedAmount: 0 }
      });
    });
    
    res.json({ message: 'Transactional data reset successfully.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to reset transactional data.' });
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