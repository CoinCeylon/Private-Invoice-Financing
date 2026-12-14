// Every InvoiceAction as a state change with checks, and the invoice upload.
// Who may act and from which status comes from `actionRules` (@invoice-veil/shared). The extra conditions and
// the messages mirror runAction in apps/web/src/lib/mock-api.ts, so the screens show the same messages as with
// the mock. Status changes are compare-and-set (invoice-store.ts `transition`): two requests can never both
// move an invoice out of the same status. Chain work runs through CardanoRegistry and MinimumValueProver.
import {
  actionRules, actionTypes, invoiceKey as invoiceKeyFor, isCurrency, isInvoiceAmountAllowed, lowConfidenceFields, randomHex32,
  RegistryError, signAndSubmit, slipResult, thresholdFor,
} from "@invoice-veil/shared";
import type {
  ActionType, Actor, ChainReceipt, CheckRequest, CheckResult, CommitmentFieldsV1, Currency, InvoiceExtraction, Money,
  ProofProgress, RegistryEntry, RegistryEventKind, StatusCode, ThresholdId, UnsignedTx,
} from "@invoice-veil/shared";
import { isPlatformEntry, roleForKeyHash } from "./chain.js";
import { decryptBankDetail } from "./auth.js";
import { commitmentOpens } from "./checks.js";
import type {
  CardanoAuthorization, InvoiceAction, InvoiceFields, LenderRole, PaymentInstruction, QuoteTerms, Role, SlipSource,
} from "./contract.js";
import { isLenderRole } from "./contract.js";
import { addDays, dayToDate, isoDay, isValidDay } from "./dates.js";
import { demoOrganizations } from "./demo-organizations.js";
import {
  alreadyFinanced, chainUnavailable, extractionFailed, forbidden, invalidInput, notFound, proofFailed, requireThat,
  wrongStatus,
} from "./errors.js";
import { ExtractionError } from "./extraction.js";
import type { UploadedFile } from "./extraction.js";
import { Prisma } from "./generated/prisma/client.js";
import type { InvoiceState } from "./invoice-store.js";
import { loadInvoice, transition } from "./invoice-store.js";
import { KeyedLock } from "./jobs.js";
import { offerFigures, validQuote } from "./offers.js";
import type { Services } from "./services.js";
import { sha256Hex } from "./uploads.js";
import { canDeleteBeforePledge, canView, isSelectedLender, paymentInstruction, pledgeConfirmed } from "./views.js";

/** The message for an action refused because of the role or the status (same as the mock). */
const refusals: Record<ActionType, string> = {
  "submit-for-review": "This invoice is no longer a supplier draft.",
  approve: "This invoice is no longer awaiting buyer review.",
  "generate-proof": "A proof can only be started once for an approved invoice.",
  list: "The proof must be confirmed before listing.",
  quote: "This listing is closed to new quotes.",
  "select-offer": "This offer is no longer available for selection.",
  "sign-pledge": "Only the selected lender can sign an eligible, unpledged invoice.",
  "send-advance": "Wait for the Cardano pledge to confirm before sending an advance.",
  "instruct-payment": "Payment instructions require a confirmed pledge and a sent advance.",
  "upload-slip": "A slip can only be uploaded for an open payment.",
  "correct-slip": "Only a mismatched uploaded slip can be corrected by the buyer.",
  "confirm-payment": "Only the recorded lender can confirm an open payment.",
  "report-not-received": "Only the recorded lender can report an open, unconfirmed transfer.",
  "send-balance": "Confirm the transfer before sending the balance.",
};

const amountMessage = "Enter a positive amount with no more than two decimal places.";
/** Invoice numbers: ASCII letters and digits, with spaces and - / . _ # between them (no invisible characters). */
const invoiceNumberPattern = /^[A-Za-z0-9][A-Za-z0-9 \-/._#]*$/;

// ---------------------------------------------------------------------------------------------------------------
// Parsing: the shape of the request. Value rules (ranges, matching amounts) are checked after the role and status.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const malformed = () => invalidInput("The action is not valid.");

function parseMoney(value: unknown): Money {
  if (!isRecord(value) || typeof value.minorUnits !== "number" || !isCurrency(value.currency)) throw malformed();
  return { minorUnits: value.minorUnits, currency: value.currency };
}

function parseFields(value: unknown): InvoiceFields {
  if (!isRecord(value) || typeof value.invoiceNumber !== "string" || typeof value.termDays !== "number") throw malformed();
  return { invoiceNumber: value.invoiceNumber, amount: parseMoney(value.amount), termDays: value.termDays };
}

function parseTerms(value: unknown): QuoteTerms {
  if (!isRecord(value)) throw malformed();
  const { advanceBps, feeBps, recourseBps } = value;
  if (typeof advanceBps !== "number" || typeof feeBps !== "number" || typeof recourseBps !== "number") throw malformed();
  return { advanceBps, feeBps, recourseBps };
}

function parseSlipSource(value: unknown): SlipSource {
  if (isRecord(value) && value.kind === "upload") return { kind: "upload" };
  throw malformed();
}

function parseCardanoAuthorization(value: unknown): CardanoAuthorization | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || typeof value.intentId !== "string" || !/^[0-9a-f-]{36}$/i.test(value.intentId) ||
      !Array.isArray(value.witnessSets) || value.witnessSets.length === 0 ||
      value.witnessSets.some((witness) => typeof witness !== "string" || !/^(?:[0-9a-f]{2})+$/i.test(witness))) {
    throw malformed();
  }
  return { intentId: value.intentId, witnessSets: value.witnessSets as string[] };
}

