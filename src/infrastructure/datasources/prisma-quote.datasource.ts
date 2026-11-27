import { assertQuoteNotExpired, resolveQuoteValidity } from "../../domain/utils/quote-validity";
import { QuoteItemTextValidationError, validateQuoteItemTextFields } from "../../domain/utils/quote-item-text-fields";
import { assertVerifiedLocalQuoteLinks } from "./local-product-erp-links";
import {
  AddQuoteItemDatasourceParams,
  ChangeQuoteStatusDatasourceParams,
  CreateQuoteDatasourceParams,
  CreateQuoteRevisionDatasourceParams,
  ArchiveQuoteDatasourceParams,
  RestoreQuoteDatasourceParams,
  DeleteQuoteDatasourceParams,
  FindQuoteByIdDatasourceParams,
  FindQuoteSummariesDatasourceResult,
  FindQuotesDatasourceParams,
  FindQuotesDatasourceResult,
  MarkQuoteOrderGeneratedDatasourceParams,
  QuoteAccessScope,
  QuoteDatasource,
  RecordQuoteDeliveryAttemptDatasourceParams,
  ReorderQuotedItemsDatasourceParams,
  RegisterErpQuoteDatasourceParams,
  RegisterErpOrderDatasourceParams,
  RemoveQuoteItemDatasourceParams,
  SaveQuoteDraftDatasourceParams,
  SaveQuoteDraftDatasourceResult,
  UpdateQuoteByIdDatasourceParams,
  UpdateQuoteDeliveryAttemptStatusDatasourceParams,
  UpdateQuoteItemDatasourceParams,
  UpdateQuoteProcurementReferenceDatasourceParams,
  ReviewQuoteSalePricesDatasourceParams,
} from "../../domain/datasources/quote.datasource";
import { QuoteEntity, QuoteListSummaryEntity } from "../../domain/entities/quote.entity";
import { Prisma } from "../database/generated/client";
import { prisma } from "../database/prisma-client";
import { QuoteMapper } from "../mappers/quote.mapper";
import { assertSameQuoteItemIds, assignQuoteItemPositions } from "./quote-item-positions";
import { hasPendingPurchasingPrices } from "../../domain/use-cases/purchase-price-inquiry-rule";
import { getQuoteItemEffectiveCostAudit, getQuoteItemEffectiveUnitCost } from "../../domain/use-cases/quote-item-fulfillment.helper";

const quoteInclude = {
  branch: {
    select: {
      id: true,
      code: true,
      name: true,
      street: true,
      exteriorNumber: true,
      interiorNumber: true,
      neighborhood: true,
      city: true,
      municipality: true,
      state: true,
      postalCode: true,
      country: true,
      email: true,
      phone: true,
      secondaryPhone: true,
    },
  },
  customer: {
    select: {
      id: true,
      displayName: true,
      legalName: true,
      email: true,
      phone: true,
      whatsapp: true,
    },
  },
  customerContact: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      mobile: true,
    },
  },
  createdByUser: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      branchId: true,
      branch: {
        select: {
          code: true,
          name: true,
        },
      },
    },
  },
  updatedByUser: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      branchId: true,
      branch: {
        select: {
          code: true,
          name: true,
        },
      },
    },
  },
  rejectedByUser: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      branchId: true,
      branch: { select: { code: true, name: true } },
    },
  },
  cancelledByUser: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      branchId: true,
      branch: { select: { code: true, name: true } },
    },
  },
  archivedByUser: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      branchId: true,
      branch: { select: { code: true, name: true } },
    },
  },
  erpQuoteRegisteredByUser: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      branchId: true,
      branch: { select: { code: true, name: true } },
    },
  },
  erpOrderRegisteredByUser: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      branchId: true,
      branch: { select: { code: true, name: true } },
    },
  },
  items: {
    orderBy: {
      position: "asc",
    },
    include: {
      product: {
        select: {
          id: true,
          source: true,
          code: true,
          ean: true,
          description: true,
          unit: true,
          currency: true,
        },
      },
      customerDescriptionEditedByUser: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
        },
      },
      effectiveCostEvaluatedByUser: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
        },
      },
    },
  },
  events: {
    orderBy: {
      createdAt: "desc",
    },
    include: {
      actorUser: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
        },
      },
    },
  },
  nextVersions: {
    orderBy: { revisionNumber: "desc" },
    take: 1,
    select: {
      id: true,
      quoteNumber: true,
      status: true,
      revisionNumber: true,
    },
  },
} satisfies Prisma.QuoteInclude;

const quoteListSummarySelect = {
  id: true,
  quoteNumber: true,
  erpQuoteNumber: true,
  erpOrderNumber: true,
  status: true,
  captureMethod: true,
  originalQuoteDate: true,
  currency: true,
  taxRate: true,
  revisionNumber: true,
  providedByNameSnapshot: true,
  rootQuoteId: true,
  createdAt: true,
  updatedAt: true,
  branch: {
    select: {
      id: true,
      name: true,
    },
  },
  customer: {
    select: {
      id: true,
      displayName: true,
      legalName: true,
      email: true,
      phone: true,
      whatsapp: true,
    },
  },
  createdByUser: {
    select: {
      firstName: true,
      lastName: true,
    },
  },
} satisfies Prisma.QuoteSelect;

type QuoteListSummaryRow = Prisma.QuoteGetPayload<{ select: typeof quoteListSummarySelect }>;

const toQuoteListSummary = (row: QuoteListSummaryRow): QuoteListSummaryEntity => ({
  id: row.id,
  quoteNumber: row.quoteNumber,
  erpQuoteNumber: row.erpQuoteNumber,
  erpOrderNumber: row.erpOrderNumber,
  status: row.status,
  captureMethod: row.captureMethod,
  originalQuoteDate: row.originalQuoteDate,
  currency: row.currency,
  taxRate: Number(row.taxRate),
  revisionNumber: row.revisionNumber,
  providedByNameSnapshot: row.providedByNameSnapshot,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  branch: row.branch,
  customer: row.customer,
  createdByUser: row.createdByUser,
});

const round4 = (value: number): number => Number(value.toFixed(4));
const shouldMoveBackToQuoted = (status: string): boolean => status === "APPROVED" || status === "REJECTED";

type DbClient = Prisma.TransactionClient | typeof prisma;

export class PrismaQuoteDatasource implements QuoteDatasource {
  async findPaginated(params: FindQuotesDatasourceParams): Promise<FindQuotesDatasourceResult> {
    const skip = (params.page - 1) * params.pageSize;
    const where: Prisma.QuoteWhereInput = {
      AND: [
        this.buildFindWhere(params),
        { nextVersions: { none: {} } },
      ],
    };

    const [total, rows] = await Promise.all([
      prisma.quote.count({ where }),
      prisma.quote.findMany({
        where,
        include: quoteInclude,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        skip,
        take: params.pageSize,
      }),
    ]);

    const currentIds = rows.map((row) => row.id);
    const rootIds = rows.map((row) => row.rootQuoteId ?? row.id);
    const relatedRows = rootIds.length > 0
      ? await prisma.quote.findMany({
          where: {
            AND: [
              this.buildScopeWhere(params.scope),
              {
                OR: [
                  { id: { in: rootIds } },
                  { rootQuoteId: { in: rootIds } },
                ],
              },
              { id: { notIn: currentIds } },
            ],
          },
          include: quoteInclude,
          orderBy: [{ revisionNumber: "desc" }, { createdAt: "desc" }],
        })
      : [];

    const relatedByRootId = new Map<string, QuoteEntity[]>();
    for (const row of relatedRows) {
      const rootId = row.rootQuoteId ?? row.id;
      const versions = relatedByRootId.get(rootId) ?? [];
      versions.push(QuoteMapper.toEntity(row));
      relatedByRootId.set(rootId, versions);
    }

    return {
      items: rows.map((row) => ({
        current: QuoteMapper.toEntity(row),
        relatedVersions: relatedByRootId.get(row.rootQuoteId ?? row.id) ?? [],
      })),
      total,
    };
  }

  async findPaginatedSummaries(
    params: FindQuotesDatasourceParams
  ): Promise<FindQuoteSummariesDatasourceResult> {
    const skip = (params.page - 1) * params.pageSize;
    const where: Prisma.QuoteWhereInput = {
      AND: [
        this.buildFindWhere(params),
        { nextVersions: { none: {} } },
      ],
    };

    const [total, rows] = await Promise.all([
      prisma.quote.count({ where }),
      prisma.quote.findMany({
        where,
        select: quoteListSummarySelect,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        skip,
        take: params.pageSize,
      }),
    ]);

    const currentIds = rows.map((row) => row.id);
    const rootIds = rows.map((row) => row.rootQuoteId ?? row.id);
    const relatedRows = rootIds.length > 0
      ? await prisma.quote.findMany({
          where: {
            AND: [
              this.buildScopeWhere(params.scope),
              {
                OR: [
                  { id: { in: rootIds } },
                  { rootQuoteId: { in: rootIds } },
                ],
              },
              { id: { notIn: currentIds } },
            ],
          },
          select: quoteListSummarySelect,
          orderBy: [{ revisionNumber: "desc" }, { createdAt: "desc" }],
        })
      : [];

    const relatedByRootId = new Map<string, QuoteListSummaryEntity[]>();
    for (const row of relatedRows) {
      const rootId = row.rootQuoteId ?? row.id;
      const versions = relatedByRootId.get(rootId) ?? [];
      versions.push(toQuoteListSummary(row));
      relatedByRootId.set(rootId, versions);
    }

    return {
      items: rows.map((row) => ({
        current: toQuoteListSummary(row),
        relatedVersions: relatedByRootId.get(row.rootQuoteId ?? row.id) ?? [],
      })),
      total,
    };
  }

