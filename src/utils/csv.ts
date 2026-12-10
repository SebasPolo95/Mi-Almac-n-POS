import { Product } from '../types';
import { calculateGrossMarginPercent, calculateMarkupPercent, generateUUID } from './format';

export function escapeCsvCell(val: string | number | boolean | null | undefined): string {
  let s = String(val ?? '');
  // Protección contra inyección de fórmulas en Excel / LibreOffice / Google Sheets
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (s.includes(';') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildSafeCSV(
  headers: string[],
  rows: Array<Array<string | number | boolean | null | undefined>>
): string {
  const headerLine = headers.map((h) => escapeCsvCell(h)).join(';');
  const bodyLines = rows.map((r) => r.map((cell) => escapeCsvCell(cell)).join(';'));
  return '\uFEFF' + [headerLine, ...bodyLines].join('\n');
}

export function exportProductsToCSV(products: Product[]): string {
  const headers = [
    'nombre',
    'codigo_barras',
    'codigo_interno',
    'categoria',
    'precio_costo',
    'precio_venta',
    'stock_actual',
    'stock_minimo',
    'proveedor',
    'activo',
  ];
  const rows = products.map((p) =>
    [
      escapeCsvCell(p.name),
      escapeCsvCell(p.barcode),
      escapeCsvCell(p.internal_code),
      escapeCsvCell(p.category),
      p.cost_price,
      p.sale_price,
      p.stock,
      p.min_stock,
      escapeCsvCell(p.supplier),
      p.active ? 'SI' : 'NO',
    ].join(';')
  );
  return '\uFEFF' + [headers.join(';'), ...rows].join('\n');
}

export function downloadCSV(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function parseProductsCSV(text: string): {
  products: Product[];
  errors: string[];
} {
  const clean = text.replace(/^\uFEFF/, '').trim();
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return { products: [], errors: ['El archivo CSV debe tener encabezados y al menos una fila.'] };
  }

  const delimiter = lines[0].includes(';') ? ';' : ',';
  const splitRow = (row: string): string[] => {
    const result: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      if (ch === '"') {
        if (inQuotes && row[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        result.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    result.push(current.trim());
    return result;
  };

  const now = new Date().toISOString();
  const products: Product[] = [];
  const errors: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = splitRow(lines[i]);
    const name = cols[0];
    if (!name) {
      errors.push(`Fila ${i + 1}: falta el nombre del producto.`);
      continue;
    }

    const cost = Number((cols[4] || '0').replace(',', '.'));
    const sale = Number((cols[5] || '0').replace(',', '.'));
    const stock = Number((cols[6] || '0').replace(',', '.'));
    const minStock = Number((cols[7] || '5').replace(',', '.'));

    if (Number.isNaN(cost) || Number.isNaN(sale) || Number.isNaN(stock)) {
      errors.push(`Fila ${i + 1} (${name}): precios o stock inválidos.`);
      continue;
    }

    const activeRaw = (cols[9] || 'SI').toUpperCase();
    products.push({
      id: generateUUID(),
      name,
      barcode: cols[1] || '',
      internal_code: cols[2] || '',
      category: cols[3] || 'General',
      cost_price: cost,
      sale_price: sale,
      margin_percent: calculateGrossMarginPercent(cost, sale),
      markup_percent: calculateMarkupPercent(cost, sale),
      stock,
      min_stock: Number.isNaN(minStock) ? 5 : minStock,
      supplier: cols[8] || '',
      active: activeRaw !== 'NO' && activeRaw !== 'FALSE' && activeRaw !== '0',
      created_at: now,
      updated_at: now,
    });
  }

  return { products, errors };
}
