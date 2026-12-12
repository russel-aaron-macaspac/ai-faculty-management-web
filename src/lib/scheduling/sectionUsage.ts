import { scheduleSectionNames } from './waitlist.ts';

export function isSectionUsedInSchedules(
  sectionName: string,
  schedules: ReadonlyArray<{ section?: unknown }>,
): boolean {
  const target = sectionName.trim().toLowerCase();
  return schedules.some((schedule) =>
    scheduleSectionNames(schedule.section).some((name) => name.toLowerCase() === target),
  );
}
