import { Product } from '../types';

export function normalizeSearchText(input: string): string {
  return String(input || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function boundedEditDistance(a: string, b: string, maxDist: number): number {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;
  if (lenA === 0) return lenB;
  if (lenB === 0) return lenA;

  let prev = new Array<number>(lenB + 1);
  let curr = new Array<number>(lenB + 1);
  for (let j = 0; j <= lenB; j++) prev[j] = j;

  for (let i = 1; i <= lenA; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j++) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[lenB];
}

export interface SearchProductsOptions {
  category?: string;
  favoritesOnly?: boolean;
  limit?: number;
}

export function searchProducts(
  products: Product[],
  rawQuery: string,
  options: SearchProductsOptions = {}
): Product[] {
  const limit = options.limit ?? 40;
  const categoryNorm = options.category && options.category !== 'Todas'
    ? normalizeSearchText(options.category)
    : '';

  const baseList = products.filter((p) => {
    if (options.favoritesOnly && !p.is_favorite) return false;
    if (categoryNorm && normalizeSearchText(p.category) !== categoryNorm) return false;
    return true;
  });

  const qNorm = normalizeSearchText(rawQuery);
  if (!qNorm) {
    return [...baseList]
      .sort((a, b) => {
        if (Boolean(a.is_favorite) !== Boolean(b.is_favorite)) {
          return a.is_favorite ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
      })
      .slice(0, limit);
  }

  // 1. Prioridad máxima: coincidencia exacta por código de barras o código interno
  const exactCodeMatches = baseList.filter((p) => {
    const bc = normalizeSearchText(p.barcode);
    const ic = normalizeSearchText(p.internal_code);
    return (bc && bc === qNorm) || (ic && ic === qNorm);
  });
  if (exactCodeMatches.length > 0) {
    return exactCodeMatches.slice(0, limit);
  }

  // 2. Coincidencia por múltiples palabras (insensible a tildes y orden)
  const queryTokens = qNorm.split(/\s+/).filter(Boolean);
  const directScored: { product: Product; score: number }[] = [];
  const directIds = new Set<string>();

  for (const p of baseList) {
    const nameNorm = normalizeSearchText(p.name);
    const bcNorm = normalizeSearchText(p.barcode);
    const icNorm = normalizeSearchText(p.internal_code);
    const catNorm = normalizeSearchText(p.category);
    const supNorm = normalizeSearchText(p.supplier);
    const haystack = `${nameNorm} ${bcNorm} ${icNorm} ${catNorm} ${supNorm}`;

    const allMatch = queryTokens.every((t) => haystack.includes(t));
    if (allMatch) {
      let score = 0;
      if (bcNorm.startsWith(qNorm) || icNorm.startsWith(qNorm)) score += 120;
      if (nameNorm.startsWith(qNorm)) score += 100;
      if (p.is_favorite) score += 20;
      directScored.push({ product: p, score });
      directIds.add(p.id);
    }
  }

  directScored.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name));

  // Evitar búsqueda difusa innecesaria si ya hay suficientes resultados exactos/multipalabra
  if (directScored.length >= 5 || qNorm.length < 3) {
    return directScored.slice(0, limit).map((d) => d.product);
  }

  // 3. Fallback acotado con tolerancia a errores tipográficos
  const fuzzyScored: { product: Product; score: number }[] = [];
  for (const p of baseList) {
    if (directIds.has(p.id)) continue;
    const nameWords = normalizeSearchText(p.name).split(/\s+/).filter(Boolean);
    if (nameWords.length === 0) continue;

    let matchedAll = true;
    let totalDist = 0;

    for (const qt of queryTokens) {
      if (qt.length < 3) {
        if (!nameWords.some((w) => w.includes(qt))) {
          matchedAll = false;
          break;
        }
        continue;
      }
      const maxDist = qt.length >= 6 ? 2 : 1;
      let bestDist = maxDist + 1;
      for (const nw of nameWords) {
        if (nw.includes(qt)) {
          bestDist = 0;
          break;
        }
        const d = boundedEditDistance(qt, nw, maxDist);
        if (d < bestDist) bestDist = d;
        if (bestDist === 0) break;
      }
      if (bestDist > maxDist) {
        matchedAll = false;
        break;
      }
      totalDist += bestDist;
    }

    if (matchedAll) {
      const score = 50 - totalDist * 15 + (p.is_favorite ? 10 : 0);
      fuzzyScored.push({ product: p, score });
    }
  }

  fuzzyScored.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name));
  return [...directScored, ...fuzzyScored].slice(0, limit).map((d) => d.product);
}
