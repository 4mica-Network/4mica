import { type ComponentType, createElement, lazy } from "react";
import { Navigate } from "react-router-dom";
import { type TranslatedModule, translated } from "@/i18n/manifest";

type PageLoader = () => Promise<ComponentType>;

const lazyPage = (module: TranslatedModule, load: PageLoader) => {
  const loadWithTranslations = translated(module, load);
  return Object.assign(
    lazy(() =>
      loadWithTranslations().then((component) => ({ default: component })),
    ),
    { preload: loadWithTranslations },
  );
};

const AccountSettings = lazyPage("pages/account", () =>
  import("@/pages/account").then((page) => page.AccountSettings),
);
const AgentAdvanced = lazyPage("pages/agent-advanced", () =>
  import("@/pages/agent-advanced").then((page) => page.AgentAdvanced),
);
const AgentDetail = lazyPage("pages/agent-detail", () =>
  import("@/pages/agent-detail").then((page) => page.AgentDetail),
);
const Agents = lazyPage("pages/agents", () =>
  import("@/pages/agents").then((page) => page.Agents),
);
const ApiDetail = lazyPage("pages/api-detail", () =>
  import("@/pages/api-detail").then((page) => page.ApiDetail),
);
const Apis = lazyPage("pages/apis", () =>
  import("@/pages/apis").then((page) => page.Apis),
);
const BusinessSettings = lazyPage("pages/business", () =>
  import("@/pages/business").then((page) => page.BusinessSettings),
);
const CliAuthorize = lazyPage("pages/cli-authorize", () =>
  import("@/pages/cli-authorize").then((page) => page.CliAuthorize),
);
const ComplianceSettings = lazyPage("pages/compliance", () =>
  import("@/pages/compliance").then((page) => page.ComplianceSettings),
);
const CustomerDetail = lazyPage("pages/customer-detail", () =>
  import("@/pages/customer-detail").then((page) => page.CustomerDetail),
);
const AuditLogSettings = lazyPage("pages/audit-log", () =>
  import("@/pages/audit-log").then((page) => page.AuditLogSettings),
);
const Customers = lazyPage("pages/customers", () =>
  import("@/pages/customers").then((page) => page.Customers),
);
const DeveloperSettings = lazyPage("pages/developer", () =>
  import("@/pages/developer").then((page) => page.DeveloperSettings),
);
const Disputes = lazyPage("pages/disputes", () =>
  import("@/pages/disputes").then((page) => page.Disputes),
);
const SpendingPolicies = lazyPage("pages/spending-policies", () =>
  import("@/pages/spending-policies").then((page) => page.SpendingPolicies),
);
const PolicyDetail = lazyPage("pages/policy-detail", () =>
  import("@/pages/policy-detail").then((page) => page.PolicyDetail),
);
const Approvals = lazyPage("pages/approvals", () =>
  import("@/pages/approvals").then((page) => page.Approvals),
);
const FinanceAlerts = lazyPage("pages/finance-alerts", () =>
  import("@/pages/finance-alerts").then((page) => page.FinanceAlerts),
);
const FinanceReports = lazyPage("pages/finance-reports", () =>
  import("@/pages/finance-reports").then((page) => page.FinanceReports),
);
const SpendAuthorizations = lazyPage("pages/spend-authorizations", () =>
  import("@/pages/spend-authorizations").then(
    (page) => page.SpendAuthorizations,
  ),
);
const GovernanceSettings = lazyPage("pages/governance", () =>
  import("@/pages/governance").then((page) => page.GovernanceSettings),
);
const Help = lazyPage("pages/help", () =>
  import("@/pages/help").then((page) => page.Help),
);
const HelpRequestDetail = lazyPage("pages/help-request", () =>
  import("@/pages/help-request").then((page) => page.HelpRequestDetail),
);
export const InvitationPage = lazyPage("pages/invitation", () =>
  import("@/pages/invitation").then((page) => page.InvitationPage),
);
const NotificationSettings = lazyPage("pages/notification", () =>
  import("@/pages/notification").then((page) => page.NotificationSettings),
);
const Overview = lazyPage("pages/overview", () =>
  import("@/pages/overview").then((page) => page.Overview),
);
const Payments = lazyPage("pages/payments", () =>
  import("@/pages/payments").then((page) => page.Payments),
);
const ProjectsSettings = lazyPage("pages/projects", () =>
  import("@/pages/projects").then((page) => page.ProjectsSettings),
);
const ServiceAccountsSettings = lazyPage("pages/service-accounts", () =>
  import("@/pages/service-accounts").then(
    (page) => page.ServiceAccountsSettings,
  ),
);
const PlansSettings = lazyPage("pages/plans", () =>
  import("@/pages/plans").then((page) => page.PlansSettings),
);
const ProfileSettings = lazyPage("pages/profile", () =>
  import("@/pages/profile").then((page) => page.ProfileSettings),
);
const TeamSettings = lazyPage("pages/team", () =>
  import("@/pages/team").then((page) => page.TeamSettings),
);
const RolesSettings = lazyPage("pages/roles", () =>
  import("@/pages/roles").then((page) => page.RolesSettings),
);
const SecuritySettingsPage = lazyPage("pages/security", () =>
  import("@/pages/security").then((page) => page.SecuritySettingsPage),
);
const DomainsSsoSettings = lazyPage("pages/security", () =>
  import("@/pages/security").then((page) => page.DomainsSsoSettings),
);
const ScimSettings = lazyPage("pages/scim", () =>
  import("@/pages/scim").then((page) => page.ScimSettings),
);
const AuditStreamsSettings = lazyPage("pages/audit-streams", () =>
  import("@/pages/audit-streams").then((page) => page.AuditStreamsSettings),
);
const ComplianceReportSettings = lazyPage("pages/compliance-report", () =>
  import("@/pages/compliance-report").then(
    (page) => page.ComplianceReportSettings,
  ),
);
const Wallet = lazyPage("pages/wallet", () =>
  import("@/pages/wallet").then((page) => page.Wallet),
);

