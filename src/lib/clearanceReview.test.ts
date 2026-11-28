import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getClearanceDecisionSummary,
  resetClearanceFileForReupload,
  validateClearanceFileDecision,
  type ClearanceFileDecision,
} from './clearanceReview.ts';

const approved = (fileId: string): ClearanceFileDecision => ({
  fileId,
  status: 'approved',
  remark: '',
});

test('approval is blocked until every submitted file is approved', () => {
  const files = [approved('one'), { fileId: 'two', status: 'pending' as const, remark: '' }];

  assert.equal(getClearanceDecisionSummary(files).approvedCount, 1);
  assert.equal(validateClearanceFileDecision('approved', files), 'Every submitted file must be approved.');
  assert.equal(validateClearanceFileDecision('approved', [...files.slice(0, 1), approved('two')]), null);
});

test('rejection requires at least one rejected file and allows other files to remain pending', () => {
  const files = [approved('one'), { fileId: 'two', status: 'pending' as const, remark: '' }];
  assert.equal(validateClearanceFileDecision('rejected', files), 'At least one file must be rejected.');
  assert.equal(validateClearanceFileDecision('rejected', [
    approved('one'),
    { fileId: 'two', status: 'rejected', remark: 'Missing signature.' },
    { fileId: 'three', status: 'pending', remark: '' },
  ]), null);
});

test('each rejected file requires its own non-empty remark', () => {
  assert.equal(validateClearanceFileDecision('rejected', [
    { fileId: 'one', status: 'rejected', remark: 'Wrong document.' },
    { fileId: 'two', status: 'rejected', remark: '   ' },
  ]), 'Every rejected file must include a remark.');
});

test('re-upload resets only the affected file review', () => {
  const files: ClearanceFileDecision[] = [
    approved('approved-file'),
    { fileId: 'rejected-file', status: 'rejected', remark: 'Replace this file.' },
  ];

  assert.deepEqual(resetClearanceFileForReupload(files, 'rejected-file'), [
    approved('approved-file'),
    { fileId: 'rejected-file', status: 'pending', remark: '' },
  ]);
});
