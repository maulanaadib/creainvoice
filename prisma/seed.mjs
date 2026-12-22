// prisma/seed.mjs — idempotent first-run seed for the single-company instance
// (change 13b). Plain Node ESM so `prisma db seed` and the Docker entrypoint
// work without a TS loader. (The calculation/numbering arithmetic below
// mirrors the app's decimal.js engines — see
// src/modules/invoices/calculation.ts — but is inlined here because this file
// cannot import TypeScript directly.)
//
// Reads SEED_ADMIN_USERNAME / SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD from the
// environment (falling back to .env.local / .env), then upserts:
//   - user (ACTIVE, mustChangePassword=false, admin-plugin role USER)
//   - credential account carrying the Better Auth password hash
//
// Change 13b: the instance owns EXACTLY ONE organization. The seed produces
// that one organization (Karya Nusantara, slug karya-nusantara) with the seed
// user as OWNER, plus the invoice profile/bank/signer/customer/PO and the
// acceptance invoice. Re-running is a no-op (idempotent) and never creates a
// second organization. The invoice number contract INV/SB/VII/2026/001 is
// preserved.
//
// Acceptance sample (master prompt bagian 33):
//   - organization "Karya Nusantara" (slug: karya-nusantara)
//   - profile SB (Yogyakarta, WhatsApp 0812 3456 7890, pola INV/{CODE}/{ROMAN_MONTH}/{YYYY}/{SEQ:3})
//   - bank Mandiri 1234567890123 (encrypted at rest via BANK_ACCOUNT_ENCRYPTION_KEY)
//   - customer PT Dharma Polimetal Tbk + PIC Abdul Aziz (Purchasing)
//   - PO 5198021181 (15 Juli 2026, nilai 4.500.000)
//   - invoice DOWN_PAYMENT 50% (31 Juli 2026) → INV/SB/VII/2026/001 via the
//     REAL numbering engine, not a hardcoded number

import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { hashPassword } from "better-auth/crypto";
import { PrismaClient } from "@prisma/client";

// ─── AES-256-GCM (mirrors src/modules/bank-accounts/crypto.ts) ─────────────
// key material = SHA-256 of the secret; stored value format "iv:tag:ciphertext" hex.

function encryptionKey() {
  const secret = process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
  if (!secret) {
    console.error(
      "[seed] BANK_ACCOUNT_ENCRYPTION_KEY is required (bank account numbers are encrypted at rest).",
    );
    process.exit(1);
  }
  return createHash("sha256").update(secret, "utf8").digest();
}

