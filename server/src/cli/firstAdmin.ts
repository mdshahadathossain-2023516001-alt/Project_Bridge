// Makes the first Admin of a new database. Run once, on the server: npm run first-admin -- you@example.com
import '../config.js';
import { prisma } from '../lib/prisma.js';
import { emailOnlySchema } from '../modules/accounts/schemas.js';
import { makeFirstAdmin } from '../modules/admin/firstAdmin.js';

const input = emailOnlySchema.safeParse({ email: process.argv[2] });
try {
  if (!input.success) throw new Error('Give the email of the account: npm run first-admin -- you@example.com');
  const { name } = await makeFirstAdmin(input.data.email);
  console.log(`${name} is now an Admin. Reload the site to see the Admin area.`);
} catch (err) {
  console.error(`[first-admin] ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
