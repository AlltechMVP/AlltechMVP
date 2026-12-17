import test from 'node:test';
import assert from 'node:assert/strict';
import { pageInvoiceIds, validatedInvoiceIds } from '../src/pages/payroll/invoiceSelection.js';

const rows = Array.from({ length: 16 }, (_, i) => ({
  id: i + 1, demoTimesheetId: i + 1, payrollStatus: 'Paid', totalHours: 8,
}));
const select = page => validatedInvoiceIds(pageInvoiceIds(page), page, rows);

test('Ready does not select hidden Paid rows', () => {
  assert.deepEqual(select([{ ...rows[0], payrollStatus: 'Ready' }]), []);
});
test('Paid page and single-row searches preserve exact ids', () => {
  assert.deepEqual(select(rows.slice(0, 2)), [1, 2]);
  assert.deepEqual(select([rows[1]]), [2]);
});
test('empty results cannot fall back to bulk billing', () => {
  assert.deepEqual(select([]), []);
  assert.deepEqual(validatedInvoiceIds(new Set([1]), [], rows), []);
});
test('pages are independent and old selections cannot cross pages', () => {
  const first = rows.slice(0, 15);
  assert.deepEqual(select(first), first.map(t => t.id));
  assert.deepEqual(select(rows.slice(15)), [16]);
  assert.deepEqual(validatedInvoiceIds(pageInvoiceIds(first), rows.slice(15), rows), []);
});
test('exclude ineligible rows and deduplicate ids', () => {
  assert.deepEqual(select([rows[0], rows[0], { ...rows[1], invoiceId: 'INV' },
    { ...rows[2], totalHours: 0 }, { ...rows[3], demoTimesheetId: null }]), [1]);
});
test('a changed, missing or already billed record blocks the whole submission', () => {
  for (const change of [{ payrollStatus: 'Ready' }, { totalHours: 9 }, { invoiceId: 'INV' }, { id: 42 }]) {
    assert.deepEqual(validatedInvoiceIds(new Set([1, 2]), rows, [rows[0], { ...rows[1], ...change }]), []);
  }
});
