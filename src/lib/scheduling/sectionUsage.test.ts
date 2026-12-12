import assert from 'node:assert/strict';
import test from 'node:test';
import { isSectionUsedInSchedules } from './sectionUsage.ts';

test('detects an exact section assignment case-insensitively', () => {
  assert.equal(isSectionUsedInSchedules('BSIT1A', [{ section: 'bsit1a' }]), true);
});

test('detects a section inside a comma-separated schedule assignment', () => {
  assert.equal(isSectionUsedInSchedules('BSIT1B', [{ section: 'BSIT1A, BSIT1B' }]), true);
});

test('does not treat a partial section-name match as in use', () => {
  assert.equal(isSectionUsedInSchedules('BSIT1A', [{ section: 'BSIT1AB' }]), false);
});

test('ignores schedules without a section assignment', () => {
  assert.equal(isSectionUsedInSchedules('BSIT1A', [{ section: null }, { section: '' }]), false);
});