export interface RouteMeta {
  path?: string;
  index?: boolean;
  component: ComponentType;
}

export const APP_PAGES: RouteMeta[] = [
  { index: true, component: Overview },
  {
    path: "balances",
    component: () => createElement(Navigate, { to: "/", replace: true }),
  },
  { path: "payments", component: Payments },
  { path: "payments/disputes", component: Disputes },
  { path: "wallet", component: Wallet },
  { path: "customers", component: Customers },
  { path: "customers/:id", component: CustomerDetail },
  { path: "agents", component: Agents },
  { path: "agents/:id", component: AgentDetail },
  { path: "agents/:id/advanced", component: AgentAdvanced },
  { path: "apis", component: Apis },
  { path: "apis/:id", component: ApiDetail },
  {
    path: "finance",
    component: () =>
      createElement(Navigate, { to: "/finance/policies", replace: true }),
  },
  { path: "finance/policies", component: SpendingPolicies },
  { path: "finance/policies/:id", component: PolicyDetail },
  { path: "finance/approvals", component: Approvals },
  { path: "finance/alerts", component: FinanceAlerts },
  { path: "finance/reports", component: FinanceReports },
  { path: "finance/authorizations", component: SpendAuthorizations },
  { path: "help", component: Help },
  { path: "help/requests/:id", component: HelpRequestDetail },
];

export const STANDALONE_PAGES: RouteMeta[] = [
  { path: "cli/authorize", component: CliAuthorize },
  { path: "invitations/:token", component: InvitationPage },
];

export interface SettingsRouteMeta {
  path: string;
  component: ComponentType;
}

export const SETTINGS_PAGES: SettingsRouteMeta[] = [
  { path: "profile", component: ProfileSettings },
  { path: "general", component: AccountSettings },
  { path: "business", component: BusinessSettings },
  { path: "team", component: TeamSettings },
  { path: "roles", component: RolesSettings },
  { path: "projects", component: ProjectsSettings },
  { path: "notifications", component: NotificationSettings },
  { path: "plans", component: PlansSettings },
  { path: "compliance", component: ComplianceSettings },
  { path: "developer", component: DeveloperSettings },
  { path: "service-accounts", component: ServiceAccountsSettings },
  { path: "governance", component: GovernanceSettings },
  { path: "audit-log", component: AuditLogSettings },
  { path: "audit-streams", component: AuditStreamsSettings },
  { path: "security", component: SecuritySettingsPage },
  { path: "sso", component: DomainsSsoSettings },
  { path: "scim", component: ScimSettings },
  { path: "compliance-report", component: ComplianceReportSettings },
];

export const pageAt = (to: string): ComponentType | undefined => {
  const path = to.replace(/^\/+|\/+$/g, "");
  if (path === "") {
    return APP_PAGES.find((page) => page.index)?.component;
  }
  if (path === "settings") {
    return SETTINGS_PAGES[0]?.component;
  }
  if (path.startsWith("settings/")) {
    return SETTINGS_PAGES.find((page) => `settings/${page.path}` === path)
      ?.component;
  }
  return APP_PAGES.find((page) => page.path === path)?.component;
};

export const preloadPage = (to: string): void => {
  const page = pageAt(to) as { preload?: PageLoader } | undefined;
  page?.preload?.().catch(() => {});
};
