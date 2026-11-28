/**
 * Centralized role configuration for all approval officers
 * Single source of truth for role management - no more manual repetition!
 */

export interface ApprovalOfficer {
  id: string;
  email: string;
  name: string;
  label: string;
  dashboardPath: string;
}

export const APPROVAL_OFFICER_DASHBOARD_PATH = '/dashboard/approval';

/**
 * All approval officer roles - add new roles here only!
 * This config automatically generates:
 * - Role types
 * - Auth fallback accounts
 * - Navigation menus
 * - Visibility checks
 */
export const APPROVAL_OFFICERS: ApprovalOfficer[] = [
  {
    id: 'dlrc',
    email: 'dlrc@sdca.edu.ph',
    name: 'DLRC Officer',
    label: 'DLRC Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'pmo',
    email: 'pmo@sdca.edu.ph',
    name: 'PMO Officer',
    label: 'PMO Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'laboratory',
    email: 'laboratory@sdca.edu.ph',
    name: 'Laboratory Officer',
    label: 'Laboratory Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'ict',
    email: 'ict@sdca.edu.ph',
    name: 'ICT Officer',
    label: 'ICT Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'ceso',
    email: 'ceso@sdca.edu.ph',
    name: 'CESO Officer',
    label: 'CESO Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'programchair',
    email: 'programchair@sdca.edu.ph',
    name: 'Program Chair Officer',
    label: 'Program Chair Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'dean',
    email: 'dean@sdca.edu.ph',
    name: 'Dean Officer',
    label: 'Dean Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'registrar',
    email: 'registrar@sdca.edu.ph',
    name: 'Registrar Officer',
    label: 'Registrar Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'ovprel',
    email: 'ovprel@sdca.edu.ph',
    name: 'OVPREL Officer',
    label: 'OVPREL Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'ovpaa',
    email: 'ovpaa@sdca.edu.ph',
    name: 'OVPAA Officer',
    label: 'OVPAA Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'account',
    email: 'account@sdca.edu.ph',
    name: 'Accounting Officer',
    label: 'Accounting Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'treasury',
    email: 'treasury@sdca.edu.ph',
    name: 'Treasury Officer',
    label: 'Treasury Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
  {
    id: 'hro',
    email: 'hro@sdca.edu.ph',
    name: 'HRO Officer',
    label: 'HRO Clearance Approvals',
    dashboardPath: APPROVAL_OFFICER_DASHBOARD_PATH,
  },
];

/**
 * Helper: Check if a role is an approval officer
 */
export const isApprovalOfficer = (role: string | undefined): boolean => {
  return Boolean(role && APPROVAL_OFFICERS.some(o => o.id === role));
};

/**
 * Helper: Get approval officer config by ID
 */
export const getApprovalOfficerConfig = (roleId: string): ApprovalOfficer | undefined => {
  return APPROVAL_OFFICERS.find(o => o.id === roleId);
};

const APPROVAL_ROLE_ALIASES: Record<string, ApprovalOfficerId> = {
  accounting: 'account',
  accounting_office: 'account',
  accounting_officer: 'account',
};

/**
 * Resolve the canonical approval role used by navigation and route guards.
 * Some existing accounts use the office name instead of the configured role id.
 */
export const normalizeApprovalOfficerRole = (
  role: string | undefined,
  email: string | undefined,
): string | undefined => {
  const normalizedRole = role?.trim().toLowerCase();
  const normalizedEmail = email?.trim().toLowerCase();
  const configuredOfficer = APPROVAL_OFFICERS.find(
    (officer) => officer.email.toLowerCase() === normalizedEmail,
  );

  if (configuredOfficer) {
    return configuredOfficer.id;
  }

  const emailLocalPart = normalizedEmail?.split('@')[0];
  if (emailLocalPart && APPROVAL_ROLE_ALIASES[emailLocalPart]) {
    return APPROVAL_ROLE_ALIASES[emailLocalPart];
  }

  return normalizedRole ? APPROVAL_ROLE_ALIASES[normalizedRole] ?? normalizedRole : undefined;
};

export const getRoleDisplayName = (role: string | undefined): string => {
  if (!role) {
    return '';
  }

  if (role === 'program_chair' || role === 'programchair') {
    return 'Program Chair';
  }

  return role.replaceAll('_', ' ');
};

export const getRequiredOfficeForOfficer = (role: string | undefined): string | null => {
  const officeByRole: Partial<Record<ApprovalOfficerId, string>> = {
    dlrc: 'Dominican Learning Resource Center',
    pmo: 'Property Management Office',
    laboratory: 'Laboratory',
    ict: 'Information & Communications Technology Office',
    ceso: 'Community Extension Services Office',
    programchair: 'Program Chair',
    dean: 'Dean',
    registrar: 'Registrar Office',
    ovprel: 'Office of the Vice President for Research, Extension & Linkages',
    ovpaa: 'Office of the Vice President for Academic Affairs',
    account: 'Accounting Office',
    treasury: 'Treasury Office',
    hro: 'Human Resources Office',
  };

  const normalizedRole = role === 'program_chair' ? 'programchair' : role;
  if (!normalizedRole || !isApprovalOfficer(normalizedRole)) {
    return null;
  }

  return officeByRole[normalizedRole as ApprovalOfficerId] ?? null;
};

export const canManageClearanceRequirements = (role: string | undefined): boolean => {
  return isApprovalOfficer(role) || role === 'program_chair';
};

/**
 * Helper: Resolve default dashboard path for any role
 */
export const getDashboardPathForRole = (role: string | undefined): string => {
  if (role === 'admin') {
    return '/dashboard/admin';
  }

  if (role === 'faculty' || role === 'program_chair') {
    return '/dashboard/faculty';
  }

  const normalizedRole = normalizeApprovalOfficerRole(role, undefined);
  const officer = normalizedRole ? getApprovalOfficerConfig(normalizedRole) : undefined;
  if (officer) {
    return `${officer.dashboardPath}/${officer.id}`;
  }

  return '/login';
};

/**
 * Helper: Get clearance page title and subtitle
 */
export const getClearancePageInfo = (role: string | undefined): { title: string; subtitle: string } => {
  if (role === 'admin') {
    return {
      title: 'Requirements Management',
      subtitle: 'Monitor faculty document submissions and completion across every approval office.',
    };
  }

  if (role === 'faculty' || role === 'program_chair') {
    return {
      title: 'Clearance Tracking',
      subtitle: 'Track required office and department signatures for your clearance.',
    };
  }

  const officer = getApprovalOfficerConfig(role || '');
  if (officer) {
    return {
      title: officer.label,
      subtitle: `Review and approve faculty clearance requests for ${officer.label}.`,
    };
  }

  return {
    title: 'Clearance & Compliance',
    subtitle: 'Track and validate required employee documents.',
  };
};

/**
 * Get all approval officer role IDs as a tuple
 * Used for type inference and validation
 */
export type ApprovalOfficerId = 
  | 'dlrc'
  | 'pmo'
  | 'laboratory'
  | 'ict'
  | 'ceso'
  | 'programchair'
  | 'dean'
  | 'registrar'
  | 'ovprel'
  | 'ovpaa'
  | 'account'
  | 'treasury'
  | 'hro';

const APPROVAL_OFFICE_IDS: Record<ApprovalOfficerId, number> = {
  dlrc: 1,
  pmo: 2,
  laboratory: 3,
  ict: 4,
  ceso: 5,
  programchair: 6,
  dean: 7,
  registrar: 8,
  ovprel: 9,
  ovpaa: 10,
  account: 11,
  treasury: 12,
  hro: 13,
};

export const getClearanceOfficeIdForRole = (role: string | undefined): number | undefined => {
  const normalizedRole = role === 'program_chair' ? 'programchair' : role;
  if (!normalizedRole || !isApprovalOfficer(normalizedRole)) return undefined;
  return APPROVAL_OFFICE_IDS[normalizedRole as ApprovalOfficerId];
};

export const isFacultyLikeRole = (role: string | undefined): boolean => {
  return role === 'faculty' || role === 'program_chair' || role === 'programchair';
};
