import { describe, expect, it } from 'vitest';
import { accessLang, accessRequiredPage } from '../src/http.js';

describe('access-required page language (accessLang)', () => {
  it('?lang= wins; an unsupported one is skipped', () => {
    expect(accessLang('ru', 'es-ES')).toBe('ru');
    expect(accessLang('ES', undefined)).toBe('es');
    expect(accessLang('fr', 'ru-RU')).toBe('ru');
  });
  it('then Accept-Language by q, ties in header order; q=0 never', () => {
    expect(accessLang(null, 'fr-CH, fr;q=0.9, es;q=0.8, ru;q=0.7')).toBe('es');
    expect(accessLang(null, 'ru;q=0.5, es;q=0.6')).toBe('es');
    expect(accessLang(null, 'es;q=0, ru')).toBe('ru');
    expect(accessLang(null, 'en-GB,es;q=0.9')).toBe('en');
  });
  it('else English: no header, *, garbage', () => {
    expect(accessLang(null, undefined)).toBe('en');
    expect(accessLang(null, '*')).toBe('en');
    expect(accessLang(null, ';;,q=,')).toBe('en');
  });
  it('the page says its language and has no text left in another one', () => {
    const ru = accessRequiredPage('/artifacts/a.html', 'ru');
    expect(ru).toContain('<html lang="ru">');
    expect(ru).not.toMatch(/Access|Acceso/);
  });
});
