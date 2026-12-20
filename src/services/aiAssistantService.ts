import { GEMINI_API_KEY } from '../config/edition';
import { Product, Sale, CashSession, CashMovement, Customer } from '../types';

export type AiRole = 'repositor' | 'analista_caja';
export const GEMINI_KEY_STORAGE = 'gaevo_gemini_api_key';

export function getSavedGeminiKey(): string {
  try {
    return (localStorage.getItem(GEMINI_KEY_STORAGE) || GEMINI_API_KEY || '').trim();
  } catch {
    return (GEMINI_API_KEY || '').trim();
  }
}

async function callGeminiOptional(systemPrompt: string, fallbackText: string): Promise<string> {
  const apiKey = getSavedGeminiKey();
  if (!apiKey) return fallbackText;
  try {
    const endpoint =
      'https://' + 'https://googleapis.com' + '/v1beta/interactions';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        model: 'gemini-3.8-flash',
        input: `${systemPrompt}\n\nDatos del comercio:\n${fallbackText}`,
      }),
    });
    if (!res.ok) return fallbackText;
    const data = await res.json();
    const text =
      data?.outputs
        ?.map((o: { text?: string }) => o?.text || '')
        .join('\n')
        .trim() ||
      data?.output?.text ||
      data?.candidates?.[0]?.content?.parts?.[0]?.text ||
      '';
    return text || fallbackText;
  } catch {
    return fallbackText;
  }
}

function isConfirmedSale(sale: Sale): boolean {
  const status = String((sale as unknown as { status?: string }).status || '').toLowerCase();
  return status !== 'cancelled' && status !== 'voided' && status !== 'anulada';
}

function getSaleDate(sale: Sale): string {
  const raw = sale as unknown as { created_at?: string; createdAt?: string };
  return raw.created_at || raw.createdAt || '';
}

function getMinStock(product: Product): number {
  const raw = product as unknown as { min_stock?: number; minStock?: number };
  return raw.min_stock ?? raw.minStock ?? 5;
}

function getUnit(product: Product): string {
  const raw = product as unknown as { unit?: string; sale_unit?: string };
  return raw.unit || raw.sale_unit || 'u.';
}

export async function runIa1Repositor(products: Product[], sales: Sale[]): Promise<string> {
  const sinStock = products.filter(p => p.active && p.stock <= 0);
  const bajoStock = products.filter(p => p.active && p.stock > 0 && p.stock <= getMinStock(p));

  const vendidosIds = new Set<string>();
  const hace15Dias = Date.now() - 15 * 24 * 60 * 60 * 1000;
  sales
    .filter(s => isConfirmedSale(s) && new Date(getSaleDate(s)).getTime() >= hace15Dias)
    .forEach(s =>
      s.items.forEach(i => {
        const item = i as unknown as { product_id?: string; productId?: string };
        const id = item.product_id || item.productId;
        if (id) vendidosIds.add(id);
      })
    );

  const sinMovimiento = products.filter(
    p => p.active && p.stock > 0 && !vendidosIds.has(p.id)
  );

  const lineas: string[] = ['REPORTE DE STOCK Y REPOSICIÓN'];
  const criticos = [...sinStock, ...bajoStock];
  if (criticos.length > 0) {
    criticos.slice(0, 15).forEach(p => {
      const min = getMinStock(p);
      const sugerido = Math.max(min * 2 - p.stock, 5);
      const unidad = getUnit(p);
      lineas.push(`- ${p.name} (Actual: ${p.stock} ${unidad}) -> Pedir ${sugerido} ${unidad}`);
    });
  } else {
    lineas.push('Todos los productos esenciales tienen buen nivel de stock.');
  }

  if (sinMovimiento.length > 0) {
    lineas.push('\nSUGERENCIA DE OFERTA (Stock sin rotación en 15 días):');
    sinMovimiento.slice(0, 10).forEach(p => {
      lineas.push(`- ${p.name} (Stock: ${p.stock}) - Ideal para combo o promo`);
    });
  }

  const fallback = lineas.join('\n');
  return callGeminiOptional(
    'Eres IA 1, Repositor y Comprador Inteligente de un almacén en Argentina. Sé breve, directo y práctico con viñetas.',
    fallback
  );
}

export async function runIa2AnalistaCaja(
  session: CashSession | null,
  sales: Sale[],
  movements: CashMovement[],
  customers: Customer[],
  _products?: Product[]
): Promise<string> {
  const hoy = new Date().toISOString().slice(0, 10);
  const ventasHoy = sales.filter(s => isConfirmedSale(s) && getSaleDate(s).startsWith(hoy));
  const totalFacturado = ventasHoy.reduce((acc, s) => acc + (s.total || 0), 0);
  const totalCosto = ventasHoy.reduce(
    (acc, s) =>
      acc +
      s.items.reduce((sum, it) => {
        const raw = it as unknown as { cost_price?: number; costPrice?: number; unit_cost?: number };
        const costo = raw.cost_price ?? raw.costPrice ?? raw.unit_cost ?? 0;
        return sum + costo * it.quantity;
      }, 0),
    0
  );
  const egresosHoy = movements
    .filter(m => {
      const raw = m as unknown as { created_at?: string; createdAt?: string };
      const fecha = raw.created_at || raw.createdAt || '';
      return m.type === 'expense' && fecha.startsWith(hoy);
    })
    .reduce((acc, m) => acc + (m.amount || 0), 0);

  const gananciaNeta = totalFacturado - totalCosto - egresosHoy;
  const getDebt = (c: Customer): number => {
    const raw = c as unknown as { current_debt?: number; currentDebt?: number; balance?: number };
    return raw.current_debt ?? raw.currentDebt ?? raw.balance ?? 0;
  };
  const deudores = customers.filter(c => getDebt(c) > 0);
  const deudaTotal = deudores.reduce((acc, c) => acc + getDebt(c), 0);

  const fallback = [
    `REPORTE DE CAJA Y RENTABILIDAD (${hoy}):`,
    `- Ventas confirmadas hoy: ${ventasHoy.length} tickets por $${totalFacturado.toLocaleString('es-AR')}`,
    `- Ganancia neta estimada (descontando costos y gastos): $${gananciaNeta.toLocaleString('es-AR')}`,
    `- Gastos operativos registrados: $${egresosHoy.toLocaleString('es-AR')}`,
    `- Estado de caja actual: ${session ? 'ABIERTA' : 'CERRADA'}`,
    deudores.length > 0
      ? `\nCUENTAS CORRIENTES (FIADOS):\n- ${deudores.length} clientes deben $${deudaTotal.toLocaleString('es-AR')} en total.`
      : '\nSin deudas pendientes en cuenta corriente.',
  ].join('\n');

  return callGeminiOptional(
    'Eres IA 2, Analista Financiero y de Caja de un almacén en Argentina. Resume margen, riesgos y 2 acciones concretas.',
    fallback
  );
}