export function parseAction(value: unknown): InvoiceAction {
  if (!isRecord(value) || !actionTypes.some((type) => type === value.type)) throw invalidInput("Unknown action.");
  const type = value.type as ActionType;
  switch (type) {
    case "submit-for-review":
      return { type, fields: parseFields(value.fields) };
    case "approve":
      if (typeof value.acceptedTerms !== "boolean") throw malformed();
      return { type, amount: parseMoney(value.amount), acceptedTerms: value.acceptedTerms, cardano: parseCardanoAuthorization(value.cardano) };
    case "quote":
      return { type, terms: parseTerms(value.terms) };
    case "select-offer":
      if (typeof value.lender !== "string" || value.lender.length > 100) throw malformed();
      return { type, lender: value.lender };
    case "upload-slip":
      return { type, source: parseSlipSource(value.source) };
    case "correct-slip":
      if (!isRecord(value.amount) || typeof value.reference !== "string" || value.reference.trim().length < 1 || value.reference.length > 160) throw malformed();
      return { type, amount: parseMoney(value.amount), reference: value.reference.trim() };
    case "sign-pledge":
      return { type, cardano: parseCardanoAuthorization(value.cardano) };
    case "send-balance":
      return { type, cardano: parseCardanoAuthorization(value.cardano) };
    case "confirm-payment": {
      const receipt = value.receipt;
      if (!isRecord(receipt) || typeof receipt.arrivalDate !== "string") throw malformed();
      return { type, receipt: { amount: parseMoney(receipt.amount), arrivalDate: receipt.arrivalDate } };
    }
    default:
      return { type };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Shared steps

function validAmount(amount: Money): boolean {
  return isCurrency(amount.currency) && Number.isSafeInteger(amount.minorUnits) && amount.minorUnits > 0;
}

function invoiceAmountMessage(currency: Currency): string {
  return currency === "LKR"
    ? "Enter an invoice amount from LKR 5,000.00 to LKR 100,000,000.00."
    : amountMessage;
}

function isActor(actor: Actor, role: Role, invoice: InvoiceState, organizationId?: string): boolean {
  switch (actor) {
    case "supplier":
      return role === "supplier" && invoice.supplierId === (organizationId ?? demoOrganizations.supplier.id);
    case "buyer":
      return role === "buyer" && invoice.buyerId === (organizationId ?? demoOrganizations.buyer.id);
    case "any-lender":
      return isLenderRole(role);
    case "selected-lender":
      return isSelectedLender(role, invoice, organizationId);
  }
}

/** Moves the invoice from its loaded status to `to`, with any other writes, in one transaction. */
async function commit(
  services: Services,
  invoice: InvoiceState,
  to: StatusCode,
  refused: string,
  write?: (tx: Prisma.TransactionClient) => Promise<unknown>,
  data: Prisma.InvoiceUpdateManyMutationInput = {},
): Promise<void> {
  await services.prisma.$transaction(async (tx) => {
    requireThat(await transition(tx, invoice.id, invoice.status, to, data), () => wrongStatus(refused));
    await write?.(tx);
  });
}

/**
 * Builds, signs and submits. With `pending`, the transaction is stored as a pending chain event before it is
 * sent (its id is known once built), so an uncertain submission outcome never loses the id: the indexer confirms
 * the event if the transaction landed. A definite refusal removes the pending event again.
 */
async function submit(
  services: Services, build: () => Promise<UnsignedTx>, signers: Role[],
  pending?: { invoice: InvoiceState; kind: RegistryEventKind; invoiceKey: string },
): Promise<ChainReceipt> {
  const tx = await build();
  if (pending) {
    await services.prisma.$transaction((db) => recordSubmitted(db, pending.invoice, pending.kind, tx.txId, pending.invoiceKey));
  }
  try {
    return await signAndSubmit(services.chain.registry, tx, signers.map((role) => services.chain.signer(role)));
  } catch (error) {
    const uncertain = error instanceof RegistryError && error.code === "submit-failed";
    if (pending && !uncertain) {
      await services.prisma.chainEvent.deleteMany({ where: { txId: tx.txId, kind: pending.kind, blockTime: null } });
    }
    throw error;
  }
}

function chainFailure(error: unknown, doing: string): never {
  if (error instanceof RegistryError) {
    console.warn(`Cardano could not ${doing} (${error.code}): ${error.message}`, error.detail ?? "");
    throw chainUnavailable(`Cardano could not ${doing}. Try again.`);
  }
  throw error;
}

/** Stores a submitted transaction as pending; the indexer confirms it when it appears on chain. */
async function recordSubmitted(
  tx: Prisma.TransactionClient, invoice: InvoiceState, kind: RegistryEventKind, txId: string, invoiceKey: string,
): Promise<void> {
  await tx.chainEvent.upsert({
    where: { txId_kind: { txId, kind } },
    create: { invoiceId: invoice.id, network: "CARDANO", kind, txId, invoiceKey },
    update: { invoiceId: invoice.id },
  });
}

/** With the fake chain the event is already there, so the action's chain entry is confirmed straight away. */
async function syncIndexer(services: Services): Promise<void> {
  try {
    await services.indexer.sync();
  } catch (error) {
    console.warn("The chain indexer could not run:", error);
  }
}

function commitmentFields(invoice: InvoiceState): CommitmentFieldsV1 | null {
  const { invoiceKey, dueDate, documentHash } = invoice;
  if (!invoiceKey || !dueDate || !documentHash) return null;
  return { invoiceKey, amountMinor: invoice.amountMinor, currency: invoice.currency, dueDate, documentHash };
}

function selectedOffer(invoice: InvoiceState): QuoteTerms {
  const offer = invoice.offers.find(({ lender }) => lender === invoice.selectedLender);
  if (!offer) throw new Error(`Invoice ${invoice.reference} has no selected offer.`);
  return offer;
}

// ---------------------------------------------------------------------------------------------------------------
// The approval check (advisory: the buyer decides the approved amount; the result is kept for the record)

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function safeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

type CheckLine = { description: string; quantity: string; unit_price_minor: number; amount_minor: number };

function lineItems(value: unknown): CheckLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): CheckLine[] => {
    if (!isRecord(item) || typeof item.description !== "string") return [];
    const unit = safeInteger(item.unit_price_minor);
    const amount = safeInteger(item.amount_minor);
    const quantity = typeof item.quantity === "number" || typeof item.quantity === "string" ? String(item.quantity) : null;
    return unit === null || amount === null || quantity === null
      ? []
      : [{ description: item.description, quantity, unit_price_minor: unit, amount_minor: amount }];
  });
}

function receiptLines(value: unknown): Array<{ description: string; quantity_received: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((line) => isRecord(line) && typeof line.description === "string" &&
    (typeof line.quantity_received === "string" || typeof line.quantity_received === "number")
    ? [{ description: line.description, quantity_received: String(line.quantity_received) }]
    : []);
}

/** The invoice as the supplier submitted it, against the buyer's own purchase order and delivery receipt. */
export function checkRequest(invoice: InvoiceState): CheckRequest {
  const extraction = invoice.invoiceDocument?.extraction ?? null;
  const read = extraction?.fields;
  const po = invoice.purchaseOrder;
  const receipt = po?.deliveryReceipt;
  return {
    invoice: {
      invoice_number: invoice.invoiceNumber,
      invoice_date: text(read?.invoice_date?.value),
      due_date: text(read?.due_date?.value),
      terms_days: invoice.termDays,
      currency: invoice.currency,
      subtotal_minor: safeInteger(read?.subtotal_minor?.value),
      tax_minor: safeInteger(read?.tax_minor?.value),
      total_minor: Number(invoice.amountMinor),
      po_reference: text(read?.po_reference?.value),
      line_items: lineItems(extraction?.line_items),
    },
    purchase_order: po ? {
      reference: po.reference, currency: po.currency, total_minor: Number(po.amountMinor), line_items: lineItems(po.lineItems),
    } : null,
    delivery_receipt: receipt ? { reference: receipt.reference, lines: receiptLines(receipt.lines) } : null,
  };
}

