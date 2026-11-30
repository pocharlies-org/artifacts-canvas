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
  it('q in any case, spaces around "=", clamped to 0..1 (RFC 9110 §12.4.2)', () => {
    // Q=0 is q=0: never Spanish
    expect(accessLang(null, 'es;Q=0, ru')).toBe('ru');
    expect(accessLang(null, 'es;Q=0.9, ru;q=0.8')).toBe('es');
    // q=2 counts as 1: a tie with the first entry, which wins by header order
    expect(accessLang(null, 'ru;q=2')).toBe('ru');
    expect(accessLang(null, 'es, ru;q=2')).toBe('es');
    expect(accessLang(null, 'ru;q=-1, es;q=0.1')).toBe('es');
    // spaces around ";" and "="
    expect(accessLang(null, 'es ; q = 0.5')).toBe('es');
    expect(accessLang(null, 'es ; q = 0.5, ru ; q = 0.6')).toBe('ru');
    expect(accessLang(null, 'ru ;q= 0.4, es; Q =0.5')).toBe('es');
    // a q that is no number is 0
    expect(accessLang(null, 'ru;q=abc, es;q=0.1')).toBe('es');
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