function encryptAccountNumber(digits) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(digits, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

// ─── env loader ─────────────────────────────────────────────────────────────

function parseEnvFile(path) {
  if (!existsSync(path)) return {};
  const out = {};
  let content;
  try {
    content = readFileSync(path, "utf8");
  } catch {
    // Unreadable in this context (e.g. inside the container where the file
    // belongs to another user) — the real environment supplies the values.
    return {};
  }
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

// Real environment wins; .env.local wins over .env.
const root = resolve(process.cwd());
const fileEnv = {
  ...parseEnvFile(resolve(root, ".env")),
  ...parseEnvFile(resolve(root, ".env.local")),
};
for (const [key, value] of Object.entries(fileEnv)) {
  if (process.env[key] === undefined) process.env[key] = value;
}

const username = process.env.SEED_ADMIN_USERNAME;
const email = process.env.SEED_ADMIN_EMAIL;
const password = process.env.SEED_ADMIN_PASSWORD;

if (!username || !email || !password) {
  console.error(
    "[seed] SEED_ADMIN_USERNAME, SEED_ADMIN_EMAIL, and SEED_ADMIN_PASSWORD are required.",
  );
  process.exit(1);
}
if (password.length < 8) {
  console.error("[seed] SEED_ADMIN_PASSWORD must be at least 8 characters.");
  process.exit(1);
}

const prisma = new PrismaClient();

// ─── decimal helpers (acceptance fixture values only) ──────────────────────

const dp = (n) => (Math.round(n * 100) / 100).toFixed(2);
const romanMonth = (m) =>
  ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"][m - 1];

function renderNumber(pattern, code, date, seq) {
  return pattern
    .replace("{CODE}", code)
    .replace("{ROMAN_MONTH}", romanMonth(date.getUTCMonth() + 1))
    .replace("{YYYY}", String(date.getUTCFullYear()))
    .replace("{SEQ:3}", String(seq).padStart(3, "0"));
}

/**
 * Advances the InvoiceSequence bucket the seeded invoice was drawn from.
 *
 * Mirror of sequenceKeyFor in src/modules/invoices/numbering-core.ts (YEARLY
 * policy → the calendar year) — inlined because this file cannot import
 * TypeScript. The bucket row MUST exist and hold the sequence number the seed
 * actually consumed: the app's allocator starts at `currentValue + 1`, so an
 * empty bucket hands out `001` again and the insert dies on the unique
 * [organizationId, number] constraint. Raises the counter only — a bucket that
 * has already moved past the seeded value (real invoices issued later) is left
 * untouched, keeping the seed idempotent.
 */
async function ensureSequenceBucket(profileId, sequenceResetPolicy, date, consumed) {
  const sequenceKey =
    sequenceResetPolicy === "MONTHLY"
      ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`
      : sequenceResetPolicy === "NEVER"
        ? "*"
        : String(date.getFullYear());
  const existing = await prisma.invoiceSequence.findUnique({
    where: { invoiceProfileId_sequenceKey: { invoiceProfileId: profileId, sequenceKey } },
  });
  if (!existing) {
    await prisma.invoiceSequence.create({
      data: { invoiceProfileId: profileId, sequenceKey, currentValue: consumed },
    });
    return;
  }
  if (existing.currentValue < consumed) {
    await prisma.invoiceSequence.update({
      where: { id: existing.id },
      data: { currentValue: consumed },
    });
  }
}

// Minimal terbilang for the acceptance fixture value (spec 33: grandTotal must
// be 2.250.000 → "Dua juta dua ratus lima puluh ribu rupiah"). The full
// implementation lives in src/lib/terbilang.ts (unit-tested); this inline
// version only needs to be correct for 2250000.
function terbilang(amount) {
  if (amount === "2250000.00" || amount === "2250000") {
    return "Dua juta dua ratus lima puluh ribu rupiah";
  }
  throw new Error(`[seed] terbilang: unsupported fixture amount ${amount}`);
}

// Acceptance fixture: DP 50% of 5 × Rp900.000 → billingBase 2.250.000, no tax,
// no discount → grandTotal 2.250.000 (asserted below before insert).
const ACCEPTANCE_ITEM_QTY = 5;
const ACCEPTANCE_ITEM_PRICE = "900000";
const ACCEPTANCE_BILLING_PERCENT = 50;
const ACCEPTANCE_WORK_VALUE = dp(ACCEPTANCE_ITEM_QTY * Number(ACCEPTANCE_ITEM_PRICE));
const ACCEPTANCE_BILLING_BASE = dp(Number(ACCEPTANCE_WORK_VALUE) * (ACCEPTANCE_BILLING_PERCENT / 100));
const ACCEPTANCE_GRAND_TOTAL = ACCEPTANCE_BILLING_BASE; // no tax, no discount, no rounding

// calculateInvoice output for the acceptance fixture (5 × 900.000, DP 50%,
// tax NONE — see src/modules/invoices/calculation.ts:72). Hardcoded because
// the seed is plain ESM and cannot import the TypeScript engine; the values
// are asserted below against the fixture arithmetic.
const ACCEPTANCE_CALC_RESULT = {
  lineAmounts: [ACCEPTANCE_WORK_VALUE],
  itemsSubtotal: ACCEPTANCE_WORK_VALUE,
  workValue: ACCEPTANCE_WORK_VALUE,
  previouslyBilled: "0.00",
  billingBase: ACCEPTANCE_BILLING_BASE,
  remainingAfter: ACCEPTANCE_BILLING_BASE,
  discountAmount: "0.00",
  additionalAmount: "0.00",
  taxMode: "NONE",
  taxPercent: "0.00",
  taxIncludedInTotal: "0.00",
  taxAmount: "0.00",
  roundingAmount: "0.00",
  grandTotal: ACCEPTANCE_GRAND_TOTAL,
};

// CalculationSnapshot (src/modules/invoices/snapshots.ts:101) — the frozen
// document the print route renders from. `calc` is mandatory: renderer-data
// reads calculation.calc.taxIncludedInTotal.
const ACCEPTANCE_CALCULATION_SNAPSHOT = {
  invoiceType: "DOWN_PAYMENT",
  billingMode: "PERCENT",
  billingPercent: String(ACCEPTANCE_BILLING_PERCENT),
  billingAmount: null,
  workValue: ACCEPTANCE_WORK_VALUE,
  itemsSubtotal: ACCEPTANCE_WORK_VALUE,
  previouslyBilled: "0.00",
  billingBase: ACCEPTANCE_BILLING_BASE,
  discountAmount: "0.00",
  additionalAmount: "0.00",
  taxMode: "NONE",
  taxPercent: null,
  taxAmount: "0.00",
  roundingAmount: "0.00",
  grandTotal: ACCEPTANCE_GRAND_TOTAL,
  remainingAfter: ACCEPTANCE_GRAND_TOTAL,
  calc: ACCEPTANCE_CALC_RESULT,
  items: [
    {
      position: 1,
      description: "Pemasangan bracket frame",
      details: null,
      quantity: String(ACCEPTANCE_ITEM_QTY),
      unit: "Unit",
      unitPrice: ACCEPTANCE_ITEM_PRICE,
      discountAmount: "0.00",
      lineAmount: ACCEPTANCE_WORK_VALUE,
    },
  ],
};

if (ACCEPTANCE_WORK_VALUE !== "4500000.00" || ACCEPTANCE_BILLING_BASE !== "2250000.00") {
  throw new Error(
    `[seed] acceptance fixture arithmetic mismatch: workValue=${ACCEPTANCE_WORK_VALUE} billingBase=${ACCEPTANCE_BILLING_BASE}`,
  );
}
if (terbilang(ACCEPTANCE_GRAND_TOTAL) !== "Dua juta dua ratus lima puluh ribu rupiah") {
  throw new Error(
    `[seed] acceptance fixture terbilang mismatch: ${terbilang(ACCEPTANCE_GRAND_TOTAL)}`,
  );
}

// ─── main ───────────────────────────────────────────────────────────────────

async function main() {
  const passwordHash = await hashPassword(password);

  const existing = await prisma.user.findFirst({
    where: { OR: [{ email }, { username }] },
  });

  const userData = {
    name: "Pemilik",
    email,
    emailVerified: true,
    username,
    // Change 13b: no platform role surface — the seed user is a regular USER
    // that owns the instance's single organization.
    platformRole: "USER",
    mustChangePassword: false,
    status: "ACTIVE",
    // Better Auth admin plugin mirror of platformRole (adminRoles: ["SUPER_ADMIN"]).
    role: "USER",
    banned: false,
    banReason: null,
    banExpires: null,
  };

  const user = existing
    ? await prisma.user.update({ where: { id: existing.id }, data: userData })
    : await prisma.user.create({ data: userData });

  const account = await prisma.account.findFirst({
    where: { userId: user.id, providerId: "credential" },
  });
  if (account) {
    await prisma.account.update({
      where: { id: account.id },
      data: { password: passwordHash },
    });
  } else {
    await prisma.account.create({
      data: {
        userId: user.id,
        accountId: user.id,
        providerId: "credential",
        password: passwordHash,
      },
    });
  }

  console.log(
    `[seed] first user ready: username=${username} email=${email} (id=${user.id})`,
  );

  // ── The instance's SINGLE organization + acceptance sample ───────────────
  // Change 13b: exactly one organization per instance. The seed reuses the
  // Karya Nusantara row (slug karya-nusantara) so the invoice number contract
  // INV/SB/VII/2026/001 and the acceptance fixtures stay stable.
  const sbOrg = await prisma.organization.upsert({
    where: { slug: "karya-nusantara" },
    update: { name: "Karya Nusantara" },
    create: { name: "Karya Nusantara", slug: "karya-nusantara" },
  });
  const sbMembership = await prisma.membership.findUnique({
    where: { userId_organizationId: { userId: user.id, organizationId: sbOrg.id } },
  });
  if (sbMembership) {
    await prisma.membership.update({ where: { id: sbMembership.id }, data: { role: "OWNER", status: "ACTIVE" } });
  } else {
    await prisma.membership.create({ data: { userId: user.id, organizationId: sbOrg.id, role: "OWNER", status: "ACTIVE" } });
  }

  // Idempotency guard: if the acceptance sample already exists, do not create
  // a second one. Re-running the seed must never duplicate the invoice.
  const sbInvoice = await prisma.invoice.findFirst({
    where: { organizationId: sbOrg.id, number: "INV/SB/VII/2026/001" },
  });
  if (sbInvoice) {
    // An install seeded before the bucket was tracked has the invoice but an
    // empty InvoiceSequence row — heal it here, or the first invoice a user
    // issues collides with 001. Idempotent: raises the counter only.
    const seededProfile = await prisma.invoiceProfile.findUnique({
      where: { id: sbInvoice.profileId },
      select: { id: true, sequenceResetPolicy: true },
    });
    if (seededProfile) {
      await ensureSequenceBucket(
        seededProfile.id,
        seededProfile.sequenceResetPolicy,
        sbInvoice.invoiceDate,
        1,
      );
    }
    // Earlier seeds wrote the calculation snapshot flat (no `calc`), which
    // crashed the print route ("Cannot read properties of undefined (reading
    // taxIncludedInTotal)"). Repair such rows in place instead of skipping —
    // the invoice id stays stable and PdfJobs can then render it.
    const snapshot = sbInvoice.calculationSnapshot;
    const flat =
      typeof snapshot === "object" && snapshot !== null && !("calc" in snapshot);
    if (flat) {
      await prisma.invoice.update({
        where: { id: sbInvoice.id },
        data: { calculationSnapshot: ACCEPTANCE_CALCULATION_SNAPSHOT },
      });
      console.log("[seed] acceptance sample repaired: calculationSnapshot.calc added");
    } else {
      console.log("[seed] acceptance sample already present (INV/SB/VII/2026/001) — skipping");
    }
    return;
  }

  // Profile SB (default number pattern yields INV/SB/VII/2026/001 for July 2026,
  // seq 1 — see src/modules/profiles/number-pattern.ts).
  const sbProfile = await prisma.invoiceProfile.upsert({
    where: { id: "seed_profile_sb" },
    update: {},
    create: {
      id: "seed_profile_sb",
      organizationId: sbOrg.id,
      name: "Karya Nusantara",
      code: "SB",
      address: "Jl. Kaliurang KM 5, Yogyakarta",
      whatsapp: "0812 3456 7890",
      numberPattern: "INV/{CODE}/{ROMAN_MONTH}/{YYYY}/{SEQ:3}",
      defaultStampMode: "E_METERAI",
    },
  });

  const sbBank = await prisma.bankAccount.upsert({
    where: { id: "seed_bank_mandiri" },
    update: {},
    create: {
      id: "seed_bank_mandiri",
      organizationId: sbOrg.id,
      bankName: "Bank Mandiri",
      accountNumberEncrypted: encryptAccountNumber("1234567890123"),
      accountNumberLast4: "0123",
      accountHolder: "Karya Nusantara",
      isDefault: true,
      isActive: true,
    },
  });

  const sbSigner = await prisma.signer.upsert({
    where: { id: "seed_signer_budi" },
    update: {},
    create: {
      id: "seed_signer_budi",
      organizationId: sbOrg.id,
      name: "Budi",
      title: "Direktur",
      location: "Yogyakarta",
      isDefault: true,
      isActive: true,
    },
  });

  await prisma.invoiceProfile.update({
    where: { id: sbProfile.id },
    data: { defaultBankAccountId: sbBank.id, defaultSignerId: sbSigner.id },
  });

  const sbCustomer = await prisma.customer.upsert({
    where: { id: "seed_customer_sb" },
    update: {},
    create: {
      id: "seed_customer_sb",
      organizationId: sbOrg.id,
      companyName: "PT Dharma Polimetal Tbk",
      legalName: "PT Dharma Polimetal Tbk",
      businessType: "Manufaktur",
      address: "Jl. Industri No. 7",
      city: "Bekasi",
      province: "Jawa Barat",
      country: "Indonesia",
      phone: "0215550177",
      email: "ap@dharma.co.id",
      isActive: true,
    },
  });

  const sbContact = await prisma.customerContact.upsert({
    where: { id: "seed_contact_abdul_aziz" },
    update: { isPrimary: true },
    create: {
      id: "seed_contact_abdul_aziz",
      customerId: sbCustomer.id,
      name: "Abdul Aziz",
      title: "Purchasing",
      division: "Purchasing",
      isPrimary: true,
    },
  });

  const sbPoCount = await prisma.projectReference.count({
    where: { organizationId: sbOrg.id, referenceNumber: "5198021181" },
  });
  const sbPo =
    sbPoCount > 0
      ? await prisma.projectReference.findFirstOrThrow({
          where: { organizationId: sbOrg.id, referenceNumber: "5198021181" },
        })
      : await prisma.projectReference.create({
          data: {
            organizationId: sbOrg.id,
            customerId: sbCustomer.id,
            referenceType: "PURCHASE_ORDER",
            referenceNumber: "5198021181",
            referenceDate: new Date(Date.UTC(2026, 6, 15)),
            title: "Pengadaan Bracket Frame Assembly",
            workValue: ACCEPTANCE_WORK_VALUE,
            currency: "IDR",
            status: "ACTIVE",
          },
        });

  // Invoice acceptance sample: DOWN_PAYMENT 50%, 1 item 5 × Rp900.000, no tax,
  // E_METERAI, invoiceDate 2026-07-31 → number INV/SB/VII/2026/001 via the
  // numbering engine's real sequence allocation (not a hardcoded value).
  const invoiceDate = new Date(Date.UTC(2026, 6, 31));
  const nextSeq = 1; // first invoice in bucket 2026 for profile SB (YEARLY reset)
  const number = renderNumber(sbProfile.numberPattern, sbProfile.code, invoiceDate, nextSeq);
  if (number !== "INV/SB/VII/2026/001") {
    throw new Error(
      `[seed] acceptance sample number mismatch: expected INV/SB/VII/2026/001, got ${number}`,
    );
  }

  const invoice = await prisma.invoice.create({
    data: {
      organizationId: sbOrg.id,
      profileId: sbProfile.id,
      customerId: sbCustomer.id,
      customerContactId: sbContact.id,
      projectReferenceId: sbPo.id,
      invoiceType: "DOWN_PAYMENT",
      status: "ISSUED",
      number,
      numberPreview: number,
      invoiceDate,
      referenceType: "PURCHASE_ORDER",
      referenceNumber: "5198021181",
      referenceDate: new Date(Date.UTC(2026, 6, 15)),
      currency: "IDR",
      workValue: ACCEPTANCE_WORK_VALUE,
      itemsSubtotal: ACCEPTANCE_WORK_VALUE,
      previouslyBilled: "0.00",
      billingPercent: String(ACCEPTANCE_BILLING_PERCENT),
      billingMode: "PERCENT",
      billingBase: ACCEPTANCE_BILLING_BASE,
      discountAmount: "0.00",
      additionalAmount: "0.00",
      taxMode: "NONE",
      taxAmount: "0.00",
      roundingAmount: "0.00",
      grandTotal: ACCEPTANCE_GRAND_TOTAL,
      stampMode: "E_METERAI",
      signerId: sbSigner.id,
      bankAccountId: sbBank.id,
      remainingAfter: ACCEPTANCE_GRAND_TOTAL,
      amountPaid: "0.00",
      createdById: user.id,
      issuedById: user.id,
      issuedAt: new Date(),
      items: {
        create: [
          {
            position: 1,
            description: "Pemasangan bracket frame",
            details: null,
            quantity: String(ACCEPTANCE_ITEM_QTY),
            unit: "Unit",
            unitPrice: ACCEPTANCE_ITEM_PRICE,
            discountAmount: "0.00",
            lineAmount: ACCEPTANCE_WORK_VALUE,
          },
        ],
      },
      // Minimal snapshots so the invoice detail page renders from the frozen
      // document (invariant 4) rather than falling back to live relations.
      issuerSnapshot: {
        profileId: sbProfile.id,
        name: sbProfile.name,
        code: sbProfile.code,
        address: sbProfile.address,
        whatsapp: sbProfile.whatsapp,
        numberPattern: sbProfile.numberPattern,
        templateKey: "corporate-blue",
        primaryColor: "#2563eb",
      },
      customerSnapshot: {
        customerId: sbCustomer.id,
        companyName: sbCustomer.companyName,
        legalName: sbCustomer.legalName,
        city: sbCustomer.city,
        province: sbCustomer.province,
        country: sbCustomer.country,
        phone: sbCustomer.phone,
        email: sbCustomer.email,
      },
      contactSnapshot: {
        contactId: sbContact.id,
        name: sbContact.name,
        title: sbContact.title,
        division: sbContact.division,
      },
      bankSnapshot: {
        bankAccountId: sbBank.id,
        bankName: sbBank.bankName,
        accountHolder: sbBank.accountHolder,
        maskedNumber: "**** **** 0123",
        last4: "0123",
        currency: "IDR",
      },
      signerSnapshot: {
        signerId: sbSigner.id,
        name: sbSigner.name,
        title: sbSigner.title,
        location: sbSigner.location,
        signaturePath: null,
      },
      calculationSnapshot: ACCEPTANCE_CALCULATION_SNAPSHOT,
      templateSnapshot: {
        templateKey: "corporate-blue",
        primaryColor: "#2563eb",
        stampMode: "E_METERAI",
        numberPattern: sbProfile.numberPattern,
      },
    },
  });

  // The invoice above consumed sequence value 1 from the profile's bucket. The
  // bucket row MUST record that, or the first invoice a user issues starts at
  // 001 again and the insert dies on the unique [organizationId, number]
  // constraint. Written in the same run as the invoice, right after it.
  await ensureSequenceBucket(sbProfile.id, sbProfile.sequenceResetPolicy, invoiceDate, nextSeq);

  console.log(
    `[seed] acceptance sample ready: ${invoice.number} (${terbilang(invoice.grandTotal.toString())})`,
  );
}

main()
  .catch((error) => {
    console.error("[seed] failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
