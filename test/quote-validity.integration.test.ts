import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { SaveQuoteDraftRequestDto } from "../src/domain/dtos/request/save-quote-draft-request.dto";
import type { CustomerRepository } from "../src/domain/repositories/customer.repository";
import type { UserRepository } from "../src/domain/repositories/user.repository";
import { SaveQuoteDraftUseCase } from "../src/domain/use-cases/save-quote-draft.use-case";

const url = process.env.QUOTE_DRAFT_TEST_DATABASE_URL;

test("persist exact expiry, preserve it across edits and revisions, and block expired generation", { skip: !url }, async () => {
  const target = new URL(url!);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.pathname, "/quote_draft_test");
  process.env.DATABASE_URL = url;
  const { prisma } = await import("../src/infrastructure/database/prisma-client");
  const { PrismaQuoteDatasource } = await import("../src/infrastructure/datasources/prisma-quote.datasource");
  const { QuoteRepositoryImpl } = await import("../src/infrastructure/repositories/quote.repository-impl");
  const key = randomUUID().slice(0, 8);
  try {
    const branch = await prisma.branch.create({ data: { code: key, name: "Validity regression" } });
    const seller = await prisma.user.create({ data: { username: key, email: `${key}@example.invalid`,
      firstName: "Seller", lastName: "Regression", passwordHash: "unused", branchId: branch.id, role: "SELLER" } });
    const customer = await prisma.customer.create({ data: { firstName: "Customer", lastName: "Regression", displayName: key, whatsapp: key } });
    const product = await prisma.product.create({ data: { description: "Local product", unit: "PZ", branchId: branch.id } });
    const datasource = new PrismaQuoteDatasource();
    const scope = { role: seller.role, userId: seller.id, branchId: branch.id };
    const useCase = new SaveQuoteDraftUseCase(new QuoteRepositoryImpl(datasource), {
      findById: async () => ({ ...customer, contacts: [] }),
    } as unknown as CustomerRepository, {} as UserRepository, false);
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const item = { clientItemId: "line-1", productId: product.id, unit: "PZ", qty: 1, cost: 0,
      costCurrency: "MXN", unitPrice: 100, customerDescription: "Tubo", deliveryTime: "Inmediato" };
    const body = { customerId: customer.id, action: "SAVE_DRAFT", currency: "MXN", exchangeRate: 18,
      exchangeRateDate: "2025-01-01", taxRate: 0.16, paymentTerms: "CONTADO", validUntil: today,
      commercialConditions: "Precios más IVA", sourceChannel: "EMAIL", items: [item] };
    const save = async (request: unknown, clientDraftId = `expiry-${key}`) => {
      const [error, dto] = SaveQuoteDraftRequestDto.create(request);
      assert.equal(error, undefined);
      return (await useCase.execute(clientDraftId, dto!, seller)).toJSON();
    };
    const first = await save(body);
    const load = async (id = first.id) => prisma.quote.findUniqueOrThrow({ where: { id } });
    assert.equal((await load()).validUntil.toISOString().slice(0, 10), today);
    assert.equal((await load()).validityDays, 0);
    await save({ ...body, quoteId: first.id, exchangeRateDate: "2025-02-02", exchangeRate: 19 });
    assert.equal((await load()).validUntil.toISOString().slice(0, 10), today);
    await datasource.updateById({ id: first.id, scope, data: { updatedByUserId: seller.id, exchangeRateDate: new Date("2025-03-03") } });
    assert.equal((await load()).validUntil.toISOString().slice(0, 10), today);

    await prisma.quote.update({ where: { id: first.id }, data: { status: "QUOTED", validUntil: new Date("2025-02-01"), validityDays: 30 } });
    const revised = await datasource.createRevision({ sourceQuoteId: first.id, reason: "PRICE_CHANGE", comment: null, actorUserId: seller.id, scope });
    assert.equal((await load(revised.id)).validUntil.toISOString().slice(0, 10), "2025-02-01");
    const revisionBody = { ...body, quoteId: revised.id, validUntil: "2025-02-01" };
    const revisionKey = `expiry-revision-${key}`;
    await save(revisionBody, revisionKey);
    await assert.rejects(save({ ...revisionBody, action: "SUBMIT_FOR_APPROVAL" }, revisionKey), /vencida/);
    const published = await save({ ...revisionBody, validUntil: today, action: "SUBMIT_FOR_APPROVAL" }, revisionKey);
    assert.equal(published.status, "QUOTED");
    assert.equal((await load(revised.id)).validUntil.toISOString().slice(0, 10), today);
    assert.equal((await load()).validUntil.toISOString().slice(0, 10), "2025-02-01");

    const imported = await save({ ...body, captureMethod: "EXCEL_IMPORT", originalQuoteDate: "2025-05-10",
      validUntil: "2025-05-20", items: [{ ...item, productId: null }] }, `expiry-excel-${key}`);
    assert.equal((await load(imported.id)).validUntil.toISOString().slice(0, 10), "2025-05-20");
    assert.equal((await load(imported.id)).validityDays, 10);
  } finally {
    await prisma.$disconnect();
  }
});
