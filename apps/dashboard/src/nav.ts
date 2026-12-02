import { PERMISSION, type Permission } from "@stores/organization/type";
import {
  BadgeCheck,
  Bell,
  BellRing,
  Blocks,
  Bot,
  Building,
  Building2,
  CircleHelp,
  ClipboardCheck,
  Code,
  CreditCard,
  Gauge,
  House,
  KeyRound,
  KeySquare,
  Landmark,
  LockKeyhole,
  type LucideIcon,
  Radio,
  Scale,
  ScrollText,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  UserCog,
  Users,
  Wallet,
  Workflow,
} from "lucide-react";
import type { WorkspaceMode } from "@/hooks/useWorkspaceMode";

export type Visibility =
  | "personal"
  | "team"
  | ((mode: WorkspaceMode) => boolean);

export interface NavItem {
  to: string;
  labelKey: string;
  icon: LucideIcon;
  end?: boolean;
  permission?: Permission;
  badge?: "alerts";
  visibleIn?: Visibility;
}

export interface NavSection {
  titleKey?: string;
  visibleIn?: Visibility;
  items: NavItem[];
}

export const isVisible = (
  rule: Visibility | undefined,
  mode: WorkspaceMode,
): boolean => {
  if (rule === undefined) {
    return true;
  }
  if (rule === "personal") {
    return mode.personal;
  }
  if (rule === "team") {
    return !mode.personal;
  }
  return rule(mode);
};

const orgManagers: Visibility = (mode) => !mode.personal && mode.canManageOrg;

export const NAV_SECTIONS: NavSection[] = [
  { items: [{ to: "/", labelKey: "nav.home", icon: House, end: true }] },
  {
    titleKey: "nav.section.money",
    items: [
      { to: "/payments", labelKey: "nav.payments", icon: CreditCard },
      { to: "/wallet", labelKey: "nav.wallet", icon: Wallet },
    ],
  },
  {
    titleKey: "nav.section.business",
    items: [
      { to: "/customers", labelKey: "nav.customers", icon: Users },
      { to: "/agents", labelKey: "nav.agents", icon: Bot },
      { to: "/apis", labelKey: "nav.apis", icon: Blocks },
    ],
  },
  {
    titleKey: "nav.section.finance",
    items: [
      {
        to: "/finance/policies",
        labelKey: "nav.spendingLimits",
        icon: Gauge,
        permission: PERMISSION.FINANCE_READ,
        visibleIn: "personal",
      },
      {
        to: "/finance/policies",
        labelKey: "nav.policies",
        icon: Landmark,
        permission: PERMISSION.FINANCE_READ,
        visibleIn: "team",
      },
      {
        to: "/finance/alerts",
        labelKey: "nav.alerts",
        icon: BellRing,
        permission: PERMISSION.FINANCE_READ,
        badge: "alerts",
      },
    ],
  },
];

export const INVITE_TEAM_PATH = "/settings/team?invite=1";

export const FOOTER_ITEMS: NavItem[] = [
  { to: "/settings", labelKey: "nav.settings", icon: Settings },
  { to: "/help", labelKey: "nav.help", icon: CircleHelp },
];

const SECURITY: NavSection = {
  titleKey: "nav.section.security",
  visibleIn: orgManagers,
  items: [
    {
      to: "/settings/security",
      labelKey: "nav.securityPolicies",
      icon: LockKeyhole,
      permission: PERMISSION.MEMBERS_MANAGE,
    },
    {
      to: "/settings/sso",
      labelKey: "nav.domainsSso",
      icon: KeyRound,
      permission: PERMISSION.MEMBERS_MANAGE,
    },
    {
      to: "/settings/roles",
      labelKey: "nav.roles",
      icon: UserCog,
      permission: PERMISSION.MEMBERS_MANAGE,
    },
    {
      to: "/settings/scim",
      labelKey: "nav.scim",
      icon: Workflow,
      permission: PERMISSION.SECURITY_MANAGE,
    },
    {
      to: "/settings/audit-log",
      labelKey: "nav.auditLog",
      icon: ScrollText,
      permission: PERMISSION.AUDIT_READ,
    },
    {
      to: "/settings/audit-streams",
      labelKey: "nav.auditStreams",
      icon: Radio,
      permission: PERMISSION.AUDIT_READ,
    },
    {
      to: "/settings/security-checkup",
      labelKey: "nav.securityCheckup",
      icon: ClipboardCheck,
      permission: PERMISSION.COMPLIANCE_READ,
    },
    {
      to: "/settings/governance",
      labelKey: "nav.governance",
      icon: Scale,
      permission: PERMISSION.FINANCE_READ,
    },
  ],
};

