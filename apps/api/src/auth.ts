import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Request, Response } from "express";
import type { AccountStatus, PrismaClient, UserAccount } from "./generated/prisma/client.js";
import { paymentKeyHashFromAddress } from "@invoice-veil/cardano-registry";
import { forbidden, invalidInput, notFound, requireThat } from "./errors.js";

const scrypt = promisify(scryptCb);
const sessionCookie = "invoice_veil_session";
const sessionLifetimeMs = 60 * 60 * 1_000;
const passwordMinLength = 12;

export type AccountWithOrganization = UserAccount & { organization: { id: string; name: string; role: string } | null };

export function publicAccount(account: AccountWithOrganization) {
  return {
    id: account.id,
    email: account.email,
    name: account.displayName,
    role: account.role,
    status: account.status,
    cardanoAddress: account.cardanoAddress,
    organization: account.organization ? { id: account.organization.id, name: account.organization.name } : null,
  };
}

/** Bind one CIP-30 Preprod address to the signed-in organization account. */
export async function bindCardanoWallet(prisma: PrismaClient, account: AccountWithOrganization, body: unknown) {
  const address = body && typeof body === "object" && typeof (body as { address?: unknown }).address === "string"
    ? (body as { address: string }).address.trim() : "";
  if (!/^addr_test1[0-9a-z]+$/.test(address)) throw invalidInput("Connect a valid Cardano Preprod wallet address.");
  let cardanoKeyHash: string;
  try {
    cardanoKeyHash = paymentKeyHashFromAddress(address);
  } catch {
    throw invalidInput("Connect a valid Shelley payment wallet on Cardano Preprod.");
  }
  try {
    const updated = await prisma.userAccount.update({
      where: { id: account.id }, data: { cardanoAddress: address, cardanoKeyHash }, include: { organization: true },
    });
    return publicAccount(updated);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      throw invalidInput("That Cardano wallet is already bound to another account.");
    }
    throw error;
  }
}

