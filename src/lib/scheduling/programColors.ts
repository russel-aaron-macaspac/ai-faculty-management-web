/**
 * Stable, distinct colors per program (department) so the same program has the
 * same color on every schedule board. Your own program always uses OWN_PROGRAM_COLOR.
 */

export interface ProgramColor {
  background: string;
  border: string;
  text: string;
}

export const OWN_PROGRAM_COLOR: ProgramColor = { background: '#bbf7d0', border: '#15803d', text: '#14532d' };

const UNKNOWN_PROGRAM_COLOR: ProgramColor = { background: '#e2e8f0', border: '#64748b', text: '#1e293b' };

const PROGRAM_PALETTE: ProgramColor[] = [
  { background: '#bfdbfe', border: '#1d4ed8', text: '#1e3a8a' },
  { background: '#fde68a', border: '#b45309', text: '#78350f' },
  { background: '#fbcfe8', border: '#be185d', text: '#831843' },
  { background: '#ddd6fe', border: '#6d28d9', text: '#4c1d95' },
  { background: '#a5f3fc', border: '#0e7490', text: '#164e63' },
  { background: '#fed7aa', border: '#c2410c', text: '#7c2d12' },
  { background: '#d9f99d', border: '#4d7c0f', text: '#365314' },
  { background: '#fecdd3', border: '#be123c', text: '#881337' },
];

function hash(value: string): number {
  let result = 0;
  for (let index = 0; index < value.length; index += 1) result = (result * 31 + value.charCodeAt(index)) >>> 0;
  return result;
}

/** Color for another program's booking; unknown programs are gray. */
export function getProgramColor(programName: string | null | undefined): ProgramColor {
  const name = String(programName ?? '').trim();
  if (!name) return UNKNOWN_PROGRAM_COLOR;
  return PROGRAM_PALETTE[hash(name.toLowerCase()) % PROGRAM_PALETTE.length];
}

/**
 * Assigns colors to a set of program names, avoiding repeats while the palette
 * lasts. Sorted input gives the same result on every board.
 */
export function buildProgramColorMap(programNames: Iterable<string | null | undefined>): Map<string, ProgramColor> {
  const names = [...new Set([...programNames].map((name) => String(name ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const map = new Map<string, ProgramColor>();
  const used = new Set<number>();
  for (const name of names) {
    let slot = hash(name.toLowerCase()) % PROGRAM_PALETTE.length;
    for (let tries = 0; used.has(slot) && tries < PROGRAM_PALETTE.length; tries += 1) slot = (slot + 1) % PROGRAM_PALETTE.length;
    used.add(slot);
    map.set(name, PROGRAM_PALETTE[slot]);
  }
  return map;
}

export function colorForProgram(map: Map<string, ProgramColor>, programName: string | null | undefined): ProgramColor {
  const name = String(programName ?? '').trim();
  return (name && map.get(name)) || getProgramColor(name);
}
