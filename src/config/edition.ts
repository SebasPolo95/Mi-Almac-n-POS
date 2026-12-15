import { getSavedLicense } from '../services/licenseService';

export function isAiEditionActive(): boolean {
  if (import.meta.env.VITE_EDITION === 'ai') return true;
  if (typeof window === 'undefined') return false;
  const lic = getSavedLicense();
  if (lic) return lic.record.plan === 'ai';
  return localStorage.getItem('gaevo_edition') === 'ai';
}

export const IS_AI_EDITION = isAiEditionActive();
export const APP_BRAND_NAME = IS_AI_EDITION ? 'GAEVO POS AI' : 'GAEVO POS';
export const GEMINI_API_KEY = import.meta.env.VITE_GEMINI_API_KEY || '';

export const getAppBrandName = () => isAiEditionActive() ? 'GAEVO POS AI' : 'GAEVO POS';