function cookieToken(req: Request): string | null {
  const cookies = req.headers.cookie?.split(";") ?? [];
  const item = cookies.map((part) => part.trim()).find((part) => part.startsWith(`${sessionCookie}=`));
  if (!item) return null;
  try {
    return decodeURIComponent(item.slice(sessionCookie.length + 1));
  } catch {
    return null;
  }
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function setCookie(res: Response, token: string) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${sessionCookie}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(sessionLifetimeMs / 1_000)}${secure}`);
}

export function clearAuthCookie(res: Response) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${sessionCookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

export async function accountForRequest(prisma: PrismaClient, req: Request): Promise<AccountWithOrganization | null> {
  const token = cookieToken(req);
  if (!token) return null;
  const session = await prisma.authSession.findUnique({ where: { tokenHash: tokenHash(token) }, include: { user: { include: { organization: true } } } });
  if (!session) return null;
  // Apply the one-hour absolute limit to older sessions too, which may have been created with a longer TTL.
  const expiresAt = Math.min(session.expiresAt.getTime(), session.createdAt.getTime() + sessionLifetimeMs);
  if (expiresAt <= Date.now()) {
    await prisma.authSession.delete({ where: { id: session.id } });
    return null;
  }
  if (session.user.status === "SUSPENDED") return null;
  return session.user;
}

export async function requireAccount(prisma: PrismaClient, req: Request): Promise<AccountWithOrganization> {
  const account = await accountForRequest(prisma, req);
  requireThat(account, () => forbidden("Sign in to continue."));
  return account!;
}

async function passwordHash(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64) as Buffer;
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

/** A real scrypt hash of a random secret: checked against when the email is unknown, and never matched. */
let unknownAccountHashValue: Promise<string> | undefined;
function unknownAccountHash(): Promise<string> {
  unknownAccountHashValue ??= passwordHash(randomBytes(32).toString("hex"));
  return unknownAccountHashValue;
}

async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [algorithm, saltHex, hashHex] = stored.split("$");
  if (algorithm !== "scrypt" || !/^[0-9a-f]{32}$/.test(saltHex ?? "") || !/^[0-9a-f]{128}$/.test(hashHex ?? "")) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length) as Buffer;
  return timingSafeEqual(expected, actual);
}

function text(value: unknown, maxLength: number): string | null {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maxLength
    ? value.trim()
    : null;
}

function email(value: unknown): string | null {
  const result = text(value, 254)?.toLowerCase();
  return result && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result) ? result : null;
}

function bankEncryptionKey(): Buffer {
  const value = process.env.BANK_DETAILS_ENCRYPTION_KEY?.trim() ?? "";
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    throw invalidInput("Lender registration is unavailable until BANK_DETAILS_ENCRYPTION_KEY is configured.");
  }
  return Buffer.from(value, "hex");
}

export function encryptBankDetail(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", bankEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptBankDetail(value: string): string {
  const [version, ivText, tagText, encryptedText] = value.split(".");
  if (version !== "v1" || !ivText || !tagText || !encryptedText) throw new Error("Invalid encrypted lender payout data.");
  const decipher = createDecipheriv("aes-256-gcm", bankEncryptionKey(), Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encryptedText, "base64url")), decipher.final()]).toString("utf8");
}

function password(value: unknown): string | null {
  return typeof value === "string" && value.length >= passwordMinLength && value.length <= 200 ? value : null;
}

async function newSession(prisma: PrismaClient, account: UserAccount, res: Response) {
  const token = randomBytes(32).toString("base64url");
  await prisma.authSession.create({ data: {
    tokenHash: tokenHash(token), userId: account.id, expiresAt: new Date(Date.now() + sessionLifetimeMs),
  } });
  setCookie(res, token);
}

export async function registerAccount(prisma: PrismaClient, body: unknown) {
  if (!body || typeof body !== "object") throw invalidInput("Enter your account details.");
  const value = body as Record<string, unknown>;
  const name = text(value.name, 120);
  const emailAddress = email(value.email);
  const orgName = text(value.organization, 160);
  const bankName = text(value.bankName, 120);
  const bankBranch = text(value.bankBranch, 120);
  const bankAccount = text(value.bankAccount, 64);
  const pass = password(value.password);
  const role = value.role;
  if (!name || !emailAddress || !orgName || !pass) throw invalidInput(`Enter a name, valid email, organization, and password of at least ${passwordMinLength} characters.`);
  if (role !== "SUPPLIER" && role !== "BUYER" && role !== "LENDER") throw invalidInput("Choose Supplier, Buyer, or Lender for a new account.");
  if (role === "LENDER" && (!bankName || !bankBranch || !bankAccount)) {
    throw invalidInput("Lender accounts need a bank name, branch, and account number for payment instructions.");
  }
  const organizationRole = role;
  // Checked before the (deliberately slow) password hash, so duplicates cost nothing.
  if (await prisma.userAccount.findUnique({ where: { email: emailAddress }, select: { id: true } })) {
    throw invalidInput("An account with this email already exists.");
  }
  // Suppliers choose a buyer by name: a second organization with an existing name in the same role could pose as
  // it (for example a copy of a real buyer that receives a supplier's invoice). Names are unique per role.
  if (await prisma.organization.findFirst({
    where: { role: organizationRole, name: { equals: orgName, mode: "insensitive" } }, select: { id: true },
  })) {
    throw invalidInput("An organization with this name is already registered. Ask a manager to add you to it.");
  }
  const hashedPassword = await passwordHash(pass);
  try {
    const account = await prisma.$transaction(async (tx) => {
      const organization = await tx.organization.create({ data: {
        name: orgName, role: organizationRole,
        ...(role === "LENDER" ? {
          bankName: encryptBankDetail(bankName!), bankBranch: encryptBankDetail(bankBranch!), bankAccount: encryptBankDetail(bankAccount!),
        } : {}),
      } });
      return tx.userAccount.create({ data: {
        email: emailAddress, displayName: name, passwordHash: hashedPassword, role,
        status: "PENDING", organizationId: organization.id,
      }, include: { organization: true } });
    }, { maxWait: 10_000, timeout: 15_000 });
    // Every organization account waits for a manager's approval, so there is no session yet.
    return publicAccount(account);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      throw invalidInput("An account with this email already exists.");
    }
    throw error;
  }
}

export async function login(prisma: PrismaClient, body: unknown, res: Response) {
  if (!body || typeof body !== "object") throw invalidInput("Enter your email and password.");
  const value = body as Record<string, unknown>;
  const emailAddress = email(value.email);
  const pass = typeof value.password === "string" ? value.password : "";
  const account = emailAddress ? await prisma.userAccount.findUnique({ where: { email: emailAddress }, include: { organization: true } }) : null;
  // Always run one password hash, so the response time does not reveal whether the email has an account.
  const matches = await passwordMatches(pass, account?.passwordHash ?? await unknownAccountHash());
  if (!account || !matches) throw forbidden("Email or password is incorrect.");
  if (account.status === "SUSPENDED") throw forbidden("This account has been suspended. Contact a manager.");
  if (account.status === "PENDING") throw forbidden("Your account is waiting for manager approval. You can sign in once it is approved.");
  await newSession(prisma, account, res);
  return publicAccount(account);
}

export async function logout(prisma: PrismaClient, req: Request, res: Response) {
  const token = cookieToken(req);
  if (token) await prisma.authSession.deleteMany({ where: { tokenHash: tokenHash(token) } });
  clearAuthCookie(res);
}

export async function bootstrapAdmin(prisma: PrismaClient, req: Request, res: Response, body: unknown) {
  const configured = process.env.ADMIN_BOOTSTRAP_TOKEN;
  const supplied = req.get("x-admin-bootstrap-token") ?? "";
  const configuredBytes = Buffer.from(configured ?? "");
  const suppliedBytes = Buffer.from(supplied);
  requireThat(configured && suppliedBytes.length === configuredBytes.length && timingSafeEqual(suppliedBytes, configuredBytes),
    () => forbidden("Admin bootstrap is unavailable or the token is invalid."));
  const adminCount = await prisma.userAccount.count({ where: { role: "ADMIN" } });
  requireThat(adminCount === 0, () => forbidden("An administrator already exists."));
  if (!body || typeof body !== "object") throw invalidInput("Enter administrator details.");
  const value = body as Record<string, unknown>;
  const name = text(value.name, 120);
  const emailAddress = email(value.email);
  const pass = password(value.password);
  if (!name || !emailAddress || !pass) throw invalidInput(`Enter a name, valid email, and password of at least ${passwordMinLength} characters.`);
  const account = await prisma.userAccount.create({ data: {
    email: emailAddress, displayName: name, passwordHash: await passwordHash(pass), role: "ADMIN", status: "ACTIVE",
  }, include: { organization: true } });
  await newSession(prisma, account, res);
  return publicAccount(account);
}

export async function adminAccounts(prisma: PrismaClient, actor: AccountWithOrganization) {
  requireThat(actor.role === "ADMIN" || actor.role === "MANAGER", () => forbidden("Managers or admins only."));
  return prisma.userAccount.findMany({
    where: actor.role === "MANAGER" ? { role: { in: ["SUPPLIER", "BUYER", "LENDER"] } } : {},
    include: { organization: true }, orderBy: { createdAt: "desc" },
  });
}

export async function managementSummary(prisma: PrismaClient, actor: AccountWithOrganization) {
  requireThat(actor.role === "ADMIN" || actor.role === "MANAGER", () => forbidden("Managers or admins only."));
  const [accountGroups, organizationGroups, invoiceGroups, paymentGroups, offers, documents, invoiceParticipation] = await Promise.all([
    prisma.userAccount.groupBy({ by: ["role", "status"], _count: { _all: true } }),
    prisma.organization.groupBy({ by: ["role"], _count: { _all: true } }),
    prisma.invoice.groupBy({
      by: ["status", "currency"], where: { status: { not: "CANCELLED" } },
      _count: { _all: true },
    }),
    prisma.payment.groupBy({ by: ["kind"], _count: { _all: true } }),
    prisma.offer.count(),
    prisma.document.count(),
    prisma.invoice.findMany({
      where: { status: { not: "CANCELLED" } },
      select: { id: true, supplierId: true, buyerId: true, listing: { select: { offers: { select: { lenderId: true } } } } },
    }),
  ]);
  const participationByRole = { SUPPLIER: 0, BUYER: 0, LENDER: 0 };
  const byOrganization = new Map<string, Set<string>>();
  for (const invoice of invoiceParticipation) {
    for (const [role, organizationId] of [["SUPPLIER", invoice.supplierId], ["BUYER", invoice.buyerId]] as const) {
      const participated = byOrganization.get(`${role}:${organizationId}`) ?? new Set<string>();
      participated.add(invoice.id);
      byOrganization.set(`${role}:${organizationId}`, participated);
    }
    for (const lenderId of new Set(invoice.listing?.offers.map((offer) => offer.lenderId) ?? [])) {
      const participated = byOrganization.get(`LENDER:${lenderId}`) ?? new Set<string>();
      participated.add(invoice.id);
      byOrganization.set(`LENDER:${lenderId}`, participated);
    }
  }
  for (const [key, invoices] of byOrganization) {
    const role = key.slice(0, key.indexOf(":")) as keyof typeof participationByRole;
    participationByRole[role] += invoices.size;
  }
  return {
    accounts: {
      total: accountGroups.reduce((sum, group) => sum + group._count._all, 0),
      active: accountGroups.filter((group) => group.status === "ACTIVE").reduce((sum, group) => sum + group._count._all, 0),
      pending: accountGroups.filter((group) => group.status === "PENDING").reduce((sum, group) => sum + group._count._all, 0),
      suspended: accountGroups.filter((group) => group.status === "SUSPENDED").reduce((sum, group) => sum + group._count._all, 0),
      byRole: accountGroups.map((group) => ({ role: group.role, status: group.status, count: group._count._all })),
    },
    organizations: {
      total: organizationGroups.reduce((sum, group) => sum + group._count._all, 0),
      byRole: organizationGroups.map((group) => ({ role: group.role, count: group._count._all })),
    },
    invoices: {
      total: invoiceGroups.reduce((sum, group) => sum + group._count._all, 0),
      participationByRole,
      groups: invoiceGroups.map((group) => ({
        status: group.status, currency: group.currency, count: group._count._all,
      })),
    },
    payments: {
      total: paymentGroups.reduce((sum, group) => sum + group._count._all, 0),
      groups: paymentGroups.map((group) => ({ kind: group.kind, count: group._count._all })),
    },
    offers,
    documents,
  };
}

export async function setAccountStatus(prisma: PrismaClient, actor: AccountWithOrganization, id: string, status: AccountStatus) {
  requireThat(actor.role === "ADMIN" || actor.role === "MANAGER", () => forbidden("Managers or admins only."));
  const target = await prisma.userAccount.findUnique({ where: { id } });
  if (!target) throw notFound("Account not found.");
  if (actor.role === "MANAGER") requireThat(target.role === "SUPPLIER" || target.role === "BUYER" || target.role === "LENDER",
    () => forbidden("Managers can only manage supplier, buyer, and lender accounts."));
  if (actor.role === "ADMIN") requireThat(target.role !== "ADMIN" || target.id !== actor.id,
    () => forbidden("You cannot change your own administrator account."));
  if (actor.role === "ADMIN") requireThat(target.role !== "ADMIN", () => forbidden("Admin accounts cannot be restricted here."));
  if (target.status === "PENDING") requireThat(status === "ACTIVE" || status === "SUSPENDED",
    () => invalidInput("A pending account must be approved or rejected."));
  const updated = await prisma.userAccount.update({ where: { id }, data: { status }, include: { organization: true } });
  if (status !== "ACTIVE") await prisma.authSession.deleteMany({ where: { userId: id } });
  return publicAccount(updated);
}

/** Approves every organization account that is still waiting. Managers and admins are never pending. */
export async function approvePendingAccounts(prisma: PrismaClient, actor: AccountWithOrganization) {
  requireThat(actor.role === "ADMIN" || actor.role === "MANAGER", () => forbidden("Managers or admins only."));
  const result = await prisma.userAccount.updateMany({
    where: { status: "PENDING", role: { in: ["SUPPLIER", "BUYER", "LENDER"] } }, data: { status: "ACTIVE" },
  });
  return { approved: result.count };
}

export async function createManager(prisma: PrismaClient, actor: AccountWithOrganization, body: unknown) {
  requireThat(actor.role === "ADMIN", () => forbidden("Only an admin can create managers."));
  if (!body || typeof body !== "object") throw invalidInput("Enter manager details.");
  const value = body as Record<string, unknown>;
  const name = text(value.name, 120);
  const emailAddress = email(value.email);
  const pass = password(value.password);
  if (!name || !emailAddress || !pass) throw invalidInput(`Enter a name, valid email, and password of at least ${passwordMinLength} characters.`);
  const account = await prisma.userAccount.create({ data: {
    email: emailAddress, displayName: name, passwordHash: await passwordHash(pass), role: "MANAGER", status: "ACTIVE",
  }, include: { organization: true } });
  return publicAccount(account);
}
