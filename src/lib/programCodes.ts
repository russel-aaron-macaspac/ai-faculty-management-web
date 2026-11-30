// Maps a department name (as stored in the `departments` table) to its degree program.
// Department names come from the registration list in src/app/register/page.tsx.
const PROGRAMS: Record<string, { code: string; title: string }> = {
  'accounting information system': { code: 'BSAIS', title: 'Bachelor of Science in Accounting Information System' },
  accountancy: { code: 'BSA', title: 'Bachelor of Science in Accountancy' },
  psychology: { code: 'BSPSY', title: 'Bachelor of Science in Psychology' },
  education: { code: 'BSED', title: 'Bachelor of Secondary Education' },
  'information technology': { code: 'BSIT', title: 'Bachelor of Science in Information Technology' },
  'multimedia arts': { code: 'BMMA', title: 'Bachelor of Multimedia Arts' },
  communication: { code: 'BACOMM', title: 'Bachelor of Arts in Communication' },
  'tourism management': { code: 'BSTM', title: 'Bachelor of Science in Tourism Management' },
  'hospitality management': { code: 'BSHM', title: 'Bachelor of Science in Hospitality Management' },
  'business administration': { code: 'BSBA', title: 'Bachelor of Science in Business Administration' },
  'radiologic technology': { code: 'BSRT', title: 'Bachelor of Science in Radiologic Technology' },
  'physical therapy': { code: 'BSPT', title: 'Bachelor of Science in Physical Therapy' },
  nursing: { code: 'BSN', title: 'Bachelor of Science in Nursing' },
  biology: { code: 'BSBIO', title: 'Bachelor of Science in Biology' },
  pharmacy: { code: 'BSPHARMA', title: 'Bachelor of Science in Pharmacy' },
  'medical laboratory science': { code: 'BSMLS', title: 'Bachelor of Science in Medical Laboratory Science' },
};

export function getProgramForDepartment(department?: string | null) {
  if (!department) return null;
  return PROGRAMS[department.trim().toLowerCase()] ?? null;
}
