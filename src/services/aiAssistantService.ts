import { GEMINI_API_KEY } from '../config/edition';
import { Product, Sale, CashSession, CashMovement, Customer } from '../types';

export type AiRole = 'repositor' | 'analista_caja';

async function callGeminiOptional(systemPrompt: string, fallbackText: string): Promise<string> {
  if (!GEMINI_API_KEY) return fallbackText;
  try {
    const res = await fetch(
      `https://googleapis.com{GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: fallbackText }] }],
        }),
      }
    );
    if (!res.ok) return fallbackText;
    const data = await res.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text || fallbackText;
  } catch {
    return fallbackText;
  }
}

export async function runIa1Repositor(products: Product[], sales: Sale[]): Promise<string> {
  const sinStock = products.filter(p => p.active && p.stock <= 0);
  const bajoStock = products.filter(p => p.active && p.stock > 0 && p.stock <= (p.min_stock || 5));

  const vendidosIds = new Set<string>();
  const hace15Dias = Date.now() - 15 * 24 * 60 * 60 * 1000;
  sales
    .filter(s => s.status !== 'voided' && new Date(s.created_at).getTime() >= hace15Dias)
    .forEach(s => s.items.forEach(i => vendidosIds.add(i.product_id)));

  const sinMovimiento = products.filter(p => p.active && p.stock > 0 && !vendidosIds.has(p.id)).slice(0, 6);

  const lineas: string[] = [
    `📦 DIAGNÓSTICO DE INVENTARIO (${products.filter(p => p.active).length} artículos activos):`,
    `• Quiebre total (Stock 0): ${sinStock.length} productos.`,
    `• Stock crítico (al mínimo): ${bajoStock.length} productos.`,
  ];

  if (sinStock.length > 0 || bajoStock.length > 0) {
    lineas.push('\n🛒 LISTA SUGERIDA DE REPOSICIÓN:');
    [...sinStock, ...bajoStock].slice(0, 10).forEach(p => {
      const sugerido = Math.max((p.min_stock || 5) * 2 - p.stock, 5);
      const unidad = 'u.';
      lineas.push(`- ${p.name} (Actual: ${p.stock} ${unidad}) → Pedir ${sugerido} ${unidad}`);
    });
  } else {
    lineas.push('\n✅ Todos los productos esenciales tienen buen nivel de stock.');
  }

  if (sinMovimiento.length > 0) {
    lineas.push('\n💡 SUGERENCIA DE OFERTA (Stock sin rotación en 15 días):');
    sinMovimiento.forEach(p => lineas.push(`- ${p.name} (Stock: ${p.stock}) → Ideal para combo o promo`));
  }

  const fallback = lineas.join('\n');
  return callGeminiOptional(
    'Eres IA 1, Repositor y Comprador Inteligente de un almacén en Argentina. Sé breve, directo y práctico con viñetas.',
    fallback
  );
}

export async function runIa2AnalistaCaja(
  session: CashSession | null | undefined,
  sales: Sale[],
  movements: CashMovement[],
  customers: Customer[],
  products: Product[]
): Promise<string> {
  const hoy = new Date().toISOString().slice(0, 10);
  const ventasHoy = sales.filter(s => s.status !== 'voided' && s.created_at.startsWith(hoy));
  const totalFacturado = ventasHoy.reduce((acc, s) => acc + s.total, 0);

  const costMap = new Map(products.map(p => [p.id, p.cost_price || 0]));
  const totalCosto = ventasHoy.reduce(
    (acc, s) => acc + s.items.reduce((sum, it) => sum + (costMap.get(it.product_id) || 0) * it.quantity, 0),
    0
  );

  const egresosHoy = movements
    .filter(m => m.type === 'expense' && m.created_at.startsWith(hoy))
    .reduce((acc, m) => acc + m.amount, 0);

  const gananciaNeta = totalFacturado - totalCosto - egresosHoy;
  const deudores = customers.filter(c => (c.balance || 0) > 0);
  const deudaTotal = deudores.reduce((acc, c) => acc + (c.balance || 0), 0);

  const fallback = [
    `📊 REPORTE DE CAJA Y RENTABILIDAD (${hoy}):`,
    `• Ventas confirmadas hoy: ${ventasHoy.length} tickets por $${totalFacturado.toLocaleString('es-AR')}`,
    `• Ganancia neta estimada (descontando costos y gastos): $${gananciaNeta.toLocaleString('es-AR')}`,
    `• Gastos operativos registrados: $${egresosHoy.toLocaleString('es-AR')}`,
    `• Estado de caja actual: ${session ? 'ABIERTA' : 'CERRADA'}`,
    deudores.length > 0
      ? `\n📒 CUENTAS CORRIENTES (FIADOS):\n• ${deudores.length} clientes deben $${deudaTotal.toLocaleString('es-AR')} en total.`
      : '\n✅ Sin deudas pendientes en cuenta corriente.',
  ].join('\n');

  return callGeminiOptional(
    'Eres IA 2, Analista Financiero y de Caja de un almacén en Argentina. Resume margen, riesgos y 2 acciones concretas.',
    fallback
  );
}