  async findById(params: FindQuoteByIdDatasourceParams): Promise<QuoteEntity | null> {
    return this.findByIdWithClient(params.id, params.scope, prisma);
  }

  async createDraft(params: CreateQuoteDatasourceParams): Promise<QuoteEntity> {
    const validity = resolveQuoteValidity(params);
    const quote = await prisma.$transaction(async (tx) => {
      if (params.whatsappLeadId) {
        const lead = await tx.whatsAppLead.findFirst({
          where: {
            id: params.whatsappLeadId,
            status: "CONVERTED",
            customerId: params.customerId,
            assignedSellerId: params.createdByUserId,
          },
          select: { id: true },
        });
        if (!lead) throw new Error("WhatsApp lead is not converted for the selected customer or seller.");
      }

      const created = await tx.quote.create({
        data: {
          quoteNumber: params.quoteNumber,
          status: "DRAFT",
          origin: params.origin,
          captureMethod: params.captureMethod,
          originalQuoteDate: params.originalQuoteDate,
          sourceChannel: params.sourceChannel,
          whatsappLeadId: params.whatsappLeadId,
          currency: params.currency,
          exchangeRate: params.exchangeRate,
          exchangeRateDate: params.exchangeRateDate,
          taxRate: params.taxRate,
          subtotal: 0,
          tax: 0,
          total: 0,
          deliveryPlace: params.deliveryPlace,
          paymentTerms: params.paymentTerms,
          customerReference: params.customerReference,
          commercialConditions: params.commercialConditions ?? null,
          ...validity,
          branchId: params.branchId,
          customerId: params.customerId,
          customerContactId: params.customerContactId,
          createdByUserId: params.createdByUserId,
          updatedByUserId: params.updatedByUserId,
          providedByUserId: params.providedByUserId,
          providedByNameSnapshot: params.providedByNameSnapshot,
          providedByBranchNameSnapshot: params.providedByBranchNameSnapshot,
          providedAt: params.providedAt,
          providedByAssignedByUserId: params.providedByAssignedByUserId,
          notes: params.notes,
        },
      });

      if (params.whatsappLeadId) {
        await tx.whatsAppQuoteRequest.updateMany({
          where: {
            leadId: params.whatsappLeadId,
            status: { in: ["COLLECTING", "READY", "ASSIGNED"] },
          },
          data: {
            customerId: params.customerId,
            quoteId: created.id,
            status: "CONVERTED",
            closedAt: new Date(),
          },
        });
        await tx.whatsAppLead.update({
          where: { id: params.whatsappLeadId },
          data: { requestSummary: null },
        });
      }

      await tx.quoteEvent.create({
        data: {
          quoteId: created.id,
          status: "DRAFT",
          note: params.providedByNameSnapshot
            ? `Quote created. Provided by ${params.providedByNameSnapshot}.`
            : "Quote created",
          actorUserId: params.createdByUserId,
        },
      });

      const detail = await this.findByIdWithClient(
        created.id,
        {
          role: "ADMIN",
          userId: params.createdByUserId,
          branchId: params.branchId,
        },
        tx
      );

      if (!detail) throw new Error("Quote created but not found.");
      return detail;
    });

    return quote;
  }

