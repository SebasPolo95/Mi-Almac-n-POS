import { GEMINI_API_KEY } from '../config/edition';
import { Product, Sale, CashSession, CashMovement, Customer } from '../types';

export type AiRole = 'repositor' | 'analista_caja' | 'promos_precios';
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const host = ['generativelanguage', 'googleapis', 'com'].join('.');
    const endpoint = `https://${host}/v1beta/models/gemini-2.5-flash-lite:generateContent`;
    const res = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: fallbackText }] }],
        generationConfig: {
          maxOutputTokens: 320,
          temperature: 0.4,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
    });
    if (!res.ok) return fallbackText;
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
    return text || fallbackText;
  } catch {
    return fallbackText;
  } finally {
    clearTimeout(timer);
  }
}

function getLocalDateKey(isoOrDate: string | Date = new Date()): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-CA'); // YYYY-MM-DD en hora local del dispositivo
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
  const hoyLocal = getLocalDateKey(new Date());

  const ventasAnalizadas = sales.filter(s => {
    if (!isConfirmedSale(s)) return false;
    if (session?.id) {
      const sSession = (s as unknown as { session_id?: string; cash_session_id?: string }).session_id ||
        (s as unknown as { cash_session_id?: string }).cash_session_id;
      if (sSession) return sSession === session.id;
    }
    return getLocalDateKey(getSaleDate(s)) === hoyLocal;
  });

  const totalFacturado = ventasAnalizadas.reduce((acc, s) => acc + (s.total || 0), 0);
  const totalCosto = ventasAnalizadas.reduce(
    (acc, s) =>
      acc +
      s.items.reduce((sum, it) => {
        const raw = it as unknown as { cost_price?: number; costPrice?: number; unit_cost?: number };
        const costo = raw.cost_price ?? raw.costPrice ?? raw.unit_cost ?? 0;
        return sum + costo * it.quantity;
      }, 0),
    0
  );

  const movsAnalizados = movements.filter(m => {
    if (session?.id && m.session_id) return m.session_id === session.id;
    const raw = m as unknown as { created_at?: string; createdAt?: string };
    return getLocalDateKey(raw.created_at || raw.createdAt || '') === hoyLocal;
  });

  const ingresosManuales = movsAnalizados
    .filter(m => m.type === 'income')
    .reduce((acc, m) => acc + (m.amount || 0), 0);

  const gastosOperativos = movsAnalizados
    .filter(m => m.type === 'expense')
    .reduce((acc, m) => acc + (m.amount || 0), 0);

  const retiros = movsAnalizados
    .filter(m => m.type === 'withdrawal')
    .reduce((acc, m) => acc + (m.amount || 0), 0);

  const gananciaBruta = totalFacturado - totalCosto;
  const gananciaNeta = gananciaBruta - gastosOperativos;

  const getDebt = (c: Customer): number => {
    const raw = c as unknown as { current_debt?: number; currentDebt?: number; balance?: number };
    return raw.current_debt ?? raw.currentDebt ?? raw.balance ?? 0;
  };
  const deudores = customers.filter(c => getDebt(c) > 0);
  const deudaTotal = deudores.reduce((acc, c) => acc + getDebt(c), 0);

  const fallback = [
    `REPORTE DE CAJA Y RENTABILIDAD (${hoyLocal}):`,
    `- Ventas confirmadas (${session ? 'turno actual' : 'hoy'}): ${ventasAnalizadas.length} tickets por $${totalFacturado.toLocaleString('es-AR')}`,
    `- Margen bruto (ventas menos costo de mercadería): $${gananciaBruta.toLocaleString('es-AR')}`,
    `- Gastos operativos del turno: $${gastosOperativos.toLocaleString('es-AR')}${retiros > 0 ? ` · Retiros: $${retiros.toLocaleString('es-AR')}` : ''}`,
    `- Ganancia neta estimada: $${gananciaNeta.toLocaleString('es-AR')}`,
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

export async function runIa3PromosPrecios(products: Product[], sales: Sale[]): Promise<string> {
  const activos = products.filter(p => p.active);

  // 1. Productos con margen bruto apretado (< 18%) frente al costo
  const margenBajo = activos
    .map(p => {
      const raw = p as unknown as { cost_price?: number; costPrice?: number; sale_price?: number; salePrice?: number; price?: number };
      const costo = raw.cost_price ?? raw.costPrice ?? 0;
      const venta = raw.sale_price ?? raw.salePrice ?? raw.price ?? 0;
      const margen = venta > 0 && costo > 0 ? ((venta - costo) / venta) * 100 : 100;
      const sugerido = costo > 0 ? Math.ceil((costo * 1.3) / 50) * 50 : venta;
      return { name: p.name, costo, venta, margen, sugerido };
    })
    .filter(x => x.costo > 0 && x.venta > 0 && x.margen < 18)
    .sort((a, b) => a.margen - b.margen);

  // 2. Productos con stock disponible sin ventas en los últimos 15 días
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

  const sinRotacion = activos
    .filter(p => p.stock >= 3 && !vendidosIds.has(p.id))
    .sort((a, b) => b.stock - a.stock);

  const mayorStock = activos
    .filter(p => p.stock >= 3 && vendidosIds.has(p.id))
    .sort((a, b) => b.stock - a.stock);

  const candidatosPromo = [...sinRotacion, ...mayorStock].slice(0, 4);

  const secciones: string[] = ['AJUSTE DE PRECIOS Y MÁRGENES'];
  if (margenBajo.length > 0) {
    margenBajo.slice(0, 8).forEach(m => {
      secciones.push(
        `- ${m.name}: Costo $${m.costo.toLocaleString('es-AR')} · Venta $${m.venta.toLocaleString('es-AR')} (Margen ${m.margen.toFixed(1)}%) -> Sugerido: $${m.sugerido.toLocaleString('es-AR')}`
      );
    });
  } else {
    secciones.push('- Todos tus productos con costo cargado mantienen un margen saludable (>= 18%).');
  }

  secciones.push('\nMENSAJE LISTO PARA WHATSAPP / ESTADOS:');
  if (candidatosPromo.length > 0) {
    const listaPromo = candidatosPromo
      .map(p => {
        const raw = p as unknown as { sale_price?: number; salePrice?: number; price?: number };
        const venta = raw.sale_price ?? raw.salePrice ?? raw.price ?? 0;
        const promo = venta > 0 ? Math.floor((venta * 0.9) / 50) * 50 : 0;
        return `• ${p.name}${promo > 0 ? ` a solo $${promo.toLocaleString('es-AR')}` : ''}`;
      })
      .join('\n');
    secciones.push(
      `🛒 ¡OFERTAS DEL DÍA EN EL ALMACÉN! 🔥\nAprovechá estos precios especiales hasta agotar stock:\n${listaPromo}\n📍 ¡Te esperamos hoy o pedinos por acá!`
    );
  } else {
    secciones.push(
      '🛒 ¡PROMO ESPECIAL DE LA SEMANA! 🔥\nLlevando 2 unidades en productos seleccionados tenés descuento en el acto.\n📍 ¡Pasá por el almacén o escribinos por WhatsApp!'
    );
  }

  const fallback = secciones.join('\n');
  return callGeminiOptional(
    'Eres IA 3, Especialista en Precios y Marketing de un almacén en Argentina. Mantén dos bloques claros: 1) Alertas de precios/márgenes y 2) Un mensaje corto, vendedor y con emojis listo para copiar y pegar en WhatsApp.',
    fallback
  );
}



