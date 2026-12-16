import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { previewPaidTimesheets, createInvoicesFromPaidTimesheets } from '../src/utils/storage.js';

test('invoice preview agrees with the draft writer and never writes', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map();
  let writes = 0;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { writes++; data.set(key, value); },
  } });
  try {
    const seed = (key, value) => data.set('alltech_' + key, JSON.stringify(value));
    seed('jobs', [{ id: 1, clientId: 'A' }, { id: 2, clientId: 'B' }]);
    seed('assignments', [30, 36, 36, 0, 19.95].map((billRate, id) =>
      ({ id, jobId: id === 2 ? 2 : 1, billRate })));
    seed('timesheets', [8, 2, 2, 8, 1.1, 3, 1].map((totalHours, id) =>
      ({ id: 't' + id, assignmentId: id, totalHours, payrollStatus: id === 5 ? 'Ready' : 'Paid' })));
    const preview = (...ids) => previewPaidTimesheets(ids);
    const totals = plan => plan.groups.map(g => g.items.reduce((sum, i) => sum + i.amount, 0));
    assert.deepEqual(totals(preview()), []);
    assert.deepEqual(totals(preview('t0')), [240]);
    assert.deepEqual(totals(preview('t0', 't0')), [240]);
    assert.deepEqual(totals(preview('t0', 't1')), [312]);
    assert.deepEqual(totals(preview('t0', 't2')), [240, 72]);
    assert.deepEqual(totals(preview('t4')), [21.945]);
    assert.deepEqual(preview('t3','t6').selectedMissing.map(x => x.timesheetId), ['t3','t6']);
    assert.deepEqual(preview('t5','gone').unavailable, ['t5','gone']);
    const ids = ['t0','t1','t2','t3'];
    const plan = preview(...ids);
    assert.equal(writes, 0);
    const saved = createInvoicesFromPaidTimesheets(ids);
    assert.deepEqual(saved.map(i => i.total), totals(plan));
    assert.deepEqual(saved.map(i => i.lineItems.map(x => x.timesheetId)), [['t0','t1'],['t2']]);
    assert.deepEqual(saved.missingRates, plan.selectedMissing);
    assert.deepEqual(totals(preview(...ids)), []);
    assert.equal(createInvoicesFromPaidTimesheets(ids).length, 0);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});