async function runCheck(services: Services, invoice: InvoiceState): Promise<CheckResult | null> {
  try {
    return await services.extraction.checkInvoice(checkRequest(invoice));
  } catch (error) {
    console.warn(`Invoice check skipped for ${invoice.reference}:`, error instanceof Error ? error.message : error);
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Actions

async function submitForReview(services: Services, invoice: InvoiceState, fields: InvoiceFields, refused: string) {
  requireThat(validAmount(fields.amount) && isInvoiceAmountAllowed(fields.amount), () => invalidInput(invoiceAmountMessage(fields.amount.currency)));
  const invoiceNumber = fields.invoiceNumber.trim();
  requireThat(invoiceNumber.length > 0 && fields.invoiceNumber.length <= 50,
    () => invalidInput("Enter an invoice number up to 50 characters."));
  // The registry key hashes the number (docs/interfaces.md § 1). Invisible or lookalike characters would give a
  // duplicate of a real invoice a new key while it looks identical to the buyer, so only plain printable ASCII
  // (letters, digits, spaces and common punctuation) is accepted.
  requireThat(invoiceNumberPattern.test(invoiceNumber),
    () => invalidInput("Use only letters A-Z, digits, spaces and the characters - / . _ # in the invoice number."));
  requireThat(Number.isInteger(fields.termDays) && fields.termDays >= 1 && fields.termDays <= 365,
    () => invalidInput("Enter a payment term between 1 and 365 days."));
  await commit(services, invoice, "AWAITING_BUYER_REVIEW", refused, undefined, {
    invoiceNumber,
    amountMinor: BigInt(fields.amount.minorUnits),
    currency: fields.amount.currency,
    termDays: fields.termDays,
  });
}

interface Registration {
  amountMinor: bigint;
  currency: Currency;
  dueDate: string;
  documentHash: string;
  salt: string;
  commitment: string;
  /** Set when the record was linked to an entry that already existed. */
  entry: RegistryEntry | null;
  /** Set when this approval registered the invoice. */
  txId: string | null;
}

type Committed = Omit<Registration, "entry" | "txId">;

/** The committed fields as a version row (invoice_versions), so every registration and amendment is on record. */
async function saveVersion(
  db: Prisma.TransactionClient | Services["prisma"], invoice: InvoiceState, version: number, committed: Committed,
): Promise<void> {
  const data = {
    invoiceNumber: invoice.invoiceNumber ?? "", amountMinor: committed.amountMinor, currency: committed.currency,
    dueDate: dayToDate(committed.dueDate), documentHash: committed.documentHash, salt: committed.salt,
    commitment: committed.commitment,
  };
  await db.invoiceVersion.upsert({
    where: { invoiceId_version: { invoiceId: invoice.id, version } },
    create: { invoiceId: invoice.id, version, ...data },
    update: data,
  });
}

/**
 * The supplier whose record registered `commitment` (the earliest approved record or saved version holding it),
 * or null when no record here holds it, as for an entry registered outside this API.
 */
async function commitmentOwner(services: Services, commitment: string): Promise<string | null> {
  const { prisma } = services;
  const record = await prisma.invoice.findFirst({ where: { commitment }, orderBy: { createdAt: "asc" }, select: { supplierId: true } });
  if (record) return record.supplierId;
  const version = await prisma.invoiceVersion.findFirst({
    where: { commitment }, orderBy: { createdAt: "asc" }, select: { invoice: { select: { supplierId: true } } },
  });
  return version?.invoice.supplierId ?? null;
}

/**
 * The fields and salt that open `commitment`: from the approved record holding it, else from a version row.
 * Only records of `supplierId` are read, so one supplier never takes over another supplier's committed fields.
 */
async function committedFieldsOf(services: Services, commitment: string, supplierId: string): Promise<Committed | null> {
  const { prisma } = services;
  const approved = await prisma.invoice.findFirst({
    where: { commitment, supplierId, salt: { not: null }, documentHash: { not: null }, dueDate: { not: null } },
    orderBy: { createdAt: "asc" },
  });
  if (approved?.salt && approved.documentHash && approved.dueDate && isCurrency(approved.currency)) {
    return {
      amountMinor: approved.amountMinor, currency: approved.currency, dueDate: isoDay(approved.dueDate),
      documentHash: approved.documentHash, salt: approved.salt, commitment,
    };
  }
  // Saved before submitting, for an approval that failed between submitting and saving (see approve).
  const version = await prisma.invoiceVersion.findFirst({ where: { commitment, invoice: { supplierId } }, orderBy: { createdAt: "asc" } });
  if (version?.salt && isCurrency(version.currency)) {
    return {
      amountMinor: version.amountMinor, currency: version.currency, dueDate: isoDay(version.dueDate),
      documentHash: version.documentHash, salt: version.salt, commitment,
    };
  }
  return null;
}

/**
 * The invoice is already on Cardano (same buyer and invoice number, so the same key). The record is linked to that
 * entry and takes over the committed fields of the record that registered it, so it opens the same commitment:
 * it is the same invoice. A second pledge is then refused by the validator itself (docs/interfaces.md § 1).
 * The same path makes a retried approval safe after a failure between submitting and saving.
 *
 * Only the same supplier's invoice may be linked. The key has no supplier in it (docs/interfaces.md § 1), so another
 * supplier's invoice with the same number for this buyer has the same key: linking it would copy that supplier's
 * private amount, due date and salt onto this record. Such an approval is refused instead.
 *
 * Only an entry that names the platform's own supplier and buyer keys is ours. Anyone can mint an entry for any
 * key (the mint policy does not enforce uniqueness), so an entry with other parties is refused, never linked.
 */
async function linkToEntry(
  services: Services, invoice: InvoiceState, entry: RegistryEntry, approved: Omit<Committed, "salt" | "commitment">,
): Promise<Registration> {
  requireThat(isPlatformEntry(services.chain, entry), () => wrongStatus(
    "Another party has registered this invoice number on Cardano. Check the invoice number with the buyer.",
  ));
  const owner = await commitmentOwner(services, entry.commitment);
  requireThat(owner === null || owner === invoice.supplierId, () => wrongStatus(
    "Another supplier has already registered this invoice number with this buyer. Check the invoice number.",
  ));
  let committed = await committedFieldsOf(services, entry.commitment, invoice.supplierId);
  if (!committed) {
    // Registered outside this API: keep this record's own fields. The lender's checks will not pass for it.
    const salt = randomHex32();
    const commitment = await services.chain.prover.computeCommitment({ invoiceKey: entry.invoiceKey, ...approved }, salt);
    committed = { ...approved, salt, commitment };
  }
  return { ...committed, entry, txId: null };
}

async function approve(services: Services, invoice: InvoiceState, action: Extract<InvoiceAction, { type: "approve" }>, refused: string) {
  const { prisma, chain } = services;
  requireThat(action.acceptedTerms, () => invalidInput("Accept the late-payment terms before signing."));
  requireThat(validAmount(action.amount) && isInvoiceAmountAllowed(action.amount), () => invalidInput(invoiceAmountMessage(action.amount.currency)));
  requireThat(action.amount.currency === invoice.currency, () => invalidInput("The currency must match the invoice."));
  const { invoiceNumber, invoiceDocument } = invoice;
  requireThat(invoiceNumber && invoiceDocument, () => wrongStatus("The invoice has no confirmed number or document."));

  const stored = await prisma.document.findUniqueOrThrow({ where: { id: invoiceDocument.id }, select: { content: true } });
  const approved = {
    amountMinor: BigInt(action.amount.minorUnits),
    currency: invoice.currency,
    dueDate: addDays(isoDay(services.now()), invoice.termDays),
    documentHash: sha256Hex(stored.content),
  };
  const key = await invoiceKeyFor(invoice.buyerId, invoiceNumber);
  const check = runCheck(services, invoice);

  let existing: RegistryEntry | null;
  try {
    existing = await chain.registry.getEntry(key);
  } catch (error) {
    chainFailure(error, "read the invoice registry");
  }

  let registration: Registration;
  if (existing) {
    registration = await linkToEntry(services, invoice, existing, approved);
  } else {
    const salt = randomHex32();
    const commitment = await chain.prover.computeCommitment({ invoiceKey: key, ...approved }, salt);
    // Saved before submitting, so a retry after a failure between submit and save can find it (linkToEntry).
    await saveVersion(prisma, invoice, 0, { ...approved, salt, commitment });
    try {
      const receipt = await submit(services, () => chain.registry.register({
        invoiceKey: key, commitment, supplier: chain.keyHashes.supplier, buyer: chain.keyHashes.buyer,
      }), ["buyer"], { invoice, kind: "registered", invoiceKey: key });
      registration = { ...approved, salt, commitment, entry: null, txId: receipt.txId };
    } catch (error) {
      if (!(error instanceof RegistryError && error.code === "already-registered")) chainFailure(error, "register the invoice");
      const entry = await chain.registry.getEntry(key);
      if (!entry) chainFailure(error, "register the invoice");
      registration = await linkToEntry(services, invoice, entry, approved);
    }
  }

  const checkResult = await check;
  await commit(services, invoice, "AVAILABLE", refused, async (tx) => {
    // Again inside the status change: if two approvals raced, the version row matches the one that won.
    await saveVersion(tx, invoice, registration.entry?.version ?? 0, registration);
    if (registration.txId) await recordSubmitted(tx, invoice, "registered", registration.txId, key);
  }, {
    amountMinor: registration.amountMinor,
    currency: registration.currency,
    dueDate: dayToDate(registration.dueDate),
    invoiceKey: key,
    documentHash: registration.documentHash,
    salt: registration.salt,
    commitment: registration.commitment,
    checkResult: checkResult ? (checkResult as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
    ...(registration.entry ? { registryState: registration.entry.state, cardanoUtxoRef: registration.entry.utxoRef } : {}),
  });
  await syncIndexer(services);
}

/** Runs the Midnight proof after the request has answered; the web app polls the stages. */
async function prove(
  services: Services, invoiceId: string, fields: CommitmentFieldsV1, salt: string, commitment: string, thresholdId: ThresholdId,
): Promise<void> {
  const { prisma, chain } = services;
  let progress = Promise.resolve();
  const onProgress = (stage: ProofProgress) => {
    progress = progress
      .then(async () => {
        await prisma.invoice.updateMany({ where: { id: invoiceId, proofStage: { not: "complete" } }, data: { proofStage: stage } });
      })
      .catch((error: unknown) => console.warn("Could not store proof progress:", error));
  };
  try {
    const receipt = await chain.prover.prove(commitment, fields, salt, thresholdId, onProgress);
    await progress;
    await prisma.$transaction(async (tx) => {
      await tx.invoice.update({ where: { id: invoiceId }, data: { proofStage: "complete", proofTxId: receipt.txId } });
      await transition(tx, invoiceId, "AVAILABLE", "ELIGIBLE");
      await tx.chainEvent.upsert({
        where: { txId_kind: { txId: receipt.txId, kind: "proven" } },
        create: {
          invoiceId, network: "MIDNIGHT", kind: "proven", txId: receipt.txId, invoiceKey: fields.invoiceKey,
          blockTime: new Date(receipt.provenAt),
        },
        update: { blockTime: new Date(receipt.provenAt) },
      });
    });
  } catch (error) {
    await progress;
    console.warn("The minimum-value proof failed:", error instanceof Error ? error.message : error);
    // Back to "not started", so the supplier can try again.
    await prisma.invoice.updateMany({
      where: { id: invoiceId, proofStage: { not: "complete" } }, data: { proofStage: null, proofThresholdId: null },
    });
  }
}

async function generateProof(services: Services, invoice: InvoiceState, refused: string) {
  requireThat(invoice.proofStage === null, () => wrongStatus(refused));
  const threshold = thresholdFor(invoice.currency);
  requireThat(invoice.amountMinor >= threshold.minimumMinor,
    () => proofFailed("The approved amount is below the minimum required for proof."));
  const fields = commitmentFields(invoice);
  const { salt, commitment } = invoice;
  requireThat(fields && salt && commitment, () => wrongStatus(refused));
  const { count } = await services.prisma.invoice.updateMany({
    where: { id: invoice.id, status: "AVAILABLE", proofStage: null },
    data: { proofStage: "syncing", proofThresholdId: threshold.id },
  });
  requireThat(count === 1, () => wrongStatus(refused));
  services.jobs.run(`proof ${invoice.reference}`, () => prove(services, invoice.id, fields, salt, commitment, threshold.id));
}

async function quote(services: Services, role: LenderRole, organizationId: string, invoice: InvoiceState, terms: QuoteTerms, refused: string) {
  requireThat(validQuote(terms),
    () => invalidInput("Enter valid quote percentages. Advance and fee together cannot exceed 100%."));
  const lenderId = organizationId;
  await commit(services, invoice, "OFFERS_RECEIVED", refused, async (tx) => {
    const listing = await tx.listing.upsert({ where: { invoiceId: invoice.id }, create: { invoiceId: invoice.id }, update: {} });
    const sealed = { advanceBps: terms.advanceBps, feeBps: terms.feeBps, recourseBps: terms.recourseBps };
    await tx.offer.upsert({
      where: { listingId_lenderId: { listingId: listing.id, lenderId } },
      create: { listingId: listing.id, lenderId, ...sealed },
      update: sealed,
    });
  });
}

async function selectOffer(services: Services, invoice: InvoiceState, lender: string, refused: string) {
  const chosen = invoice.offers.find((offer) => offer.lender === lender);
  const listingId = invoice.listingId;
  requireThat(chosen && listingId && invoice.selectedLender === null, () => wrongStatus(refused));
  await commit(services, invoice, "OFFER_SELECTED", refused, async (tx) => {
    const { count } = await tx.listing.updateMany({
      where: { id: listingId, selectedOfferId: null },
      data: { selectedOfferId: chosen.id, selectedAt: services.now() },
    });
    requireThat(count === 1, () => wrongStatus(refused));
  });
}

async function signPledge(services: Services, role: LenderRole, invoice: InvoiceState, refused: string) {
  const { chain, prisma } = services;
  const key = invoice.invoiceKey;
  requireThat(invoice.proofStage === "complete" && key, () => wrongStatus(refused));
  requireThat(await commitmentOpens(chain, prisma, invoice),
    () => proofFailed("The invoice documents do not match the commitment registered on Cardano."));

  let receipt: ChainReceipt;
  try {
    // No state check here: a second pledge must be refused by the validator itself (docs/interfaces.md § 3).
    receipt = await submit(services, () => chain.registry.pledge(key, chain.keyHashes[role]), ["supplier", role],
      { invoice, kind: "pledged", invoiceKey: key });
  } catch (error) {
    if (error instanceof RegistryError && error.code === "script-rejected") {
      throw alreadyFinanced("Cardano rejected the pledge because this invoice is already financed.");
    }
    if (error instanceof RegistryError && error.code === "not-found") {
      throw wrongStatus("This invoice is not registered on Cardano.");
    }
    chainFailure(error, "record the pledge");
  }
  await commit(services, invoice, "PLEDGED", refused, (tx) => recordSubmitted(tx, invoice, "pledged", receipt.txId, key));
  await syncIndexer(services);
}

async function sendAdvance(services: Services, role: LenderRole, organizationId: string, invoice: InvoiceState, refused: string) {
  requireThat(pledgeConfirmed(invoice), () => wrongStatus(refused));
  const { advance } = offerFigures(invoice.amountMinor, selectedOffer(invoice));
  await commit(services, invoice, "ADVANCE_PAID", refused, (tx) => tx.payment.create({
    data: {
      invoiceId: invoice.id, kind: "ADVANCE", fromId: organizationId, toId: invoice.supplierId,
      amountMinor: advance, currency: invoice.currency, sentAt: services.now(),
    },
  }));
}

/** Identifies the invoice and the payee organization in the transfer reference. */
function paymentReference(invoice: InvoiceState, lenderOrganizationId: string): string {
  return `INV-${invoice.reference.slice(-4)}-${lenderOrganizationId.replaceAll("-", "").slice(-6).toUpperCase()}`;
}

async function instructPayment(services: Services, invoice: InvoiceState, refused: string) {
  const { chain } = services;
  const { invoiceKey: key, dueDate } = invoice;
  requireThat(pledgeConfirmed(invoice) && key && dueDate, () => wrongStatus(refused));
  // The payee is whoever Cardano records, not what this database says.
  let entry: RegistryEntry | null;
  try {
    entry = await chain.registry.getEntry(key);
  } catch (error) {
    chainFailure(error, "read the recorded lender");
  }
  const chainPayee = roleForKeyHash(chain, entry?.state === "Pledged" ? entry.lender : null);
  const payeeId = invoice.selectedLender;
  requireThat(chainPayee && isLenderRole(chainPayee) && payeeId, () => wrongStatus("Cardano does not show a recorded lender for this invoice."));
  const account = await services.prisma.organization.findFirst({ where: { id: payeeId, role: "LENDER" } });
  requireThat(account?.bankName && account.bankBranch && account.bankAccount,
    () => wrongStatus("The selected lender has not provided complete bank details."));
  const data = {
    fromId: invoice.buyerId, toId: payeeId, amountMinor: invoice.amountMinor, currency: invoice.currency,
    bank: decryptBankDetail(account.bankName), branch: decryptBankDetail(account.bankBranch),
    account: decryptBankDetail(account.bankAccount), reference: paymentReference(invoice, payeeId),
    dueDate: dayToDate(dueDate),
  };
  await commit(services, invoice, "PAYMENT_INSTRUCTED", refused, (tx) => tx.payment.upsert({
    where: { invoiceId_kind: { invoiceId: invoice.id, kind: "BUYER_PAYMENT" } },
    create: { invoiceId: invoice.id, kind: "BUYER_PAYMENT", ...data },
    update: data,
  }));
}

interface SlipOutcome {
  result: "match" | "mismatch";
  amountMinor: bigint | null;
  reference: string | null;
  reasons: string[];
}

async function readUploadedSlip(services: Services, file: UploadedFile, instruction: PaymentInstruction): Promise<SlipOutcome> {
  try {
    const read = await services.extraction.extractSlip(file, {
      amount_minor: instruction.amount.minorUnits,
      currency: instruction.amount.currency,
      destination_account: instruction.account,
      reference: instruction.reference,
    });
    const amount = safeInteger(read.fields.amount_minor?.value);
    return {
      result: slipResult(read.match),
      amountMinor: amount === null ? null : BigInt(amount),
      reference: text(read.fields.reference?.value),
      reasons: read.match?.reasons.map(({ message }) => message) ?? ["The slip was not compared with the payment instruction."],
    };
  } catch (error) {
    const reason = error instanceof ExtractionError && error.kind === "unreadable"
      ? `The slip could not be read: ${error.message}`
      : "The slip could not be checked automatically. Upload it again, or ask the lender to confirm the payment.";
    return { result: "mismatch", amountMinor: null, reference: null, reasons: [reason] };
  }
}

/** Reads the slip after the request has answered and stores the match; a match moves the payment forward. */
async function checkSlip(
  services: Services, invoiceId: string, paymentId: string, documentId: string, outcome: Promise<SlipOutcome>,
): Promise<void> {
  const { result, amountMinor, reference, reasons } = await outcome;
  await services.prisma.$transaction(async (tx) => {
    const { count } = await tx.payment.updateMany({
      where: { id: paymentId, slipDocumentId: documentId, slipResult: "pending" },
      data: {
        slipResult: result, slipAmountMinor: amountMinor, slipReference: reference, slipReasons: reasons,
        ...(result === "match" ? { sentAt: services.now() } : {}),
      },
    });
    if (count === 1 && result === "match") await transition(tx, invoiceId, "SLIP_UPLOADED", "PAID_BY_BUYER_AWAITING_LENDER");
  });
}

async function uploadSlip(services: Services, invoice: InvoiceState, source: SlipSource, upload: UploadedFile | null, refused: string) {
  const payment = invoice.buyerPayment;
  const instruction = paymentInstruction(invoice);
  requireThat(payment && instruction, () => wrongStatus("Payment instructions must be issued before uploading a slip."));
  requireThat(!payment.arrivedOn, () => wrongStatus(refused));
  requireThat(payment.slip.result !== "pending", () => wrongStatus("A slip is already being checked."));
  requireThat(source.kind === "upload" && upload, () => invalidInput("Attach the transfer slip as the file field."));
  const file = upload!;
  const documentId = await services.prisma.$transaction(async (tx) => {
    requireThat(await transition(tx, invoice.id, invoice.status, "SLIP_UPLOADED"), () => wrongStatus(refused));
    const document = await tx.document.create({
      data: {
        invoiceId: invoice.id, kind: "SLIP", fileName: file.name, contentType: file.contentType,
        sizeBytes: file.bytes.length, sha256: sha256Hex(file.bytes), content: file.bytes, uploadedById: invoice.buyerId,
      },
    });
    const { count } = await tx.payment.updateMany({
      where: { id: payment.id, arrivedOn: null, OR: [{ slipResult: null }, { slipResult: { not: "pending" } }] },
      data: { slipDocumentId: document.id, slipResult: "pending", slipAmountMinor: null, slipReference: null, slipReasons: [] },
    });
    requireThat(count === 1, () => wrongStatus("A slip is already being checked."));
    return document.id;
  });

  const outcome = readUploadedSlip(services, file, instruction);
  services.jobs.run(`slip ${invoice.reference}`, () => checkSlip(services, invoice.id, payment.id, documentId, outcome));
}

async function correctSlip(
  services: Services, invoice: InvoiceState, amount: Money, reference: string, refused: string,
) {
  const payment = invoice.buyerPayment;
  const instruction = paymentInstruction(invoice);
  requireThat(payment && instruction && payment.slip.documentId, () => wrongStatus("Upload a slip before correcting its details."));
  requireThat(!payment.arrivedOn && payment.slip.result === "mismatch", () => wrongStatus(refused));
  requireThat(validAmount(amount), () => invalidInput(amountMessage));
  requireThat(amount.currency === instruction.amount.currency && reference.length <= 160, () => invalidInput("Enter the instructed currency and a valid payment reference."));
  const normalized = (value: string) => value.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const matches = amount.minorUnits === instruction.amount.minorUnits && normalized(reference).includes(normalized(instruction.reference));
  const reasons = matches ? ["Buyer corrected the amount and reference after reviewing the slip."] :
    ["Buyer correction still does not match the payment instruction. The lender must verify receipt." ];
  await services.prisma.$transaction(async (tx) => {
    const { count } = await tx.payment.updateMany({
      where: { id: payment.id, slipDocumentId: payment.slip.documentId, slipResult: "mismatch", arrivedOn: null },
      data: { slipResult: matches ? "match" : "mismatch", slipAmountMinor: BigInt(amount.minorUnits), slipReference: reference, slipReasons: reasons,
        ...(matches ? { sentAt: services.now() } : {}) },
    });
    requireThat(count === 1, () => wrongStatus("The slip changed while it was being corrected."));
    if (matches) await transition(tx, invoice.id, "SLIP_UPLOADED", "PAID_BY_BUYER_AWAITING_LENDER");
  });
}

async function confirmPayment(
  services: Services, invoice: InvoiceState, receipt: { amount: Money; arrivalDate: string }, refused: string,
) {
  const payment = invoice.buyerPayment;
  const instruction = paymentInstruction(invoice);
  requireThat(payment && instruction, () => wrongStatus("Payment instructions are required to confirm a transfer."));
  requireThat(!payment.arrivedOn, () => wrongStatus(refused));
  requireThat(payment.slip.result !== "pending", () => wrongStatus("Wait for the slip check to finish."));
  requireThat(validAmount(receipt.amount), () => invalidInput(amountMessage));
  requireThat(receipt.amount.currency === instruction.amount.currency &&
    receipt.amount.minorUnits === instruction.amount.minorUnits,
  () => invalidInput("The amount received must match the payment instruction."));
  requireThat(isValidDay(receipt.arrivalDate) && receipt.arrivalDate <= isoDay(services.now()),
    () => invalidInput("Enter a valid arrival date on or before today."));
  await commit(services, invoice, "PAYMENT_CONFIRMED", refused, async (tx) => {
    const { count } = await tx.payment.updateMany({
      where: { id: payment.id, arrivedOn: null },
      data: { arrivedOn: dayToDate(receipt.arrivalDate), confirmedAt: services.now() },
    });
    requireThat(count === 1, () => wrongStatus(refused));
  });
}

async function reportNotReceived(services: Services, invoice: InvoiceState, refused: string) {
  const payment = invoice.buyerPayment;
  requireThat(payment && !payment.arrivedOn && payment.slip.result !== "pending", () => wrongStatus(refused));
  await commit(services, invoice, "DISPUTED", refused);
}

async function sendBalance(services: Services, role: LenderRole, organizationId: string, invoice: InvoiceState, refused: string) {
  const { chain } = services;
  const key = invoice.invoiceKey;
  requireThat(key, () => wrongStatus(refused));
  const { balance } = offerFigures(invoice.amountMinor, selectedOffer(invoice));
  let receipt: ChainReceipt;
  try {
    receipt = await submit(services, () => chain.registry.close(key), [role], { invoice, kind: "closed", invoiceKey: key });
  } catch (error) {
    if (error instanceof RegistryError && error.code === "script-rejected") {
      throw wrongStatus("Cardano refused to close this invoice.");
    }
    chainFailure(error, "close the invoice");
  }
  await commit(services, invoice, "BALANCE_SENT", refused, async (tx) => {
    await tx.payment.create({
      data: {
        invoiceId: invoice.id, kind: "BALANCE", fromId: organizationId, toId: invoice.supplierId,
        amountMinor: balance, currency: invoice.currency, sentAt: services.now(),
      },
    });
    await recordSubmitted(tx, invoice, "closed", receipt.txId, key);
  });
  // The confirmed close moves Balance sent to Closed (indexer.ts).
  await syncIndexer(services);
}

/** Actions on one invoice run one at a time (see KeyedLock); the status compare-and-set backs this up. */
const invoiceLocks = new KeyedLock();

/** Reruns the configured extraction service against a supplier's stored draft invoice. */
export function rerunInvoiceExtraction(services: Services, reference: string, supplierId: string): Promise<InvoiceFields> {
  return invoiceLocks.run(reference, async () => {
    const invoice = await loadInvoice(services.prisma, reference);
    if (!invoice || invoice.supplierId !== supplierId) throw notFound();
    requireThat(invoice.status === "DRAFT", () => wrongStatus("Extraction can only be rerun on a draft invoice."));
    const document = await services.prisma.document.findFirst({
      where: { invoiceId: invoice.id, kind: "INVOICE" },
      select: { id: true, fileName: true, contentType: true, content: true },
    });
    requireThat(document, () => wrongStatus("The original invoice document is unavailable."));

    let extraction: InvoiceExtraction;
    try {
      extraction = await services.extraction.extractInvoice({
        name: document.fileName,
        contentType: document.contentType,
        bytes: new Uint8Array(document.content),
      });
    } catch (error) {
      if (error instanceof ExtractionError && error.kind === "unreadable") throw invalidInput(error.message);
      if (error instanceof ExtractionError) throw extractionFailed("The extraction service is unavailable. Try again later.");
      throw error;
    }

    const read = extraction.fields;
    const currency = isCurrency(read.currency?.value) ? read.currency.value : "LKR";
    const total = safeInteger(read.total_minor?.value);
    const term = safeInteger(read.terms_days?.value);
    const fields: InvoiceFields = {
      invoiceNumber: text(read.invoice_number?.value)?.trim().slice(0, 50) ?? "",
      amount: { minorUnits: total !== null && total > 0 ? total : 0, currency },
      termDays: term !== null && term >= 1 && term <= 365 ? term : 0,
    };

    await services.prisma.$transaction(async (tx) => {
      const current = await tx.invoice.findFirst({ where: { id: invoice.id, supplierId, status: "DRAFT" }, select: { id: true } });
      requireThat(current, () => wrongStatus("Extraction can only be rerun on a draft invoice."));
      await tx.document.update({
        where: { id: document.id },
        data: {
          extraction: extraction as unknown as Prisma.InputJsonValue,
          lowConfidence: [...flaggedFields(extraction)],
        },
      });
      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          invoiceNumber: fields.invoiceNumber || null,
          currency: fields.amount.currency,
          amountMinor: BigInt(fields.amount.minorUnits),
          termDays: fields.termDays,
        },
      });
    });
    return fields;
  });
}

