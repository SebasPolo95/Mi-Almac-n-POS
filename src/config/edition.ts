export const IS_AI_EDITION =
  import.meta.env.VITE_EDITION === 'ai' ||
  import.meta.env.VITE_APP_EDITION === 'ai';

export const APP_BRAND_NAME = IS_AI_EDITION ? 'GAEVO POS AI' : 'GAEVO POS';
export const GEMINI_API_KEY = (import.meta.env.VITE_GEMINI_API_KEY || '').trim();

export function isAiEditionActive(): boolean {
  try {
    if (localStorage.getItem('gaevo_edition') === 'ai') return true;
    const raw = localStorage.getItem('gaevo_license_state');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.record?.activo && parsed?.record?.plan === 'ai') return true;
    }
  } catch {
    // ignorar errores de lectura local
  }
  return IS_AI_EDITION;
}

export function getAppBrandName(): string {
  return isAiEditionActive() ? 'GAEVO POS AI' : 'GAEVO POS';
}
