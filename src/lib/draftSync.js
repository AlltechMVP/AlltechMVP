// A browser-local invoice number can collide across sessions. Require
// matching billing facts before resolving or updating a shared draft.
export function sameDraft(row, invoice, clientId) {
  const lines = items => JSON.stringify((items || []).map(item => [
    String(item.timesheetId), item.description, item.hours, item.rate, item.amount,
  ]));
  return row.client_id === clientId && row.invoice_number === invoice.invoiceNumber &&
    Number(row.total) === Number(invoice.total) &&
    lines(row.line_items) === lines(invoice.lineItems);
}

export function matchSnapshot(query, row) {
  return row.updated_at == null ? query.is('updated_at', null) : query.eq('updated_at', row.updated_at);
}

// Claim only a still-unbilled Paid row. Never resend stale hours or payroll
// fields while linking an invoice. A replay of the same link is safe.
export async function linkPaidSheet(db, row, invoiceId, sheet) {
  if (!invoiceId || row.payroll_status !== 'Paid') return 'failed';
  const hours = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
    .reduce((sum, day) => sum + Number(row['hours_' + day] ?? 0), 0);
  if (!(hours > 0) || !(sheet.totalHours > 0) || Math.abs(hours - Number(sheet.totalHours)) > 1e-8) return 'failed';
  if (row.invoice_id) return row.invoice_id === invoiceId ? 'demo' : 'failed';
  const query = db.from('timesheets').update({ invoice_id: invoiceId })
    .eq('id', row.id).eq('payroll_status', 'Paid').is('invoice_id', null);
  const { data, error } = await matchSnapshot(query, row).select('id');
  return !error && data?.length === 1 ? 'demo' : 'failed';
}

export async function confirmDraft(invoice, getSheets, saveInvoice, saveSheet) {
  try {
    const lines = invoice.lineItems || [];
    const byId = new Map(getSheets().map(t => [String(t.id), t]));
    const sheets = lines.map(line => byId.get(String(line.timesheetId)));
    if (!sheets.length || sheets.some((t, i) => !t || t.invoiceId !== invoice.id ||
      t.payrollStatus !== 'Paid' || Number(t.totalHours) !== Number(lines[i].hours))) return false;
    const result = await saveInvoice(invoice, { draftOnly: true });
    if (result === 'atomic') return true;
    if (!['created', 'demo', 'supabase'].includes(result)) return false;
    const links = await Promise.allSettled(sheets.map(t => saveSheet(t)));
    return links.every(r => r.status === 'fulfilled' && ['demo', 'created'].includes(r.value));
  } catch {
    return false;
  }
}

// A prior interrupted write may have persisted the line but not the link.
// This reduces duplicate inserts, but cannot serialize simultaneous transactions.
export async function hasSharedLine(db, lines) {
  const ids = [...new Set((lines || []).map(line => line.timesheetId).filter(id => id != null))];
  for (const id of ids) {
    const variants = new Set([id, String(id)]);
    if (Number.isSafeInteger(Number(id)) && String(Number(id)) === String(id)) variants.add(Number(id));
    for (const timesheetId of variants) {
      const { data, error } = await db.from('invoices').select('id')
        .contains('line_items', [{ timesheetId }]).limit(1);
      if (error || !Array.isArray(data)) throw error || new Error('Invoice lookup unavailable');
      if (data.length) return true;
    }
  }
  return false;
}

export async function persistPaidDraft(db, payload) {
  const { data, error } = await db.rpc('save_paid_draft', { p_draft: payload });
  if (error || !Number.isSafeInteger(data) || data <= 0) return null;
  return data;
}
