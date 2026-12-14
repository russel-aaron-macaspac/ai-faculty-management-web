export interface CurriculumSubjectDraft {
  subjectId?: string;
  code: string;
  name: string;
  units: number;
  lectureUnits: number;
  labUnits: number;
  hours: number;
  yearLevel: number;
  semester: "1st" | "2nd" | "summer";
}

const COURSE_ROW = /^([A-Z]{2,8}(?:[\s-]?\d{2,4})[A-Z]?)\s*[-:–]?\s*(.+)$/i;
const TRAILING_NUMBERS = /(?:\s+)(\d+(?:\.\d+)?)(?:\s+(\d+(?:\.\d+)?))?(?:\s+(\d+(?:\.\d+)?))?(?:\s+(\d+(?:\.\d+)?))?\s*$/;

export function parseCurriculumOcrText(text: string): CurriculumSubjectDraft[] {
  const subjects: CurriculumSubjectDraft[] = [];
  const seen = new Set<string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+/g, " ").trim();
    const row = COURSE_ROW.exec(line);
    if (!row) continue;

    let name = row[2].trim();
    const numericFields = TRAILING_NUMBERS.exec(name);
    let units = 3;
    let lectureUnits = 3;
    let labUnits = 0;
    let hours = 3;

    if (numericFields) {
      const values = numericFields.slice(1).filter((value): value is string => value !== undefined).map(Number);
      if (values.length > 0 && values[0] > 0 && values.every((value) => value >= 0 && value <= 60)) {
        name = name.slice(0, numericFields.index).trim().replace(/[\s,;:-]+$/, "");
        if (values.length >= 4) {
          [units, lectureUnits, labUnits, hours] = values.slice(-4);
        } else if (values.length === 3) {
          [units, lectureUnits, labUnits] = values;
          hours = units;
        } else if (values.length === 2) {
          [units, hours] = values;
          lectureUnits = units;
        } else if (values.length === 1) {
          units = values[0];
          lectureUnits = units;
          hours = units;
        }
      }
    }

    const code = row[1].replace(/\s+/g, " ").trim().toUpperCase();
    if (!name || seen.has(code)) continue;
    seen.add(code);

    const yearDigits = Number(/\d+/.exec(code)?.[0]?.slice(0, 1) ?? 1);
    subjects.push({
      code,
      name,
      units,
      lectureUnits,
      labUnits,
      hours,
      yearLevel: yearDigits >= 1 && yearDigits <= 6 ? yearDigits : 1,
      semester: "1st",
    });
  }

  return subjects;
}