/** Withdraws an unpledged invoice, cancelling its still-available Cardano entry before erasing its documents. */
export function deleteInvoiceBeforePledge(services: Services, reference: string, supplierId: string): Promise<void> {
  return invoiceLocks.run(reference, async () => {
    const invoice = await loadInvoice(services.prisma, reference);
    if (!invoice || invoice.supplierId !== supplierId) throw notFound();
    requireThat(canDeleteBeforePledge(invoice), () => wrongStatus(
      "This invoice cannot be deleted after the lender starts the pledge process or while chain activity is pending.",
    ));
    requireThat(!invoice.proofStage || invoice.proofStage === "complete", () => wrongStatus(
      "Wait for the invoice proof to finish before deleting it.",
    ));
    requireThat(!invoice.advance && !invoice.buyerPayment && !invoice.balance, () => wrongStatus(
      "An invoice with a payment record cannot be deleted.",
    ));

    const { invoiceKey } = invoice;
    if (invoiceKey) {
      const anotherLiveInvoice = await services.prisma.invoice.findFirst({
        where: { invoiceKey, id: { not: invoice.id }, status: { not: "CANCELLED" } }, select: { id: true },
      });
      requireThat(!anotherLiveInvoice, () => wrongStatus(
        "This Cardano invoice key is shared by another active invoice and cannot be cancelled.",
      ));

      let entry: RegistryEntry | null;
      try {
        entry = await services.chain.registry.getEntry(invoiceKey);
      } catch (error) {
        chainFailure(error, "check the invoice before deleting it");
      }
      if (entry?.state === "Available") {
        let receipt: ChainReceipt;
        try {
          receipt = await submit(services, () => services.chain.registry.cancel(invoiceKey), ["buyer", "supplier"],
            { invoice, kind: "cancelled", invoiceKey });
        } catch (error) {
          if (error instanceof RegistryError && ["script-rejected", "not-found"].includes(error.code)) {
            throw wrongStatus("Cardano no longer shows this invoice as available. Refresh the invoice before trying again.");
          }
          chainFailure(error, "cancel the invoice");
        }
        await services.prisma.$transaction((tx) => recordSubmitted(tx, invoice, "cancelled", receipt.txId, invoiceKey));
        let confirmation: { confirmed: boolean; slot: number | null };
        try {
          confirmation = await services.chain.registry.awaitConfirmation(receipt.txId);
        } catch (error) {
          chainFailure(error, "confirm the invoice cancellation");
        }
        await syncIndexer(services);
        requireThat(confirmation.confirmed, () => wrongStatus(
          "The Cardano cancellation is pending. The invoice is still here; try again after it confirms.",
        ));
      } else if (entry?.state === "Cancelled") {
        await syncIndexer(services);
      } else if (entry) {
        throw wrongStatus("The invoice is no longer available to cancel on Cardano.");
      }
    }

    await services.prisma.$transaction(async (tx) => {
      const current = await tx.invoice.findFirst({
        where: {
          id: invoice.id, supplierId, status: { notIn: ["CANCELLED", "PLEDGED", "ADVANCE_PAID", "PAYMENT_INSTRUCTED",
            "SLIP_UPLOADED", "PAID_BY_BUYER_AWAITING_LENDER", "PAYMENT_CONFIRMED", "LATE", "DISPUTED", "BALANCE_SENT", "DEFAULTED", "CLOSED"] },
          payments: { none: {} },
          AND: [
            { chainEvents: { none: { network: "CARDANO", kind: "pledged" } } },
            { chainEvents: { none: { blockTime: null } } },
          ],
        },
        select: { id: true },
      });
      requireThat(current, () => wrongStatus("The invoice can no longer be deleted."));

      const listing = await tx.listing.findUnique({ where: { invoiceId: invoice.id }, select: { id: true } });
      if (listing) {
        await tx.listing.update({ where: { id: listing.id }, data: { selectedOfferId: null, selectedAt: null } });
        await tx.offer.deleteMany({ where: { listingId: listing.id } });
        await tx.listing.delete({ where: { id: listing.id } });
      }

      const documents = await tx.document.findMany({ where: { invoiceId: invoice.id }, select: { id: true } });
      const documentIds = documents.map(({ id }) => id);
      if (documentIds.length) {
        await tx.purchaseOrder.updateMany({ where: { documentId: { in: documentIds } }, data: { documentId: null } });
        await tx.deliveryReceipt.updateMany({ where: { documentId: { in: documentIds } }, data: { documentId: null } });
        await tx.payment.updateMany({ where: { slipDocumentId: { in: documentIds } }, data: { slipDocumentId: null } });
        await tx.document.deleteMany({ where: { id: { in: documentIds } } });
      }
      await tx.invoiceVersion.deleteMany({ where: { invoiceId: invoice.id } });
      await tx.invoiceStatusChange.deleteMany({ where: { invoiceId: invoice.id } });

      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          status: "CANCELLED", invoiceNumber: null, currency: "LKR", amountMinor: 0n, termDays: 0, dueDate: null,
          purchaseOrderId: null, checkResult: Prisma.DbNull, documentHash: null, salt: null,
          proofThresholdId: null, proofTxId: null, proofStage: null,
        },
      });
    });
  });
}

