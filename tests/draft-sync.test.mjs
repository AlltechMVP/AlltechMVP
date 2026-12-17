import test from 'node:test';
import assert from 'node:assert/strict';
import { persistPaidDraft, hasSharedLine, confirmDraft, sameDraft, linkPaidSheet } from '../src/lib/draftSync.js';

const card = { id: 't', payrollStatus: 'Paid', invoiceId: 'inv-1', totalHours: 8 };
const draft = { id: 'inv-1', invoiceNumber: 'INV-1', total: 240,
  lineItems: [{ timesheetId: 't', hours: 8, rate: 30, amount: 240 }] };
const invoice = { client_id: 'c', invoice_number: 'INV-1', total: '240.00', line_items: draft.lineItems };
const initial = { id: 't', payroll_status: 'Paid', hours_mon: 8, invoice_id: null, updated_at: 'v1' };

// Stateful mock of equality filters evaluated at write time, not a live database.
function store(row) {
  return { from(table) {
    assert.equal(table, 'timesheets');
    const filters = [];
    let patch;
    return {
      update(values) { patch = values; return this; },
      eq(key, value) { filters.push([key, value]); return this; },
      is(key, value) { return this.eq(key, value); },
      async select() {
        await Promise.resolve();
        if (!filters.every(([key, value]) => row[key] === value)) return { data: [] };
        Object.assign(row, patch);
        return { data: [{ id: row.id }] };
      },
    };
  } };
}

test('same invoice number is not sufficient to identify a draft', () => {
  assert.ok(sameDraft(invoice, draft, 'c'));
  assert.ok(!sameDraft(invoice, draft, 'other'));
  assert.ok(!sameDraft(invoice, { ...draft, total: 241 }, 'c'));
  assert.ok(!sameDraft(invoice, { ...draft, lineItems: [{...draft.lineItems[0], timesheetId:'b'}] }, 'c'));
});
test('a failed or skipped invoice never starts timecard writes', async () => {
  let writes = 0;
  for (const result of ['failed', 'skipped', undefined]) {
    assert.equal(await confirmDraft(draft, () => [card], async () => result, () => writes++), false);
  }
  assert.equal(writes, 0);
});
test('missing and modified cards block draft creation', async () => {
  let calls = 0;
  for (const cards of [[], [{...card, totalHours: 9}], [{...card, invoiceId:'other'}]]) {
    assert.equal(await confirmDraft(draft, () => cards, () => calls++, () => calls++), false);
  }
  assert.equal(calls, 0);
});
test('no success while a link is pending or rejected', async () => {
  let finish;
  const wait = new Promise(resolve => { finish = resolve; });
  let done = false;
  const result = confirmDraft(draft, () => [card], async () => 'created', () => wait)
    .then(ok => { done = true; return ok; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  finish('failed');
  assert.equal(await result, false);
  assert.equal(await confirmDraft(draft, () => [card], () => 'created', async () => { throw Error('offline'); }), false);
});
test('two sessions read the same snapshot, only one can claim the link', async () => {
  const row = {...initial};
  const db = store(row);
  const results = await Promise.all(['a', 'b'].map(id => linkPaidSheet(db, {...row}, id, card)));
  assert.deepEqual(results.sort(), ['demo', 'failed']);
  assert.deepEqual(row, {...initial, invoice_id:'a'});
  assert.equal(await linkPaidSheet(db, {...row}, 'b', card), 'failed');
});
test('stale version, payroll change and hours mismatch fail closed', async () => {
  for (const change of [{updated_at:'v2'}, {payroll_status:'Ready'}]) {
    const row = {...initial, ...change};
    assert.equal(await linkPaidSheet(store(row), initial, 'a', card), 'failed');
    assert.equal(row.invoice_id, null);
  }
  assert.equal(await linkPaidSheet(store({ ...initial }), initial, 'a', {...card,totalHours:9}), 'failed');
});
test('lost acknowledgement and replay keep the same invoice and link', async () => {
  const row = {...initial};
  const invoices = new Set();
  const save = async inv => {
    const seen = invoices.has(inv.id);
    invoices.add(inv.id);
    return seen ? 'supabase' : 'created';
  };
  const link = t => linkPaidSheet(store(row), {...row}, t.invoiceId, t);
  assert.equal(await confirmDraft(draft, () => [card], save, async t => {
    await link(t);
    throw Error('lost reply');
  }), false);
  assert.equal(await confirmDraft(draft, () => [card], save, link), true);
  assert.equal(invoices.size, 1);
  assert.deepEqual(row, {...initial, invoice_id: draft.id});
});

test('unlinked shared lines prevent duplicate billing even with mixed ID types', async () => {
  const db = { from: () => ({ select: () => ({
    contains: (_, [line]) => ({ limit: async () => line.timesheetId === 'offline'
      ? { error: new Error('offline') }
      : { data: line.timesheetId === 4 ? [{ id: 12 }] : [] } }),
  }) }) };
  assert.equal(await hasSharedLine(db, [{ timesheetId: '4' }]), true);
  assert.equal(await hasSharedLine(db, [{ timesheetId: '5' }]), false);
  await assert.rejects(hasSharedLine(db, [{ timesheetId: 'offline' }]), /offline/);
});

test('atomic confirmation never starts separate link writes', async () => {
  let linkWrites = 0;
  assert.equal(await confirmDraft(draft, () => [card], async () => 'atomic',
    () => { linkWrites++; }), true);
  assert.equal(linkWrites, 0);
});
test('RPC passes the draft unchanged, fails closed on missing function or reply', async () => {
  const db = { rpc: async (name, args) => {
    assert.equal(name, 'save_paid_draft');
    assert.deepEqual(args, { p_draft: invoice });
    return { data: 123 };
  } };
  assert.equal(await persistPaidDraft(db, invoice), 123);
  for (const reply of [{error: Error('unavailable')}, {}, {data: 0}]) {
    assert.equal(await persistPaidDraft({rpc: async () => reply}, invoice), null);
  }
});
