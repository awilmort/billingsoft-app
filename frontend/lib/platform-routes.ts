/** The admin console's main section; its home page redirects here. */
export const ORGANIZATIONS_PATH = '/organizaciones';

/** Where one Organization's DGII certification is followed. */
export const organizationCertificationPath = (id: string) =>
  `${ORGANIZATIONS_PATH}/${encodeURIComponent(id)}/certificacion`;

/** What BillingSoft charges its Organizations: charges, payments, plans and prices. */
export const BILLING_PATH = '/facturacion';

/** Every Organization's open contingencies. */
export const CONTINGENCIES_PATH = '/contingencias';

/** The platform's alerts, services and availability. */
export const MONITORING_PATH = '/monitoreo';

/** Every Organization's onboarding steps. */
export const ONBOARDING_BOARD_PATH = '/incorporacion';