/**
 * Runs one action for a role. 404 when the invoice is missing or not visible to the role (never says which),
 * 403 when the role may not take this action, 409 when the invoice is not in a status that allows it.
 */
export function performAction(
  services: Services, role: Role, reference: string, action: InvoiceAction, file: UploadedFile | null = null,
  organizationId?: string,
): Promise<void> {
  return invoiceLocks.run(reference, () => runAction(services, role, reference, action, file, organizationId));
}

async function runAction(
  services: Services, role: Role, reference: string, action: InvoiceAction, file: UploadedFile | null,
  organizationId?: string,
): Promise<void> {
  const invoice = await loadInvoice(services.prisma, reference);
  if (!invoice || !canView(role, invoice, organizationId)) throw notFound();
  const rule = actionRules[action.type];
  const refused = refusals[action.type];
  requireThat(isActor(rule.actor, role, invoice, organizationId), () => forbidden(refused));
  requireThat(rule.from.includes(invoice.status), () => wrongStatus(refused));
  const lender = isLenderRole(role) ? role : null;

  switch (action.type) {
    case "submit-for-review":
      return submitForReview(services, invoice, action.fields, refused);
    case "approve":
      return approve(services, invoice, action, refused);
    case "generate-proof":
      return generateProof(services, invoice, refused);
    case "list":
      return commit(services, invoice, "LISTED", refused, (tx) =>
        tx.listing.upsert({ where: { invoiceId: invoice.id }, create: { invoiceId: invoice.id }, update: {} }));
    case "quote":
      return quote(services, lender as LenderRole, organizationId ?? demoOrganizations[lender as LenderRole].id, invoice, action.terms, refused);
    case "select-offer":
      return selectOffer(services, invoice, action.lender, refused);
    case "sign-pledge":
      return signPledge(services, lender as LenderRole, invoice, refused);
    case "send-advance":
      return sendAdvance(services, lender as LenderRole, organizationId ?? demoOrganizations[lender as LenderRole].id, invoice, refused);
    case "instruct-payment":
      return instructPayment(services, invoice, refused);
    case "upload-slip":
      return uploadSlip(services, invoice, action.source, file, refused);
    case "correct-slip":
      return correctSlip(services, invoice, action.amount, action.reference, refused);
    case "confirm-payment":
      return confirmPayment(services, invoice, action.receipt, refused);
    case "report-not-received":
      return reportNotReceived(services, invoice, refused);
    case "send-balance":
      return sendBalance(services, lender as LenderRole, organizationId ?? demoOrganizations[lender as LenderRole].id, invoice, refused);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Upload

interface Draft {
  file: UploadedFile;
  extraction: InvoiceExtraction;
}

function normaliseReference(reference: string): string {
  return reference.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

async function readInvoice(services: Services, file: UploadedFile): Promise<Draft> {
  try {
    return { file, extraction: await services.extraction.extractInvoice(file) };
  } catch (error) {
    if (error instanceof ExtractionError && error.kind === "unreadable") throw invalidInput(error.message);
    if (error instanceof ExtractionError) {
      throw extractionFailed("The extraction service is unavailable. Try again later.");
    }
    throw error;
  }
}

function flaggedFields(extraction: InvoiceExtraction) {
  try {
    return lowConfidenceFields(extraction);
  } catch {
    return ["invoiceNumber", "amount", "termDays"] as const;
  }
}

/** Next free platform reference for the year: INV-2026-0101, INV-2026-0102, ... */
async function nextReference(services: Services): Promise<string> {
  const prefix = `INV-${services.now().getUTCFullYear()}-`;
  const rows = await services.prisma.invoice.findMany({ where: { reference: { startsWith: prefix } }, select: { reference: true } });
  const used = rows.map(({ reference }) => Number(reference.slice(prefix.length))).filter(Number.isSafeInteger);
  return `${prefix}${String(Math.max(100, ...used) + 1).padStart(4, "0")}`;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/**
 * Stores an uploaded invoice for the authenticated supplier and selected buyer organization.
 */
export async function uploadInvoice(
  services: Services, role: Role, file: UploadedFile | null, supplierId: string, buyerId: string,
): Promise<string> {
  requireThat(role === "supplier", () => forbidden("Only a supplier can upload an invoice."));
  const { prisma } = services;
  requireThat(file, () => invalidInput("Upload an invoice document."));
  const supplier = await prisma.organization.findFirst({ where: { id: supplierId, role: "SUPPLIER" } });
  const buyer = await prisma.organization.findFirst({
    where: { id: buyerId, role: "BUYER", users: { some: { role: "BUYER", status: "ACTIVE" } } },
  });
  requireThat(supplier && buyer, () => invalidInput("Choose an active buyer organization."));
  const uploaded = await readInvoice(services, file);
  // Only this supplier's orders with this buyer: the reference comes from the supplier's own file.
  const orders = await prisma.purchaseOrder.findMany({ where: { buyerId, supplierId }, select: { id: true, reference: true } });

  for (let attempt = 1; ; attempt += 1) {
    const reference = await nextReference(services);
    const draft = uploaded;
    const read = draft.extraction.fields;
    const total = safeInteger(read.total_minor?.value);
    const term = safeInteger(read.terms_days?.value);
    const poReference = text(read.po_reference?.value);
    const order = poReference
      ? orders.find((candidate) => normaliseReference(candidate.reference) === normaliseReference(poReference))
      : undefined;
    try {
      await prisma.$transaction(async (tx) => {
        const invoice = await tx.invoice.create({
          data: {
            reference,
            invoiceNumber: text(read.invoice_number?.value)?.trim().slice(0, 50) ?? null,
            currency: isCurrency(read.currency?.value) ? read.currency.value : "LKR",
            amountMinor: BigInt(total !== null && total > 0 ? total : 0),
            termDays: term !== null && term >= 1 && term <= 365 ? term : 0,
            status: "DRAFT",
            supplierId,
            buyerId,
            purchaseOrderId: order?.id ?? null,
          },
        });
        await tx.document.create({
          data: {
            invoiceId: invoice.id, kind: "INVOICE", fileName: draft.file.name, contentType: draft.file.contentType,
            sizeBytes: draft.file.bytes.length, sha256: sha256Hex(draft.file.bytes), content: draft.file.bytes,
            extraction: draft.extraction as unknown as Prisma.InputJsonValue,
            lowConfidence: [...flaggedFields(draft.extraction)], uploadedById: supplierId,
          },
        });
        await tx.invoiceStatusChange.create({ data: { invoiceId: invoice.id, status: "DRAFT" } });
      });
      return reference;
    } catch (error) {
      // Two uploads took the same reference at once: take the next one.
      if (!isUniqueViolation(error) || attempt >= 5) throw error;
    }
  }
}
