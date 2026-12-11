// Fixed identifiers used by isolated workflow tests and legacy fake-chain fixtures only.
export const demoOrganizations = {
  supplier: { id: "00000000-0000-4000-8000-000000000001", name: "Supplier test fixture", role: "SUPPLIER" },
  buyer: { id: "00000000-0000-4000-8000-000000000002", name: "Buyer test fixture", role: "BUYER" },
  "lender-a": { id: "00000000-0000-4000-8000-000000000003", name: "Lender test fixture A", role: "LENDER" },
  "lender-b": { id: "00000000-0000-4000-8000-000000000004", name: "Lender test fixture B", role: "LENDER" },
} as const;

export type DemoRole = keyof typeof demoOrganizations;

export const demoRoles = Object.keys(demoOrganizations) as DemoRole[];

export function isDemoRole(value: unknown): value is DemoRole {
  return typeof value === "string" && Object.hasOwn(demoOrganizations, value);
}

export function roleForOrganization(organizationId: string): DemoRole | null {
  return demoRoles.find((role) => demoOrganizations[role].id === organizationId) ?? null;
}