  async saveDraft(params: SaveQuoteDraftDatasourceParams): Promise<SaveQuoteDraftDatasourceResult> {
    for (const [index, item] of params.items.entries()) {
      const error = validateQuoteItemTextFields(item);
      if (error) throw new QuoteItemTextValidationError(`Partida ${index + 1}: ${error}`);
    }
    const execute = async (): Promise<SaveQuoteDraftDatasourceResult> => prisma.$transaction(async (tx) => {
      const existing = params.quoteId
        ? await tx.quote.findFirst({
            where: { id: params.quoteId, ...this.buildScopeWhere(params.scope) },
            select: {
              id: true,
              quoteNumber: true,
              clientDraftId: true,
              status: true,
              archivedAt: true,
              providedByUserId: true,
              validUntil: true,
              validityDays: true,
              captureMethod: true,
              originalQuoteDate: true,
              branchId: true,
            },
          })
        : await tx.quote.findUnique({
            where: {
              createdByUserId_clientDraftId: {
                createdByUserId: params.data.createdByUserId,
                clientDraftId: params.clientDraftId,
              },
            },
            select: {
              id: true,
              quoteNumber: true,
              clientDraftId: true,
              status: true,
              archivedAt: true,
              providedByUserId: true,
              validUntil: true,
              validityDays: true,
              captureMethod: true,
              originalQuoteDate: true,
              branchId: true,
            },
          });

      if (params.quoteId && !existing) throw new Error("Quote not found.");
      if (existing) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${existing.id}))`;
      if (existing?.archivedAt) throw new Error("Archived quotes are read-only.");
      if (existing?.clientDraftId && existing.clientDraftId !== params.clientDraftId) {
        throw new Error("Quote belongs to a different client draft.");
      }

      if (existing?.status === params.submissionStatus && params.action === "SUBMIT_FOR_APPROVAL") {
        return {
          id: existing.id,
          quoteNumber: existing.quoteNumber,
          clientDraftId: existing.clientDraftId ?? params.clientDraftId,
          status: existing.status,
        };
      }
      if (existing && !["DRAFT", "PENDING", "CHANGES_REQUESTED"].includes(existing.status)) {
        throw new Error("Quote cannot be edited in current status.");
      }
      if (existing && params.action === "SUBMIT_FOR_APPROVAL") {
        if (await tx.quoteItem.count({ where: { quoteId: existing.id, salePriceReviewRequired: true } })) {
          throw new Error("Revisa y confirma los precios de venta de las partidas actualizadas por Compras antes de generar la cotización.");
        }
        const requisitions = await tx.purchaseRequisition.findMany({
          where: { quoteId: existing.id, status: { not: "DRAFT" } },
          select: {
            status: true,
            items: {
              select: {
                qty: true, status: true,
                offers: { where: { isSelected: true, isActive: true }, select: { isSelected: true, awardedQty: true } },
              },
            },
          },
        });
        if (hasPendingPurchasingPrices(requisitions.map((requisition) => ({
          status: requisition.status,
          items: requisition.items.map((item) => ({
            qty: Number(item.qty),
            status: item.status,
            offers: item.offers.map((offer) => ({
              isSelected: offer.isSelected,
              awardedQty: offer.awardedQty === null ? null : Number(offer.awardedQty),
            })),
          })),
        })))) {
          throw new Error("Compras aún tiene partidas pendientes de cotizar. Espera sus precios antes de enviar la cotización a aprobación.");
        }
      }
      if (params.reorderItems && (
        params.action !== "SAVE_DRAFT"
        || params.data.captureMethod === "EXCEL_IMPORT"
        || (existing && existing.status !== "DRAFT")
      )) {
        throw new Error("Items can only be reordered in a manual draft quote.");
      }

      if (params.data.whatsappLeadId) {
        const lead = await tx.whatsAppLead.findFirst({
          where: {
            id: params.data.whatsappLeadId,
            status: "CONVERTED",
            customerId: params.data.customerId,
            ...(params.scope.role === "ADMIN"
              ? {}
              : params.scope.role === "MANAGER"
                ? { assignedBranchId: params.scope.branchId }
                : { assignedSellerId: params.scope.userId }),
          },
          select: { id: true },
        });
        if (!lead) throw new Error("WhatsApp lead is not converted for the selected customer or seller.");
      }

      const subtotal = round4(params.items.reduce((sum, item) => sum + item.subtotal, 0));
      const tax = round4(subtotal * params.data.taxRate);
      const total = round4(subtotal + tax);
      const validity = resolveQuoteValidity(params.data, { existing, submitting: params.action === "SUBMIT_FOR_APPROVAL" });
      const wasCreated = !existing;

      const quote = existing ?? await tx.quote.create({
        data: {
          quoteNumber: params.quoteNumber,
          clientDraftId: params.clientDraftId,
          status: "DRAFT",
          origin: params.data.origin,
          captureMethod: params.data.captureMethod,
          originalQuoteDate: params.data.originalQuoteDate,
          sourceChannel: params.data.sourceChannel,
          whatsappLeadId: params.data.whatsappLeadId,
          currency: params.data.currency,
          exchangeRate: params.data.exchangeRate,
          exchangeRateDate: params.data.exchangeRateDate,
          taxRate: params.data.taxRate,
          subtotal: 0,
          tax: 0,
          total: 0,
          deliveryPlace: params.data.deliveryPlace,
          paymentTerms: params.data.paymentTerms,
          customerReference: params.data.customerReference,
          commercialConditions: params.data.commercialConditions ?? null,
          ...validity,
          branchId: params.data.branchId,
          customerId: params.data.customerId,
          customerContactId: params.data.customerContactId,
          createdByUserId: params.data.createdByUserId,
          updatedByUserId: params.data.updatedByUserId,
          providedByUserId: params.data.providedByUserId,
          providedByNameSnapshot: params.data.providedByNameSnapshot,
          providedByBranchNameSnapshot: params.data.providedByBranchNameSnapshot,
          providedAt: params.data.providedAt,
          providedByAssignedByUserId: params.data.providedByAssignedByUserId,
          notes: params.data.notes,
        },
        select: {
          id: true,
          quoteNumber: true,
          clientDraftId: true,
          status: true,
          archivedAt: true,
          providedByUserId: true,
          branchId: true,
        },
      });

      if (params.data.whatsappLeadId) {
        await tx.whatsAppQuoteRequest.updateMany({
          where: {
            leadId: params.data.whatsappLeadId,
            status: { in: ["COLLECTING", "READY", "ASSIGNED"] },
          },
          data: {
            customerId: params.data.customerId,
            quoteId: quote.id,
            status: "CONVERTED",
            closedAt: new Date(),
          },
        });
        await tx.whatsAppLead.update({
          where: { id: params.data.whatsappLeadId },
          data: { requestSummary: null },
        });
      }

      if (wasCreated) {
        await tx.quoteEvent.create({
          data: {
            quoteId: quote.id,
            status: "DRAFT",
            note: params.data.providedByNameSnapshot
              ? `Quote created. Provided by ${params.data.providedByNameSnapshot}.`
              : "Quote created",
            actorUserId: params.data.createdByUserId,
          },
        });
      }

      const existingItems = await tx.quoteItem.findMany({
        where: { quoteId: quote.id },
        select: {
          id: true, clientItemId: true, position: true, qty: true, unit: true,
          productId: true, externalProductCode: true, customerDescription: true,
          sellerQuotedUnitCost: true, sellerCostSource: true, sellerQuotedCurrency: true,
          sellerQuotedExchangeRate: true,
          salePriceReviewRequired: true,
          purchaseSuggestedUnitPrice: true,
          purchaseRequisitionItem: { select: { id: true } },
        },
      });
      const positionedItems = assignQuoteItemPositions(existingItems, params.items, params.reorderItems);
      await assertVerifiedLocalQuoteLinks(tx, quote.branchId, positionedItems);
      if (existingItems.some((item) => item.purchaseRequisitionItem)) {
        const incomingByClientId = new Map(positionedItems.map((item) => [item.clientItemId, item]));
        for (const current of existingItems.filter((item) => item.purchaseRequisitionItem)) {
          const incoming = current.clientItemId ? incomingByClientId.get(current.clientItemId) : undefined;
          if (!incoming || Number(current.qty) !== incoming.qty || current.unit !== incoming.unit
            || current.productId !== incoming.productId
            || current.externalProductCode !== incoming.externalProductCode
            || current.customerDescription !== incoming.customerDescription) {
            throw new Error("Una partida solicitada a Compras cambió de material o cantidad. Revisa la solicitud antes de modificarla.");
          }
        }
        const oldByClientId = new Map(existingItems.map((item) => [item.clientItemId, item]));
        const nextIds = new Set(positionedItems.map((item) => item.clientItemId));
        const keptIds = existingItems.filter((item) => item.clientItemId && nextIds.has(item.clientItemId)).map((item) => item.id);
        await tx.quoteItem.deleteMany({ where: { quoteId: quote.id, id: { notIn: keptIds } } });
        const temporaryBase = Math.max(0, ...existingItems.map((item) => item.position), ...positionedItems.map((item) => item.position));
        for (const [index, current] of existingItems.entries()) {
          if (nextIds.has(current.clientItemId || "")) {
            await tx.quoteItem.update({ where: { id: current.id }, data: { position: temporaryBase + index + 1 } });
          }
        }
        for (const item of positionedItems) {
          const current = oldByClientId.get(item.clientItemId);
          if (!current) {
            await tx.quoteItem.create({ data: { quoteId: quote.id, ...item } });
          } else {
            const protectedCost = current.purchaseRequisitionItem
              ? {
                  sellerQuotedUnitCost: current.sellerQuotedUnitCost,
                  sellerCostSource: current.sellerCostSource,
                  sellerQuotedCurrency: current.sellerQuotedCurrency,
                  sellerQuotedExchangeRate: current.sellerQuotedExchangeRate,
                }
              : {};
            await tx.quoteItem.update({ where: { id: current.id }, data: { ...item, ...protectedCost,
              salePriceReviewRequired: current.salePriceReviewRequired,
              purchaseSuggestedUnitPrice: current.purchaseSuggestedUnitPrice } });
          }
        }
      } else {
        await tx.quoteItem.deleteMany({ where: { quoteId: quote.id } });
        if (params.items.length > 0) {
          await tx.quoteItem.createMany({
            data: positionedItems.map((item) => ({ quoteId: quote.id, ...item })),
          });
        }
      }

      const targetStatus = params.action === "SUBMIT_FOR_APPROVAL" ? params.submissionStatus : quote.status;
      await tx.quote.update({
        where: { id: quote.id },
        data: {
          clientDraftId: params.clientDraftId,
          status: targetStatus,
          origin: wasCreated ? params.data.origin : undefined,
          captureMethod: params.data.captureMethod,
          originalQuoteDate: params.data.originalQuoteDate,
          sourceChannel: params.data.sourceChannel,
          whatsappLeadId: params.data.whatsappLeadId ?? undefined,
          currency: params.data.currency,
          exchangeRate: params.data.exchangeRate,
          exchangeRateDate: params.data.exchangeRateDate,
          taxRate: params.data.taxRate,
          subtotal,
          tax,
          total,
          deliveryPlace: params.data.deliveryPlace,
          paymentTerms: params.data.paymentTerms,
          customerReference: params.data.customerReference,
          commercialConditions: params.data.commercialConditions ?? null,
          ...validity,
          customerId: params.data.customerId,
          customerContactId: params.data.customerContactId,
          updatedByUserId: params.data.updatedByUserId,
          providedByUserId: params.data.providedByUserId,
          providedByNameSnapshot: params.data.providedByNameSnapshot,
          providedByBranchNameSnapshot: params.data.providedByBranchNameSnapshot,
          providedAt: params.data.providedAt,
          providedByAssignedByUserId: params.data.providedByAssignedByUserId,
          notes: params.data.notes,
        },
      });

      const currentClientItemIds = params.items.map((item) => item.clientItemId);
      await tx.quoteAttachment.deleteMany({
        where: {
          clientDraftId: params.clientDraftId,
          quoteId: null,
          category: "SELLER_SUPPLIER_QUOTE",
          clientItemId: { notIn: currentClientItemIds },
          fileAsset: { uploadedByUserId: params.data.createdByUserId },
        },
      });
      await tx.quoteAttachment.updateMany({
        where: {
          clientDraftId: params.clientDraftId,
          quoteId: null,
          OR: [
            { category: "SOURCE_DOCUMENT" },
            { category: "SELLER_SUPPLIER_QUOTE", clientItemId: { in: currentClientItemIds } },
          ],
          fileAsset: {
            uploadedByUserId: params.data.createdByUserId,
            status: "READY",
          },
        },
        data: { quoteId: quote.id },
      });

      if (!wasCreated && quote.providedByUserId !== params.data.providedByUserId) {
        await tx.quoteEvent.create({
          data: {
            quoteId: quote.id,
            status: quote.status,
            note: params.data.providedByNameSnapshot
              ? `Provided by assigned to ${params.data.providedByNameSnapshot}.`
              : "Provided by attribution removed.",
            actorUserId: params.data.updatedByUserId,
          },
        });
      }

      if (params.action === "SUBMIT_FOR_APPROVAL" && quote.status !== params.submissionStatus) {
        const belowEffectiveCostCount = params.items.filter((item) => item.isBelowEffectiveCost).length;
        const effectiveCostNote = belowEffectiveCostCount > 0
          ? ` Contains ${belowEffectiveCostCount} item(s) below effective cost.`
          : "";
        await tx.quoteEvent.create({
          data: {
            quoteId: quote.id,
            status: params.submissionStatus,
            note: params.submissionStatus === "QUOTED"
              ? `Quote generated. Internal approval bypassed by system configuration.${effectiveCostNote}`
              : `Quote submitted for internal approval.${effectiveCostNote}`,
            actorUserId: params.data.updatedByUserId,
          },
        });
      }

      return {
        id: quote.id,
        quoteNumber: quote.quoteNumber,
        clientDraftId: params.clientDraftId,
        status: targetStatus,
      };
    }, { maxWait: 5_000, timeout: 15_000 });

    try {
      return await execute();
    } catch (error) {
      // A concurrent retry can race the first insert; the unique draft key makes the retry safe.
      if ((error as { code?: string }).code === "P2002" && !params.quoteId) return execute();
      throw error;
    }
  }

  async reorderQuotedItems(params: ReorderQuotedItemsDatasourceParams): Promise<QuoteEntity | null> {
    return prisma.$transaction(async (tx) => {
      // Serialize concurrent reorder requests for the same quote.
      await tx.$queryRaw`SELECT id FROM quotes WHERE id = ${params.id}::uuid FOR UPDATE`;
      const quote = await tx.quote.findFirst({
        where: { id: params.id, ...this.buildScopeWhere(params.scope) },
        select: {
          id: true,
          status: true,
          captureMethod: true,
          archivedAt: true,
          firstSentAt: true,
          deliveryStatus: true,
          supersededByQuoteId: true,
        },
      });
      if (!quote) return null;
      if (quote.status !== "QUOTED" || quote.captureMethod === "EXCEL_IMPORT" || quote.archivedAt || quote.supersededByQuoteId) {
        throw new Error("Only an active manual QUOTED quote can be reordered.");
      }
      if (quote.firstSentAt || quote.deliveryStatus !== "NOT_SENT"
        || await tx.quoteDeliveryAttempt.count({ where: { quoteId: quote.id } }) > 0) {
        throw new Error("Quote items cannot be reordered after a delivery attempt.");
      }
      const revision = await tx.quote.findFirst({
        where: { previousVersionId: quote.id, status: { in: ["DRAFT", "PENDING", "PENDING_APPROVAL", "CHANGES_REQUESTED"] } },
        select: { id: true },
      });
      if (revision) throw new Error("Quote items cannot be reordered while a revision is in progress.");

      const current = await tx.quoteItem.findMany({
        where: { quoteId: quote.id },
        select: { id: true, position: true },
        orderBy: [{ position: "asc" }, { id: "asc" }],
      });
      assertSameQuoteItemIds(current.map((item) => item.id), params.itemIds);
      if (current.some((item, index) => item.id !== params.itemIds[index])) {
        const nextFree = Math.max(0, ...current.map((item) => item.position)) + 1;
        for (const [index, id] of params.itemIds.entries()) {
          await tx.quoteItem.update({ where: { id }, data: { position: nextFree + index } });
        }
        for (const [index, id] of params.itemIds.entries()) {
          await tx.quoteItem.update({ where: { id }, data: { position: index + 1 } });
        }
        await tx.quote.update({ where: { id: quote.id }, data: { updatedByUserId: params.actorUserId } });
        await tx.quoteEvent.create({
          data: { quoteId: quote.id, status: "QUOTED", note: "Quote items reordered before delivery.", actorUserId: params.actorUserId },
        });
      }
      return this.findByIdWithClient(quote.id, params.scope, tx);
    }, { maxWait: 5_000, timeout: 30_000 });
  }

  async createRevision(params: CreateQuoteRevisionDatasourceParams): Promise<QuoteEntity> {
    return prisma.$transaction(async (tx) => {
      const source = await tx.quote.findFirst({
        where: {
          id: params.sourceQuoteId,
          ...this.buildScopeWhere(params.scope),
        },
        include: { items: { orderBy: { position: "asc" } } },
      });
      if (!source) throw new Error("Quote not found.");

      const rootQuoteId = source.rootQuoteId ?? source.id;
      const activeVersion = await tx.quote.findFirst({
        where: {
          OR: [{ id: rootQuoteId }, { rootQuoteId }],
          status: { notIn: ["CANCELLED", "SUPERSEDED"] },
        },
        orderBy: { revisionNumber: "desc" },
        select: { id: true, revisionNumber: true },
      });
      if (activeVersion?.id !== source.id) {
        throw new Error("Only the latest active quote version can be revised.");
      }

      const pendingRevision = await tx.quote.findFirst({
        where: {
          rootQuoteId,
          status: { in: ["DRAFT", "PENDING", "PENDING_APPROVAL", "CHANGES_REQUESTED"] },
        },
        select: { id: true },
      });
      if (pendingRevision) throw new Error("This quote already has an active revision.");

      const latestRevision = await tx.quote.findFirst({
        where: { rootQuoteId },
        orderBy: { revisionNumber: "desc" },
        select: { revisionNumber: true },
      });
      const revisionNumber = (latestRevision?.revisionNumber ?? 0) + 1;
      const baseQuoteNumber = source.quoteNumber.replace(/-R\d+$/i, "");
      const quoteNumber = `${baseQuoteNumber}-R${String(revisionNumber).padStart(2, "0")}`;

      const revision = await tx.quote.create({
        data: {
          quoteNumber,
          status: "DRAFT",
          origin: source.origin,
          captureMethod: source.captureMethod,
          originalQuoteDate: source.originalQuoteDate,
          sourceChannel: source.sourceChannel,
          whatsappLeadId: source.whatsappLeadId,
          currency: source.currency,
          exchangeRate: source.exchangeRate,
          exchangeRateDate: source.exchangeRateDate,
          taxRate: source.taxRate,
          subtotal: source.subtotal,
          tax: source.tax,
          total: source.total,
          deliveryPlace: source.deliveryPlace,
          paymentTerms: source.paymentTerms,
          customerReference: source.customerReference,
          commercialConditions: source.commercialConditions,
          validityDays: source.validityDays,
          validUntil: source.validUntil,
          branchId: source.branchId,
          customerId: source.customerId,
          customerContactId: source.customerContactId,
          createdByUserId: params.actorUserId,
          updatedByUserId: params.actorUserId,
          providedByUserId: source.providedByUserId,
          providedByNameSnapshot: source.providedByNameSnapshot,
          providedByBranchNameSnapshot: source.providedByBranchNameSnapshot,
          providedAt: source.providedAt,
          providedByAssignedByUserId: source.providedByAssignedByUserId,
          rootQuoteId,
          previousVersionId: source.id,
          revisionNumber,
          revisionReason: params.reason,
          revisionComment: params.comment,
          notes: source.notes,
          items: {
            create: source.items.map((item) => ({
              position: item.position,
              clientItemId: item.clientItemId,
              productId: item.productId,
              externalProductCode: item.externalProductCode,
              ean: item.ean,
              customerDescription: item.customerDescription,
              customerDescriptionOriginal: item.customerDescriptionOriginal,
              customerDescriptionEditedAt: item.customerDescriptionEditedAt,
              customerDescriptionEditedByUserId: item.customerDescriptionEditedByUserId,
              customerUnit: item.customerUnit,
              erpDescription: item.erpDescription,
              unit: item.unit,
              qty: item.qty,
              stock: item.stock,
              deliveryTime: item.deliveryTime,
              itemComment: item.itemComment,
              sellerSupplierId: item.sellerSupplierId,
              sellerSupplierNameSnapshot: item.sellerSupplierNameSnapshot,
              sellerQuotedUnitCost: item.sellerQuotedUnitCost,
              sellerCostSource: item.sellerCostSource,
              sellerQuotedCurrency: item.sellerQuotedCurrency,
              sellerQuotedExchangeRate: item.sellerQuotedExchangeRate,
              sellerQuotedBrand: item.sellerQuotedBrand,
              sellerSupplierDescription: item.sellerSupplierDescription,
              sellerSupplierProductCode: item.sellerSupplierProductCode,
              sellerSupplierOrigin: item.sellerSupplierOrigin,
              sellerSupplierQuoteValidUntil: item.sellerSupplierQuoteValidUntil,
              sellerSupplierQuoteReference: item.sellerSupplierQuoteReference,
              sellerSupplierQuoteNotes: item.sellerSupplierQuoteNotes,
              sellerOriginRestrictions: item.sellerOriginRestrictions,
              sellerDeliveryState: item.sellerDeliveryState,
              sellerSupplierDeliveryTime: item.sellerSupplierDeliveryTime,
              purchaseStandard: item.purchaseStandard,
              purchaseDiameter: item.purchaseDiameter,
              purchaseThickness: item.purchaseThickness,
              purchaseBore: item.purchaseBore,
              technicalFamily: item.technicalFamily,
              technicalAttributes: item.technicalAttributes === null ? Prisma.JsonNull : item.technicalAttributes,
              cost: item.cost,
              costCurrency: item.costCurrency,
              erpSaleCurrency: item.erpSaleCurrency,
              marginPct: item.marginPct,
              effectiveCostAtQuote: item.effectiveCostAtQuote,
              isBelowEffectiveCost: item.isBelowEffectiveCost,
              effectiveCostVariance: item.effectiveCostVariance,
              effectiveCostVariancePct: item.effectiveCostVariancePct,
              effectiveCostEvaluatedAt: item.effectiveCostEvaluatedAt,
              effectiveCostEvaluatedByUserId: item.effectiveCostEvaluatedByUserId,
              sourceCurrency: item.sourceCurrency,
              sourceUnitPrice: item.sourceUnitPrice,
              sourceSubtotal: item.sourceSubtotal,
              unitPrice: item.unitPrice,
              subtotal: item.subtotal,
              sourceRequiresReview: item.sourceRequiresReview,
              requiresReview: item.requiresReview,
            })),
          },
        },
      });

      await tx.quoteEvent.create({
        data: {
          quoteId: revision.id,
          status: "DRAFT",
          note: `Revision R${String(revisionNumber).padStart(2, "0")} created from ${source.quoteNumber}. Reason: ${params.reason}.${params.comment ? ` ${params.comment}` : ""}`,
          actorUserId: params.actorUserId,
        },
      });

      const detail = await this.findByIdWithClient(revision.id, params.scope, tx);
      if (!detail) throw new Error("Quote revision created but not found.");
      return detail;
    });
  }

  async archive(params: ArchiveQuoteDatasourceParams): Promise<QuoteEntity | null> {
    return prisma.$transaction(async (tx) => {
      const quote = await tx.quote.findUnique({ where: { id: params.id }, select: { id: true, quoteNumber: true, archivedAt: true } });
      if (!quote) return null;
      if (quote.archivedAt) throw new Error("Quote is already archived.");

      await tx.quote.update({
        where: { id: quote.id },
        data: {
          archivedAt: new Date(),
          archivedByUserId: params.actorUserId,
          archiveReason: params.reason,
          updatedByUserId: params.actorUserId,
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: params.actorUserId,
          entityType: "QUOTE",
          entityId: quote.id,
          action: "ARCHIVE",
          payload: { quoteNumber: quote.quoteNumber, reason: params.reason },
        },
      });

      return this.findByIdWithClient(quote.id, { role: "ADMIN", userId: params.actorUserId, branchId: "" }, tx);
    });
  }

  async restore(params: RestoreQuoteDatasourceParams): Promise<QuoteEntity | null> {
    return prisma.$transaction(async (tx) => {
      const quote = await tx.quote.findUnique({ where: { id: params.id }, select: { id: true, quoteNumber: true, archivedAt: true } });
      if (!quote) return null;
      if (!quote.archivedAt) throw new Error("Quote is not archived.");

      await tx.quote.update({
        where: { id: quote.id },
        data: {
          archivedAt: null,
          archivedByUserId: null,
          archiveReason: null,
          updatedByUserId: params.actorUserId,
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: params.actorUserId,
          entityType: "QUOTE",
          entityId: quote.id,
          action: "RESTORE",
          payload: { quoteNumber: quote.quoteNumber },
        },
      });

      return this.findByIdWithClient(quote.id, { role: "ADMIN", userId: params.actorUserId, branchId: "" }, tx);
    });
  }

  async deletePermanently(params: DeleteQuoteDatasourceParams): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const quote = await tx.quote.findUnique({
        where: { id: params.id },
        select: {
          id: true,
          quoteNumber: true,
          status: true,
          orderStatus: true,
          erpQuoteNumber: true,
          erpOrderNumber: true,
          rootQuoteId: true,
          previousVersionId: true,
          supersededByQuoteId: true,
          revisionNumber: true,
          customerId: true,
          createdByUserId: true,
          subtotal: true,
          tax: true,
          total: true,
          _count: { select: { revisions: true, nextVersions: true } },
        },
      });
      if (!quote) return false;
      if (params.confirmation !== quote.quoteNumber) throw new Error("Quote number confirmation does not match.");
      if (!["DRAFT", "CANCELLED"].includes(quote.status)) {
        throw new Error("Only DRAFT or CANCELLED quotes can be permanently deleted.");
      }
      if (quote.erpQuoteNumber || quote.erpOrderNumber) throw new Error("A quote linked to ERP cannot be deleted.");
      if (quote.orderStatus === "GENERATED") throw new Error("A quote with a generated order cannot be deleted.");
      const belongsToRevisionChain = Boolean(
        quote.rootQuoteId ||
        quote.previousVersionId ||
        quote.supersededByQuoteId ||
        quote.revisionNumber > 0 ||
        quote._count.revisions > 0 ||
        quote._count.nextVersions > 0
      );
      if (belongsToRevisionChain) throw new Error("A quote that belongs to a revision chain cannot be deleted.");

      await tx.auditLog.create({
        data: {
          actorUserId: params.actorUserId,
          entityType: "QUOTE",
          entityId: quote.id,
          action: "DELETE_PERMANENTLY",
          payload: {
            quoteNumber: quote.quoteNumber,
            reason: params.reason,
            status: quote.status,
            customerId: quote.customerId,
            createdByUserId: quote.createdByUserId,
            subtotal: quote.subtotal.toString(),
            tax: quote.tax.toString(),
            total: quote.total.toString(),
          },
        },
      });
      await tx.quote.delete({ where: { id: quote.id } });
      return true;
    });
  }

  async updateById(params: UpdateQuoteByIdDatasourceParams): Promise<QuoteEntity | null> {
    return await prisma.$transaction(async (tx) => {
      const where = {
        id: params.id,
        ...this.buildScopeWhere(params.scope),
      };

      const existing = await tx.quote.findFirst({
        where,
        select: {
          id: true,
          status: true,
          subtotal: true,
          taxRate: true,
          exchangeRateDate: true,
          validityDays: true,
          validUntil: true,
          captureMethod: true,
          originalQuoteDate: true,
        },
      });
      if (!existing) return null;

      const subtotal = Number(existing.subtotal.toString());
      const nextTaxRate =
        typeof params.data.taxRate === "number" ? params.data.taxRate : Number(existing.taxRate.toString());
      const tax = round4(subtotal * nextTaxRate);
      const total = round4(subtotal + tax);
      const validity = params.data.validUntil !== undefined || params.data.validityDays !== undefined
        ? resolveQuoteValidity({
            validUntil: params.data.validUntil,
            validityDays: params.data.validityDays,
            exchangeRateDate: params.data.exchangeRateDate ?? existing.exchangeRateDate,
            captureMethod: params.data.captureMethod ?? existing.captureMethod,
            originalQuoteDate: params.data.originalQuoteDate === undefined ? existing.originalQuoteDate : params.data.originalQuoteDate,
          }, { existing })
        : undefined;

      await tx.quote.update({
        where: { id: existing.id },
        data: {
          status: shouldMoveBackToQuoted(existing.status) ? "QUOTED" : undefined,
          customerId: params.data.customerId,
          customerContactId: params.data.customerContactId,
          origin: params.data.origin,
          captureMethod: params.data.captureMethod,
          originalQuoteDate: params.data.originalQuoteDate,
          sourceChannel: params.data.sourceChannel,
          currency: params.data.currency,
          exchangeRate: params.data.exchangeRate,
          exchangeRateDate: params.data.exchangeRateDate,
          taxRate: params.data.taxRate,
          tax,
          total,
          deliveryPlace: params.data.deliveryPlace,
          paymentTerms: params.data.paymentTerms,
          customerReference: params.data.customerReference,
          commercialConditions: params.data.commercialConditions ?? null,
          ...validity,
          notes: params.data.notes,
          providedByUserId: params.data.providedByUserId,
          providedByNameSnapshot: params.data.providedByNameSnapshot,
          providedByBranchNameSnapshot: params.data.providedByBranchNameSnapshot,
          providedAt: params.data.providedAt,
          providedByAssignedByUserId: params.data.providedByAssignedByUserId,
          updatedByUserId: params.data.updatedByUserId,
        },
      });

      if (shouldMoveBackToQuoted(existing.status)) {
        await tx.quoteEvent.create({
          data: {
            quoteId: existing.id,
            status: "QUOTED",
            note: "Quote edited and moved back to QUOTED status.",
            actorUserId: params.data.updatedByUserId,
          },
        });
      }

      if (params.data.providerAttributionEventNote) {
        await tx.quoteEvent.create({
          data: {
            quoteId: existing.id,
            status: existing.status,
            note: params.data.providerAttributionEventNote,
            actorUserId: params.data.updatedByUserId,
          },
        });
      }

      return this.findByIdWithClient(existing.id, params.scope, tx);
    });
  }

  async addItem(params: AddQuoteItemDatasourceParams): Promise<QuoteEntity | null> {
    return await prisma.$transaction(async (tx) => {
      const quote = await tx.quote.findFirst({
        where: {
          id: params.quoteId,
          ...this.buildScopeWhere(params.scope),
        },
        select: {
          id: true,
          status: true,
          taxRate: true,
          branchId: true,
        },
      });

      if (!quote) return null;
      await assertVerifiedLocalQuoteLinks(tx, quote.branchId, [params.data]);

      const lastItem = await tx.quoteItem.aggregate({
        where: { quoteId: quote.id },
        _max: { position: true },
      });

      await tx.quoteItem.create({
        data: {
          quoteId: quote.id,
          position: (lastItem._max.position ?? 0) + 1,
          productId: params.data.productId,
          externalProductCode: params.data.externalProductCode,
          ean: params.data.ean,
          customerDescription: params.data.customerDescription,
          customerDescriptionOriginal: params.data.customerDescriptionOriginal,
          customerDescriptionEditedAt: params.data.customerDescriptionEditedAt,
          customerDescriptionEditedByUserId: params.data.customerDescriptionEditedByUserId,
          customerUnit: params.data.customerUnit,
          erpDescription: params.data.erpDescription,
          unit: params.data.unit,
          qty: params.data.qty,
          stock: params.data.stock,
          deliveryTime: params.data.deliveryTime,
          itemComment: params.data.itemComment,
          sellerSupplierId: params.data.sellerSupplierId,
          sellerSupplierNameSnapshot: params.data.sellerSupplierNameSnapshot,
          sellerQuotedUnitCost: params.data.sellerQuotedUnitCost,
          sellerCostSource: params.data.sellerCostSource,
          sellerQuotedCurrency: params.data.sellerQuotedCurrency,
          sellerQuotedExchangeRate: params.data.sellerQuotedExchangeRate,
          sellerQuotedBrand: params.data.sellerQuotedBrand,
          sellerSupplierDescription: params.data.sellerSupplierDescription,
          sellerSupplierProductCode: params.data.sellerSupplierProductCode,
          sellerSupplierOrigin: params.data.sellerSupplierOrigin,
          sellerSupplierQuoteValidUntil: params.data.sellerSupplierQuoteValidUntil,
          sellerSupplierQuoteReference: params.data.sellerSupplierQuoteReference,
          sellerSupplierQuoteNotes: params.data.sellerSupplierQuoteNotes,
          sellerOriginRestrictions: params.data.sellerOriginRestrictions,
          sellerDeliveryState: params.data.sellerDeliveryState,
          sellerSupplierDeliveryTime: params.data.sellerSupplierDeliveryTime,
          purchaseStandard: params.data.purchaseStandard,
          purchaseDiameter: params.data.purchaseDiameter,
          purchaseThickness: params.data.purchaseThickness,
          purchaseBore: params.data.purchaseBore,
          technicalFamily: params.data.technicalFamily,
          technicalAttributes: params.data.technicalAttributes,
          cost: params.data.cost,
          costCurrency: params.data.costCurrency,
          erpSaleCurrency: params.data.erpSaleCurrency,
          marginPct: params.data.marginPct,
          effectiveCostAtQuote: params.data.effectiveCostAtQuote,
          isBelowEffectiveCost: params.data.isBelowEffectiveCost,
          effectiveCostVariance: params.data.effectiveCostVariance,
          effectiveCostVariancePct: params.data.effectiveCostVariancePct,
          effectiveCostEvaluatedAt: params.data.effectiveCostEvaluatedAt,
          effectiveCostEvaluatedByUserId: params.data.effectiveCostEvaluatedByUserId,
          unitPrice: params.data.unitPrice,
          subtotal: params.data.subtotal,
          sourceRequiresReview: params.data.sourceRequiresReview,
          requiresReview: params.data.requiresReview,
        },
      });

      await this.recalculateQuoteTotals(
        tx,
        quote.id,
        Number(quote.taxRate.toString()),
        params.data.updatedByUserId
      );
      await this.moveToQuotedAfterEditionIfNeeded(tx, quote.id, quote.status, params.data.updatedByUserId);

      return this.findByIdWithClient(quote.id, params.scope, tx);
    });
  }

  async updateItem(params: UpdateQuoteItemDatasourceParams): Promise<QuoteEntity | null> {
    return await prisma.$transaction(async (tx) => {
      const quote = await tx.quote.findFirst({
        where: {
          id: params.quoteId,
          ...this.buildScopeWhere(params.scope),
        },
        select: {
          id: true,
          status: true,
          taxRate: true,
          branchId: true,
        },
      });
      if (!quote) return null;
      if (params.data.productId !== undefined || params.data.externalProductCode !== undefined || params.data.unit !== undefined) {
        const current = await tx.quoteItem.findFirst({
          where: { id: params.itemId, quoteId: quote.id },
          select: { productId: true, externalProductCode: true, unit: true },
        });
        if (!current) return null;
        await assertVerifiedLocalQuoteLinks(tx, quote.branchId, [{
          productId: params.data.productId === undefined ? current.productId : params.data.productId,
          externalProductCode: params.data.externalProductCode === undefined ? current.externalProductCode : params.data.externalProductCode,
          unit: params.data.unit ?? current.unit,
        }]);
      }

      const updated = await tx.quoteItem.updateMany({
        where: {
          id: params.itemId,
          quoteId: quote.id,
        },
        data: {
          productId: params.data.productId,
          externalProductCode: params.data.externalProductCode,
          ean: params.data.ean,
          customerDescription: params.data.customerDescription,
          customerDescriptionEditedAt: params.data.customerDescriptionEditedAt,
          customerDescriptionEditedByUserId: params.data.customerDescriptionEditedByUserId,
          customerUnit: params.data.customerUnit,
          erpDescription: params.data.erpDescription,
          unit: params.data.unit,
          qty: params.data.qty,
          stock: params.data.stock,
          deliveryTime: params.data.deliveryTime,
          itemComment: params.data.itemComment,
          sellerSupplierId: params.data.sellerSupplierId,
          sellerSupplierNameSnapshot: params.data.sellerSupplierNameSnapshot,
          sellerQuotedUnitCost: params.data.sellerQuotedUnitCost,
          sellerCostSource: params.data.sellerCostSource,
          sellerQuotedCurrency: params.data.sellerQuotedCurrency,
          sellerQuotedExchangeRate: params.data.sellerQuotedExchangeRate,
          sellerQuotedBrand: params.data.sellerQuotedBrand,
          sellerSupplierDescription: params.data.sellerSupplierDescription,
          sellerSupplierProductCode: params.data.sellerSupplierProductCode,
          sellerSupplierOrigin: params.data.sellerSupplierOrigin,
          sellerSupplierQuoteValidUntil: params.data.sellerSupplierQuoteValidUntil,
          sellerSupplierQuoteReference: params.data.sellerSupplierQuoteReference,
          sellerSupplierQuoteNotes: params.data.sellerSupplierQuoteNotes,
          sellerOriginRestrictions: params.data.sellerOriginRestrictions,
          sellerDeliveryState: params.data.sellerDeliveryState,
          sellerSupplierDeliveryTime: params.data.sellerSupplierDeliveryTime,
          purchaseStandard: params.data.purchaseStandard,
          purchaseDiameter: params.data.purchaseDiameter,
          purchaseThickness: params.data.purchaseThickness,
          purchaseBore: params.data.purchaseBore,
          technicalFamily: params.data.technicalFamily,
          technicalAttributes: params.data.technicalAttributes,
          cost: params.data.cost,
          costCurrency: params.data.costCurrency,
          erpSaleCurrency: params.data.erpSaleCurrency,
          marginPct: params.data.marginPct,
          effectiveCostAtQuote: params.data.effectiveCostAtQuote,
          isBelowEffectiveCost: params.data.isBelowEffectiveCost,
          effectiveCostVariance: params.data.effectiveCostVariance,
          effectiveCostVariancePct: params.data.effectiveCostVariancePct,
          effectiveCostEvaluatedAt: params.data.effectiveCostEvaluatedAt,
          effectiveCostEvaluatedByUserId: params.data.effectiveCostEvaluatedByUserId,
          unitPrice: params.data.unitPrice,
          subtotal: params.data.subtotal,
          sourceRequiresReview: params.data.sourceRequiresReview,
          requiresReview: params.data.requiresReview,
        },
      });

      if (updated.count === 0) return null;

      await this.recalculateQuoteTotals(
        tx,
        quote.id,
        Number(quote.taxRate.toString()),
        params.data.updatedByUserId
      );
      await this.moveToQuotedAfterEditionIfNeeded(tx, quote.id, quote.status, params.data.updatedByUserId);

      return this.findByIdWithClient(quote.id, params.scope, tx);
    });
  }

  async updateProcurementReference(
    params: UpdateQuoteProcurementReferenceDatasourceParams,
  ): Promise<QuoteEntity | null> {
    return prisma.$transaction(async (tx) => {
      const quote = await tx.quote.findFirst({
        where: { id: params.quoteId, ...this.buildScopeWhere(params.scope) },
        select: { id: true, status: true, currency: true, exchangeRate: true, taxRate: true },
      });
      if (!quote) return null;

      const currentItem = await tx.quoteItem.findFirst({ where: { id: params.itemId, quoteId: quote.id } });
      if (!currentItem) return null;
      const costAudit = getQuoteItemEffectiveCostAudit({
        qty: Number(currentItem.qty), stock: currentItem.stock === null ? null : Number(currentItem.stock),
        productId: currentItem.productId, externalProductCode: currentItem.externalProductCode, cost: Number(currentItem.cost), costCurrency: currentItem.costCurrency,
        sellerQuotedUnitCost: params.data.sellerQuotedUnitCost ?? null,
        sellerQuotedCurrency: params.data.sellerQuotedCurrency ?? null,
        sellerQuotedExchangeRate: params.data.sellerQuotedExchangeRate ?? null,
        unitPrice: Number(currentItem.unitPrice),
      }, quote.currency, Number(quote.exchangeRate));

      const updated = await tx.quoteItem.updateMany({
        where: { id: params.itemId, quoteId: quote.id },
        data: {
          sellerSupplierId: params.data.sellerSupplierId,
          sellerSupplierNameSnapshot: params.data.sellerSupplierNameSnapshot,
          sellerQuotedUnitCost: params.data.sellerQuotedUnitCost,
          marginPct: costAudit.effectiveCostAtQuote > 0
            ? Number((((Number(currentItem.unitPrice) / costAudit.effectiveCostAtQuote) - 1) * 100).toFixed(4)) : 0,
          effectiveCostAtQuote: Number(costAudit.effectiveCostAtQuote.toFixed(4)),
          isBelowEffectiveCost: costAudit.isBelowEffectiveCost,
          effectiveCostVariance: Number(costAudit.effectiveCostVariance.toFixed(4)),
          effectiveCostVariancePct: Number(costAudit.effectiveCostVariancePct.toFixed(4)),
          effectiveCostEvaluatedAt: new Date(), effectiveCostEvaluatedByUserId: params.data.updatedByUserId,
          sellerCostSource: params.data.sellerCostSource,
          sellerQuotedCurrency: params.data.sellerQuotedCurrency,
          sellerQuotedExchangeRate: params.data.sellerQuotedExchangeRate,
          sellerQuotedBrand: params.data.sellerQuotedBrand,
          sellerSupplierDescription: params.data.sellerSupplierDescription,
          sellerSupplierProductCode: params.data.sellerSupplierProductCode,
          sellerSupplierOrigin: params.data.sellerSupplierOrigin,
          sellerSupplierQuoteValidUntil: params.data.sellerSupplierQuoteValidUntil,
          sellerSupplierQuoteReference: params.data.sellerSupplierQuoteReference,
          sellerSupplierQuoteNotes: params.data.sellerSupplierQuoteNotes,
          sellerOriginRestrictions: params.data.sellerOriginRestrictions,
          sellerDeliveryState: params.data.sellerDeliveryState,
          sellerSupplierDeliveryTime: params.data.sellerSupplierDeliveryTime,
          purchaseStandard: params.data.purchaseStandard,
          purchaseDiameter: params.data.purchaseDiameter,
          purchaseThickness: params.data.purchaseThickness,
          purchaseBore: params.data.purchaseBore,
          technicalFamily: params.data.technicalFamily,
          technicalAttributes: params.data.technicalAttributes,
        },
      });
      if (updated.count === 0) return null;

      await this.recalculateQuoteTotals(tx, quote.id, Number(quote.taxRate), params.data.updatedByUserId);

      await tx.quote.update({
        where: { id: quote.id },
        data: { updatedByUserId: params.data.updatedByUserId },
      });
      await tx.quoteEvent.create({
        data: {
          quoteId: quote.id,
          status: quote.status,
          note: "Seller purchasing reference updated; sale price preserved.",
          actorUserId: params.data.updatedByUserId,
        },
      });
      return this.findByIdWithClient(quote.id, params.scope, tx);
    });
  }

  async reviewSalePrices(params: ReviewQuoteSalePricesDatasourceParams): Promise<QuoteEntity | null> {
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${params.quoteId}))`;
      const quote = await tx.quote.findFirst({
        where: { id: params.quoteId, ...this.buildScopeWhere(params.scope) },
        select: { id: true, status: true, currency: true, exchangeRate: true, taxRate: true },
      });
      if (!quote) return false;
      if (!["DRAFT", "PENDING", "CHANGES_REQUESTED"].includes(quote.status)) {
        throw new Error("El precio de una cotización emitida solo puede cambiarse mediante una revisión.");
      }
      const rows = await tx.quoteItem.findMany({ where: { quoteId: quote.id, id: { in: params.items.map((item) => item.itemId) } } });
      if (rows.length !== params.items.length) throw new Error("Una o más partidas ya no están disponibles.");
      for (const input of params.items) {
        const row = rows.find((item) => item.id === input.itemId)!;
        if (!row.salePriceReviewRequired) throw new Error("La partida ya no requiere revisión de precio. Actualiza la pantalla.");
        const currentCost = getQuoteItemEffectiveUnitCost({
          qty: Number(row.qty), stock: row.stock === null ? null : Number(row.stock),
          productId: row.productId, externalProductCode: row.externalProductCode, cost: Number(row.cost), costCurrency: row.costCurrency,
          sellerQuotedUnitCost: row.sellerQuotedUnitCost === null ? null : Number(row.sellerQuotedUnitCost),
          sellerQuotedCurrency: row.sellerQuotedCurrency,
          sellerQuotedExchangeRate: row.sellerQuotedExchangeRate === null ? null : Number(row.sellerQuotedExchangeRate),
        }, quote.currency, Number(quote.exchangeRate));
        if (Math.abs(currentCost - input.expectedUnitCost) > 0.0001) {
          throw new Error("El costo cambió desde que abriste la revisión. Actualiza la pantalla antes de confirmar.");
        }
        const unitPrice = Number(input.unitPrice.toFixed(4));
        const costAudit = getQuoteItemEffectiveCostAudit({
          qty: Number(row.qty), stock: row.stock === null ? null : Number(row.stock),
          productId: row.productId, externalProductCode: row.externalProductCode, cost: Number(row.cost), costCurrency: row.costCurrency,
          sellerQuotedUnitCost: row.sellerQuotedUnitCost === null ? null : Number(row.sellerQuotedUnitCost),
          sellerQuotedCurrency: row.sellerQuotedCurrency,
          sellerQuotedExchangeRate: row.sellerQuotedExchangeRate === null ? null : Number(row.sellerQuotedExchangeRate),
          unitPrice,
        }, quote.currency, Number(quote.exchangeRate));
        await tx.quoteItem.update({ where: { id: row.id }, data: {
          unitPrice, subtotal: Number((unitPrice * Number(row.qty)).toFixed(4)),
          marginPct: currentCost > 0 ? Number((((unitPrice / currentCost) - 1) * 100).toFixed(4)) : 0,
          effectiveCostAtQuote: Number(costAudit.effectiveCostAtQuote.toFixed(4)),
          isBelowEffectiveCost: costAudit.isBelowEffectiveCost,
          effectiveCostVariance: Number(costAudit.effectiveCostVariance.toFixed(4)),
          effectiveCostVariancePct: Number(costAudit.effectiveCostVariancePct.toFixed(4)),
          effectiveCostEvaluatedAt: new Date(), effectiveCostEvaluatedByUserId: params.actorUserId,
          salePriceReviewRequired: false,
        } });
      }
      await this.recalculateQuoteTotals(tx, quote.id, Number(quote.taxRate), params.actorUserId);
      await tx.quoteEvent.create({ data: { quoteId: quote.id, status: quote.status,
        note: `Seller reviewed sale prices for ${params.items.length} purchasing item(s).`, actorUserId: params.actorUserId } });
      return true;
    }, { timeout: 20_000 });
    return updated ? this.findById({ id: params.quoteId, scope: params.scope }) : null;
  }

  async removeItem(params: RemoveQuoteItemDatasourceParams): Promise<QuoteEntity | null> {
    return await prisma.$transaction(async (tx) => {
      const quote = await tx.quote.findFirst({
        where: {
          id: params.quoteId,
          ...this.buildScopeWhere(params.scope),
        },
        select: {
          id: true,
          status: true,
          taxRate: true,
        },
      });
      if (!quote) return null;

      const deleted = await tx.quoteItem.deleteMany({
        where: {
          id: params.itemId,
          quoteId: quote.id,
        },
      });
      if (deleted.count === 0) return null;

      await this.recalculateQuoteTotals(tx, quote.id, Number(quote.taxRate.toString()), params.updatedByUserId);
      await this.moveToQuotedAfterEditionIfNeeded(tx, quote.id, quote.status, params.updatedByUserId);
      return this.findByIdWithClient(quote.id, params.scope, tx);
    });
  }

  async changeStatus(params: ChangeQuoteStatusDatasourceParams): Promise<QuoteEntity | null> {
    return await prisma.$transaction(async (tx) => {
      const quote = await tx.quote.findFirst({
        where: {
          id: params.id,
          ...this.buildScopeWhere(params.scope),
        },
        select: { id: true, rootQuoteId: true, previousVersionId: true, revisionNumber: true, erpQuoteNumber: true, erpOrderNumber: true, validUntil: true, captureMethod: true },
      });
      if (!quote) return null;
      if (params.status === "PENDING_APPROVAL" || params.status === "QUOTED") assertQuoteNotExpired(quote);
      if (params.status === "CANCELLED" && (quote.erpQuoteNumber || quote.erpOrderNumber)) {
        throw new Error("A quote linked to ERP cannot be cancelled.");
      }

      if (params.itemReviewUpdates?.length) {
        const readyItemIds = params.itemReviewUpdates
          .filter((item) => !item.requiresReview)
          .map((item) => item.itemId);
        const reviewItemIds = params.itemReviewUpdates
          .filter((item) => item.requiresReview)
          .map((item) => item.itemId);

        if (readyItemIds.length > 0) {
          await tx.quoteItem.updateMany({
            where: { quoteId: quote.id, id: { in: readyItemIds } },
            data: { requiresReview: false },
          });
        }
        if (reviewItemIds.length > 0) {
          await tx.quoteItem.updateMany({
            where: { quoteId: quote.id, id: { in: reviewItemIds } },
            data: { requiresReview: true },
          });
        }
      }

      const statusUpdate = await tx.quote.updateMany({
        where: { id: quote.id, ...(params.status === "CANCELLED" ? { erpQuoteNumber: null, erpOrderNumber: null } : {}) },
        data: {
          status: params.status,
          rejectionReason: params.rejectionReason,
          rejectionComment: params.rejectionComment,
          rejectedAt: params.status === "REJECTED" ? new Date() : null,
          rejectedByUserId: params.status === "REJECTED" ? params.actorUserId : null,
          cancellationReason: params.cancellationReason,
          cancellationComment: params.cancellationComment,
          cancelledAt: params.status === "CANCELLED" ? new Date() : null,
          cancelledByUserId: params.status === "CANCELLED" ? params.actorUserId : null,
          approvalReturnReason: params.approvalReturnReason,
          approvalReturnComment: params.approvalReturnComment,
          updatedByUserId: params.actorUserId,
        },
      });
      if (statusUpdate.count !== 1) throw new Error("A quote linked to ERP cannot be cancelled.");

      if (params.status === "CANCELLED") {
        await tx.purchaseRequisition.updateMany({
          where: { quoteId: quote.id, status: { notIn: ["COMPLETED", "CANCELLED"] } },
          data: { status: "CANCELLED" },
        });
      }

      const requestStatus = params.status === "APPROVED"
        ? "ACCEPTED"
        : params.status === "REJECTED"
          ? "REJECTED"
          : params.status === "CANCELLED"
            ? "CANCELLED"
            : null;
      if (requestStatus) {
        const relatedQuoteIds = [quote.id, quote.rootQuoteId, quote.previousVersionId]
          .filter((id): id is string => Boolean(id));
        await tx.whatsAppQuoteRequest.updateMany({
          where: { quoteId: { in: relatedQuoteIds } },
          data: { status: requestStatus, closedAt: new Date() },
        });
      }

      await tx.quoteEvent.create({
        data: {
          quoteId: quote.id,
          status: params.status,
          note: params.note,
          actorUserId: params.actorUserId,
        },
      });

      if (params.status === "QUOTED" && quote.previousVersionId) {
        await tx.quote.update({
          where: { id: quote.previousVersionId },
          data: {
            status: "SUPERSEDED",
            supersededAt: new Date(),
            supersededByQuoteId: quote.id,
            updatedByUserId: params.actorUserId,
          },
        });
        await tx.quoteEvent.create({
          data: {
            quoteId: quote.previousVersionId,
            status: "SUPERSEDED",
            note: `Superseded by authorized revision R${String(quote.revisionNumber).padStart(2, "0")}.`,
            actorUserId: params.actorUserId,
          },
        });
      }

      return this.findByIdWithClient(quote.id, params.scope, tx);
    });
  }

  async recordDeliveryAttempt(params: RecordQuoteDeliveryAttemptDatasourceParams): Promise<QuoteEntity | null> {
    return await prisma.$transaction(async (tx) => {
      const quote = await tx.quote.findFirst({
        where: {
          id: params.id,
          ...this.buildScopeWhere(params.scope),
        },
        select: {
          id: true,
          status: true,
          firstSentAt: true,
        },
      });
      if (!quote) return null;

      await tx.quoteDeliveryAttempt.create({
        data: {
          quoteId: quote.id,
          channel: params.data.channel,
          recipient: params.data.recipient,
          status: params.data.status,
          providerMessageId: params.data.providerMessageId,
          fileAssetId: params.data.fileAssetId,
          customerContactId: params.data.customerContactId,
          templateSid: params.data.templateSid,
          errorMessage: params.data.errorMessage,
          sentByUserId: params.actorUserId,
          sentAt: params.data.sentAt,
        },
      });

      if (params.data.status !== "FAILED") {
        await tx.quote.update({
          where: { id: quote.id },
          data: {
            deliveryStatus: "SENT",
            firstSentAt: quote.firstSentAt ?? params.data.sentAt,
            updatedByUserId: params.actorUserId,
          },
        });
      } else {
        await tx.quote.update({
          where: { id: quote.id },
          data: {
            updatedByUserId: params.actorUserId,
          },
        });
      }

      await tx.quoteEvent.create({
        data: {
          quoteId: quote.id,
          status: quote.status,
          note: params.data.note,
          actorUserId: params.actorUserId,
        },
      });

      return this.findByIdWithClient(quote.id, params.scope, tx);
    });
  }

  async updateDeliveryAttemptStatus(params: UpdateQuoteDeliveryAttemptStatusDatasourceParams): Promise<boolean> {
    const attempt = await prisma.quoteDeliveryAttempt.findFirst({
      where: { providerMessageId: params.providerMessageId },
      select: { id: true, quoteId: true },
      orderBy: { createdAt: "desc" },
    });
    if (!attempt) return false;

    await prisma.$transaction(async (tx) => {
      await tx.quoteDeliveryAttempt.update({
        where: { id: attempt.id },
        data: {
          status: params.status,
          errorMessage: params.errorMessage,
          deliveredAt: params.status === "DELIVERED" ? params.occurredAt : undefined,
          readAt: params.status === "READ" ? params.occurredAt : undefined,
          failedAt: params.status === "FAILED" ? params.occurredAt : undefined,
        },
      });
      await tx.quoteEvent.create({
        data: {
          quoteId: attempt.quoteId,
          status: (await tx.quote.findUniqueOrThrow({ where: { id: attempt.quoteId }, select: { status: true } })).status,
          note: params.status === "FAILED"
            ? `WhatsApp delivery failed: ${params.errorMessage || "Twilio did not provide details."}`
            : `WhatsApp delivery status updated to ${params.status}.`,
          actorUserId: null,
        },
      });
    });
    return true;
  }

  async markOrderGenerated(params: MarkQuoteOrderGeneratedDatasourceParams): Promise<QuoteEntity | null> {
    return await prisma.$transaction(async (tx) => {
      const quote = await tx.quote.findFirst({
        where: {
          id: params.id,
          ...this.buildScopeWhere(params.scope),
        },
        select: {
          id: true,
          status: true,
        },
      });
      if (!quote) return null;

      await tx.quote.update({
        where: { id: quote.id },
        data: {
          orderStatus: "GENERATED",
          orderGeneratedAt: params.data.generatedAt,
          orderReference: params.data.orderReference,
          updatedByUserId: params.actorUserId,
        },
      });

      await tx.quoteOrderExport.create({
        data: {
          quoteId: quote.id,
          orderReference: params.data.orderReference,
          fileName: params.data.fileName,
          transferStatus: "PENDING_UPLOAD",
          generatedByUserId: params.actorUserId,
          generatedAt: params.data.generatedAt,
        },
      });

      await tx.quoteEvent.create({
        data: {
          quoteId: quote.id,
          status: quote.status,
          note: params.data.note,
          actorUserId: params.actorUserId,
        },
      });

      return this.findByIdWithClient(quote.id, params.scope, tx);
    });
  }

  async registerErpQuote(params: RegisterErpQuoteDatasourceParams): Promise<QuoteEntity | null> {
    try {
      return await prisma.$transaction(async (tx) => {
        const quote = await tx.quote.findFirst({
          where: {
            id: params.id,
            ...this.buildScopeWhere(params.scope),
          },
          select: {
            id: true,
            status: true,
            captureMethod: true,
            orderStatus: true,
            archivedAt: true,
            erpQuoteNumber: true,
          },
        });
        if (!quote) return null;
        if (quote.archivedAt) throw new Error("Archived quotes are read-only.");
        if (quote.captureMethod !== "EXCEL_IMPORT") {
          throw new Error("Only Excel-imported quotes can be registered as ERP quotes.");
        }
        if (quote.status !== "APPROVED") {
          throw new Error("Quote must be APPROVED before registering it in ERP.");
        }

        const registeredAt = new Date();
        const registration = await tx.quote.updateMany({
          where: {
            id: quote.id,
            status: "APPROVED",
            erpQuoteNumber: quote.erpQuoteNumber,
          },
          data: {
            erpQuoteNumber: params.erpQuoteNumber,
            erpQuoteRegisteredAt: registeredAt,
            erpQuoteRegisteredByUserId: params.actorUserId,
            updatedByUserId: params.actorUserId,
          },
        });
        if (registration.count !== 1) {
          throw new Error("Quote changed while registering the ERP number. Reload and try again.");
        }

        const note = quote.erpQuoteNumber
          ? `ERP quote registration changed from ${quote.erpQuoteNumber} to ${params.erpQuoteNumber}.`
          : `ERP quote registered as ${params.erpQuoteNumber}.`;
        await tx.quoteEvent.create({
          data: {
            quoteId: quote.id,
            status: quote.status,
            note,
            actorUserId: params.actorUserId,
          },
        });

        return this.findByIdWithClient(quote.id, params.scope, tx);
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2002"
      ) {
        throw new Error("ERP quote number is already registered.");
      }
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2025"
      ) {
        throw new Error("Quote changed while registering the ERP number. Reload and try again.");
      }
      throw error;
    }
  }

  async registerErpOrder(params: RegisterErpOrderDatasourceParams): Promise<QuoteEntity | null> {
    try {
      return await prisma.$transaction(async (tx) => {
        const quote = await tx.quote.findFirst({
          where: { id: params.id, ...this.buildScopeWhere(params.scope) },
          select: {
            id: true,
            status: true,
            captureMethod: true,
            orderStatus: true,
            archivedAt: true,
            erpOrderNumber: true,
          },
        });
        if (!quote) return null;
        if (quote.archivedAt) throw new Error("Archived quotes are read-only.");
        if (quote.captureMethod !== "SYSTEM") throw new Error("Only system quotes can be linked to ERP orders.");
        if (quote.status !== "APPROVED") throw new Error("Quote must be APPROVED before linking an ERP order.");
        if (quote.orderStatus !== "GENERATED") throw new Error("Order TXT must be generated before linking an ERP order.");

        const registeredAt = new Date();
        const registration = await tx.quote.updateMany({
          where: {
            id: quote.id,
            status: "APPROVED",
            orderStatus: "GENERATED",
            erpOrderNumber: quote.erpOrderNumber,
          },
          data: {
            erpOrderNumber: params.erpOrderNumber,
            erpOrderRegisteredAt: registeredAt,
            erpOrderRegisteredByUserId: params.actorUserId,
            updatedByUserId: params.actorUserId,
          },
        });
        if (registration.count !== 1) {
          throw new Error("Quote changed while linking the ERP order. Reload and try again.");
        }

        await tx.quoteEvent.create({
          data: {
            quoteId: quote.id,
            status: quote.status,
            note: quote.erpOrderNumber
              ? `ERP order link changed from ${quote.erpOrderNumber} to ${params.erpOrderNumber}.`
              : `ERP order linked as ${params.erpOrderNumber}.`,
            actorUserId: params.actorUserId,
          },
        });
        return this.findByIdWithClient(quote.id, params.scope, tx);
      });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
        throw new Error("ERP order number is already linked to another quote.");
      }
      throw error;
    }
  }

  private async findByIdWithClient(id: string, scope: QuoteAccessScope, client: DbClient): Promise<QuoteEntity | null> {
    const row = await client.quote.findFirst({
      where: {
        id,
        ...this.buildScopeWhere(scope),
      },
      include: quoteInclude,
    });

    if (!row) return null;
    return QuoteMapper.toEntity(row);
  }

  private buildFindWhere(params: FindQuotesDatasourceParams): Prisma.QuoteWhereInput {
    const andFilters: Prisma.QuoteWhereInput[] = [this.buildScopeWhere(params.scope)];
    andFilters.push({ archivedAt: params.archived ? { not: null } : null });

    if (params.branchId) {
      andFilters.push({ branchId: params.branchId });
    }

    if (params.status) {
      andFilters.push({ status: params.status });
    }

    if (params.search) {
      andFilters.push({
        OR: [
          { quoteNumber: { contains: params.search, mode: "insensitive" } },
          { erpQuoteNumber: { contains: params.search, mode: "insensitive" } },
          { erpOrderNumber: { contains: params.search, mode: "insensitive" } },
          { customerReference: { contains: params.search, mode: "insensitive" } },
          { notes: { contains: params.search, mode: "insensitive" } },
          {
            customer: {
              is: {
                displayName: { contains: params.search, mode: "insensitive" },
              },
            },
          },
          {
            customer: {
              is: {
                legalName: { contains: params.search, mode: "insensitive" },
              },
            },
          },
        ],
      });
    }

    return { AND: andFilters };
  }

  private buildScopeWhere(scope: QuoteAccessScope): Prisma.QuoteWhereInput {
    if (scope.role === "ADMIN") return {};
    if (scope.role === "SELLER") {
      return {
        branchId: scope.branchId,
        createdByUserId: scope.userId,
      };
    }
    return { branchId: scope.branchId };
  }

  private async recalculateQuoteTotals(
    tx: Prisma.TransactionClient,
    quoteId: string,
    taxRate: number,
    updatedByUserId: string
  ): Promise<void> {
    const aggregate = await tx.quoteItem.aggregate({
      where: { quoteId },
      _sum: { subtotal: true },
    });

    const subtotal = aggregate._sum.subtotal ? Number(aggregate._sum.subtotal.toString()) : 0;
    const tax = round4(subtotal * taxRate);
    const total = round4(subtotal + tax);

    await tx.quote.update({
      where: { id: quoteId },
      data: {
        subtotal: round4(subtotal),
        tax,
        total,
        updatedByUserId,
      },
    });
  }

  private async moveToQuotedAfterEditionIfNeeded(
    tx: Prisma.TransactionClient,
    quoteId: string,
    currentStatus: string,
    actorUserId: string
  ): Promise<void> {
    if (!shouldMoveBackToQuoted(currentStatus)) return;

    await tx.quote.update({
      where: { id: quoteId },
      data: {
        status: "QUOTED",
        updatedByUserId: actorUserId,
      },
    });

    await tx.quoteEvent.create({
      data: {
        quoteId,
        status: "QUOTED",
        note: "Quote edited and moved back to QUOTED status.",
        actorUserId,
      },
    });
  }
}
