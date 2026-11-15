const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const applicant = await prisma.applicant.create({
    data: {
      name: 'Rahul Sharma',
      bankAccounts: {
        create: { bankName: 'HDFC Bank', accountNo: '1234567890' }
      },
      dpAccounts: {
        create: { providerName: 'Zerodha', dpId: '12081600' }
      }
    },
    include: { bankAccounts: true, dpAccounts: true }
  });

  const ipo = await prisma.ipo.create({
    data: { name: 'TechNova IPO', baseLotSize: 30, maxRate: 500 }
  });

  console.log('Mock Data Inserted successfully:');
  console.log(`Applicant ID: ${applicant.id}`);
  console.log(`Bank Account ID: ${applicant.bankAccounts[0].id}`);
  console.log(`DP Account ID: ${applicant.dpAccounts[0].id}`);
  console.log(`IPO ID: ${ipo.id}`);
}

main()
  .catch(e => console.error(e))
  .finally(async () => await prisma.$disconnect());