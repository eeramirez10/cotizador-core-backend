import assert from "node:assert/strict";
import test from "node:test";
import { CreateQuoteRequestDto } from "../src/domain/dtos/request/create-quote-request.dto";
import { SaveQuoteDraftRequestDto } from "../src/domain/dtos/request/save-quote-draft-request.dto";
import { UpdateQuoteRequestDto } from "../src/domain/dtos/request/update-quote-request.dto";
import { QuoteValidityError, resolveQuoteValidity } from "../src/domain/utils/quote-validity";

const date = (value: string) => new Date(`${value}T00:00:00.000Z`);
const now = new Date("2026-11-28T01:00:00.000Z"); // November 27 in Mexico City.
const input = { captureMethod: "SYSTEM", originalQuoteDate: null, exchangeRateDate: date("2026-11-05") };
const body = { customerId: "customer", currency: "MXN", exchangeRate: 18, exchangeRateDate: "2026-11-05", taxRate: 0.16, paymentTerms: "CONTADO" };

test("quote create, draft and patch accept an exact validUntil and reject impossible dates", () => {
  assert.deepEqual(CreateQuoteRequestDto.create({ ...body, validUntil: "2026-11-27" })[1]?.validUntil, date("2026-11-27"));
  const [error, draft] = SaveQuoteDraftRequestDto.create({ ...body, action: "SAVE_DRAFT", items: [], validUntil: "2026-11-27" });
  assert.equal(error, undefined);
  assert.equal(draft?.quote.validityDays, undefined);
  assert.deepEqual(draft?.quote.validUntil, date("2026-11-27"));
  assert.deepEqual(UpdateQuoteRequestDto.create({ validUntil: "2026-11-27" })[1]?.validUntil, date("2026-11-27"));
  for (const value of [null, "", "2026-02-29", "2026-04-31", "2026-11-27T00:00:00Z"]) {
    assert.match(CreateQuoteRequestDto.create({ ...body, validUntil: value, validityDays: 10 })[0]!, /fecha de vigencia/);
    assert.match(UpdateQuoteRequestDto.create({ validUntil: value })[0]!, /fecha de vigencia/);
  }
  assert.match(CreateQuoteRequestDto.create(body)[0]!, /fecha de vigencia/);
  assert.match(CreateQuoteRequestDto.create({ ...body, captureMethod: "EXCEL_IMPORT", originalQuoteDate: "2026-02-30", validUntil: "2026-03-10" })[0]!, /originalQuoteDate/);
});

test("system quotes allow today and day 180 in Mexico City, independently of FX", () => {
  for (const [value, days] of [["2026-11-27", 0], ["2027-05-26", 180]] as const) {
    assert.deepEqual(resolveQuoteValidity({ ...input, validUntil: date(value) }, { now, submitting: true }), {
      validUntil: date(value), validityDays: days,
    });
  }
  for (const value of ["2026-11-26", "2027-05-27"]) {
    assert.throws(() => resolveQuoteValidity({ ...input, validUntil: date(value) }, { now }), QuoteValidityError);
  }
});

test("saved dates survive unrelated edits; expired drafts can save but not submit", () => {
  const dateBefore = date("2026-11-25");
  const existing = { ...input, validUntil: dateBefore, validityDays: 10 };
  const req = { ...input, validUntil: dateBefore, exchangeRateDate: date("2026-11-27") };
  for (const data of [req, { ...req, validUntil: undefined }, { ...req, validUntil: undefined, validityDays: 10 }]) {
    assert.deepEqual(resolveQuoteValidity(data, { existing, now }), { validUntil: dateBefore, validityDays: 10 });
    assert.throws(() => resolveQuoteValidity(data, { existing, now, submitting: true }), /vencida/);
  }
  assert.equal(resolveQuoteValidity({ ...req, validUntil: date("2026-11-27") }, { existing, now, submitting: true }).validityDays, 0);
});

test("historical Excel uses the original date and accepts past dates within its own range", () => {
  const excel = { ...input, captureMethod: "EXCEL_IMPORT", originalQuoteDate: date("2025-12-20"), validUntil: date("2025-12-26") };
  assert.equal(resolveQuoteValidity(excel, { now, submitting: true }).validityDays, 6);
  assert.throws(() => resolveQuoteValidity({ ...excel, validUntil: date("2025-12-19") }, { now }), /fecha original/);
  assert.throws(() => resolveQuoteValidity({ ...excel, validUntil: date("2026-06-19") }, { now }), /180 días/);
  const existing = { ...excel, validityDays: 6 };
  assert.throws(() => resolveQuoteValidity({ ...excel, originalQuoteDate: date("2025-12-27") }, { existing, now }), /fecha original/);
});

test("legacy clients can still send duration-only requests", () => {
  const [, dto] = CreateQuoteRequestDto.create({ ...body, validityDays: "10" });
  assert.equal(dto?.validityDays, 10);
  assert.equal(dto?.validUntil, undefined);
  assert.deepEqual(resolveQuoteValidity({ ...input, validityDays: dto?.validityDays }, { now }), {
    validUntil: date("2026-11-15"), validityDays: 10,
  });
});