const PROFILE: NavItem = {
  to: "/settings/profile",
  labelKey: "nav.profile",
  icon: BadgeCheck,
};
const NOTIFICATIONS: NavItem = {
  to: "/settings/notifications",
  labelKey: "nav.notifications",
  icon: Bell,
};
const BUSINESS: NavItem = {
  to: "/settings/business",
  labelKey: "nav.business",
  icon: Building2,
  permission: PERMISSION.BUSINESS_MANAGE,
};
const PLANS: NavItem = {
  to: "/settings/plans",
  labelKey: "nav.plans",
  icon: CreditCard,
};
const COMPLIANCE: NavItem = {
  to: "/settings/compliance",
  labelKey: "nav.compliance",
  icon: ShieldCheck,
  permission: PERMISSION.BUSINESS_MANAGE,
};
const DEVELOPER: NavItem = {
  to: "/settings/developer",
  labelKey: "nav.developer",
  icon: Code,
};

export const SETTINGS_SECTIONS: NavSection[] = [
  {
    titleKey: "nav.section.organization",
    visibleIn: "team",
    items: [
      { to: "/settings/general", labelKey: "nav.account", icon: Building },
      { to: "/settings/team", labelKey: "nav.team", icon: Users },
      BUSINESS,
      PLANS,
      COMPLIANCE,
      DEVELOPER,
      {
        to: "/settings/service-accounts",
        labelKey: "nav.serviceAccounts",
        icon: KeySquare,
      },
    ],
  },
  SECURITY,
  {
    titleKey: "nav.section.yourAccount",
    visibleIn: "team",
    items: [PROFILE, NOTIFICATIONS],
  },
  {
    titleKey: "nav.section.workspace",
    visibleIn: "personal",
    items: [
      PROFILE,
      {
        to: "/settings/general",
        labelKey: "nav.account",
        icon: SlidersHorizontal,
      },
      BUSINESS,
      NOTIFICATIONS,
      PLANS,
      COMPLIANCE,
      DEVELOPER,
    ],
  },
];

export const navItems = (sections: NavSection[]): NavItem[] =>
  sections.flatMap((section) => section.items);

export const resolveNav = (
  sections: NavSection[],
  mode: WorkspaceMode,
  permitted: (permission: Permission) => boolean,
): NavSection[] =>
  sections
    .filter((section) => isVisible(section.visibleIn, mode))
    .map((section) => ({
      ...section,
      items: section.items.filter(
        (item) =>
          isVisible(item.visibleIn, mode) &&
          (!item.permission || permitted(item.permission)),
      ),
    }))
    .filter((section) => section.items.length > 0);

interface PathRule {
  chain: Visibility[];
  permission?: Permission;
}

const pathRules = (): Map<string, PathRule[]> => {
  const rules = new Map<string, PathRule[]>();
  for (const section of [
    ...NAV_SECTIONS,
    ...SETTINGS_SECTIONS,
    { items: FOOTER_ITEMS },
  ]) {
    for (const item of section.items) {
      const chain = [section.visibleIn, item.visibleIn].filter(
        (rule): rule is Visibility => Boolean(rule),
      );
      rules.set(item.to, [
        ...(rules.get(item.to) ?? []),
        { chain, permission: item.permission },
      ]);
    }
  }
  return rules;
};

const PATH_RULES = pathRules();

export const isPathVisible = (
  path: string,
  mode: WorkspaceMode,
  permitted: (permission: Permission) => boolean = () => true,
): boolean => {
  const rules = PATH_RULES.get(path);
  return (
    !rules ||
    rules.some(
      ({ chain, permission }) =>
        chain.every((rule) => isVisible(rule, mode)) &&
        (!permission || permitted(permission)),
    )
  );
};

const settingsPaths = (
  mode: WorkspaceMode,
  permitted: (permission: Permission) => boolean,
): string[] =>
  navItems(resolveNav(SETTINGS_SECTIONS, mode, permitted))
    .map((item) => item.to)
    .filter((to, index, all) => all.indexOf(to) === index);

export const firstSettingsPath = (
  mode: WorkspaceMode,
  permitted: (permission: Permission) => boolean,
): string => settingsPaths(mode, permitted)[0] ?? "/settings/profile";

export const settingsPathFor = (
  pathname: string,
  mode: WorkspaceMode,
  permitted: (permission: Permission) => boolean,
): string =>
  settingsPaths(mode, permitted).includes(pathname)
    ? pathname
    : firstSettingsPath(mode, permitted);
