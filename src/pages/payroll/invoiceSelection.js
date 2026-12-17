// The table supplies the final page after filtering, sorting and pagination.
export function isInvoiceCandidate(row) {
  return row.payrollStatus === 'Paid' && !row.invoiceId &&
    row.totalHours > 0 && !!row.demoTimesheetId;
}

export function pageInvoiceIds(pageRows) {
  return new Set(pageRows.filter(isInvoiceCandidate).map(row => row.demoTimesheetId));
}

// Reject the entire stale selection rather than silently billing a subset.
export function validatedInvoiceIds(selected, pageRows, currentTimesheets) {
  const page = pageInvoiceIds(pageRows);
  const current = new Map(currentTimesheets.map(t => [String(t.id), t]));
  for (const id of selected) {
    const t = current.get(String(id));
    if (!page.has(id) || !t || !isInvoiceCandidate({ ...t, demoTimesheetId: t.id })) return [];
    const row = pageRows.find(item => item.demoTimesheetId === id);
    if (Number(row.totalHours) !== Number(t.totalHours)) return [];
  }
  return [...selected];
}
