export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const escape = (value: string | number | null | undefined) => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const csv = '\uFEFF' + [headers, ...rows].map((row) => row.map(escape).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function printPage(title: string) {
  const previous = document.title;
  document.title = title;
  window.print();
  setTimeout(() => { document.title = previous; }, 500);
}

/** Real Excel (.xlsx) export; the writer library is loaded only when the user exports. */
export async function exportXlsx(filename: string, sheetName: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const { downloadXlsx } = await import('./xlsx');
  await downloadXlsx(filename, sheetName, headers, rows);
}
