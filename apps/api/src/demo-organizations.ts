// Fictional demo organizations. Fixed ids so the seed can upsert and the API can map a role to an organization.
// Until there is real sign-in, the web app's role switcher picks which of these is acting.
export const demoOrganizations = {
  supplier: { id: "00000000-0000-4000-8000-000000000001", name: "Gampaha Packaging", role: "SUPPLIER" },
  buyer: { id: "00000000-0000-4000-8000-000000000002", name: "Market Buyer", role: "BUYER" },
  "lender-a": { id: "00000000-0000-4000-8000-000000000003", name: "Lender A", role: "LENDER" },
  "lender-b": { id: "00000000-0000-4000-8000-000000000004", name: "Lender B", role: "LENDER" },
} as const;

export type DemoRole = keyof typeof demoOrganizations;

export const demoRoles = Object.keys(demoOrganizations) as DemoRole[];

export function isDemoRole(value: unknown): value is DemoRole {
  return typeof value === "string" && Object.hasOwn(demoOrganizations, value);
}

export function roleForOrganization(organizationId: string): DemoRole | null {
  return demoRoles.find((role) => demoOrganizations[role].id === organizationId) ?? null;
}

/**
 * Fictional bank accounts the buyer is told to pay. Copied into the payment instruction when it is issued.
 * `code` ends the payment reference, which the slip reader recognises as `INV-<invoice>-<code>`.
 */
export const lenderBankAccounts = {
  "lender-a": { bank: "Demo Commercial Bank", branch: "Colombo", account: "0042 0000 6901", code: "01" },
  "lender-b": { bank: "Demo Mercantile Bank", branch: "Colombo", account: "0042 0000 6902", code: "02" },
} as const;
