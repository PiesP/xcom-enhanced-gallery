// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import {
  getLanguageInfo,
  isBaseLanguageCode,
  LANGUAGE_CODES,
  LANGUAGE_OPTIONS,
} from '@shared/constants/i18n/language-types';
import { createTranslator, TRANSLATION_REGISTRY } from '@shared/i18n/translator';
import { describe, expect, it } from 'vite-plus/test';

const expectedLanguages = ['en', 'ko', 'ja', 'zh-CN', 'es', 'ar'] as const;

describe('XCOM language contract', () => {
  it('keeps the shipped choices complete, unique, and in product order', () => {
    expect(LANGUAGE_CODES).toEqual(expectedLanguages);
    expect(LANGUAGE_OPTIONS).toEqual(['auto', ...expectedLanguages]);
    expect(new Set(LANGUAGE_OPTIONS).size).toBe(LANGUAGE_OPTIONS.length);
    expect(Object.keys(TRANSLATION_REGISTRY).sort()).toEqual([...expectedLanguages].sort());
    for (const code of expectedLanguages) {
      expect(TRANSLATION_REGISTRY[code].tb.prev.length).toBeGreaterThan(0);
    }
  });

  it('uses native labels and direction metadata for every product language', () => {
    expect(expectedLanguages.map((code) => getLanguageInfo(code).name)).toEqual([
      'English',
      '한국어',
      '日本語',
      '简体中文',
      'Español',
      'العربية',
    ]);
    expect(expectedLanguages.map((code) => getLanguageInfo(code).dir)).toEqual([
      'ltr',
      'ltr',
      'ltr',
      'ltr',
      'ltr',
      'rtl',
    ]);
  });

  it('accepts only exact canonical product language codes as typed values', () => {
    for (const code of expectedLanguages) {
      expect(isBaseLanguageCode(code)).toBe(true);
    }
    for (const value of ['auto', 'EN', 'zh-cn', 'ja-JP', 'fr', '', null, undefined, 2]) {
      expect(isBaseLanguageCode(value)).toBe(false);
    }
  });

  it('retains English fallback for intentionally partial injected bundles', () => {
    const translator = createTranslator({ bundles: { en: TRANSLATION_REGISTRY.en } });
    expect(translator.translate('ko', 'tb.prev')).toBe('Previous');
    expect(translator.translate('ar', 'tb.prev')).toBe('Previous');
  });

  it.each([
    [
      'en',
      'Previously missing media from this gallery',
      'Download missing media as a separate ZIP',
    ],
    [
      'es',
      'Contenido multimedia omitido anteriormente en esta galería',
      'Descargar el contenido multimedia pendiente en otro ZIP',
    ],
    ['ar', 'الوسائط التي لم تُضمَّن سابقًا من هذا المعرض', 'تنزيل الوسائط الناقصة في ملف ZIP منفصل'],
  ] as const)('renders count-neutral ZIP recovery text in %s', (language, scope, recovery) => {
    const translator = createTranslator();
    for (const [total, count] of [
      [1, 1],
      [5, 2],
    ] as const) {
      expect(
        translator.translate(language, 'msg.dl.bulkOutcome.scopeSupplementary', { total })
      ).toBe(`${scope} (${total}).`);
      expect(translator.translate(language, 'msg.dl.bulkOutcome.recoverMissing', { count })).toBe(
        `${recovery} (${count})`
      );
    }
  });

  it('keeps the Arabic ZIP scope independent of the quantity', () => {
    const translator = createTranslator();
    for (const total of [2, 3, 11, 20]) {
      expect(translator.translate('ar', 'msg.dl.bulkOutcome.scope', { total })).toBe(
        `الوسائط المعروضة في هذا المعرض (${total}).`
      );
    }
  });

  it('keeps Spanish ZIP counts readable with zero, one or several omissions', () => {
    const translator = createTranslator();
    for (const [included, omitted] of [
      [1, 1],
      [1, 0],
      [5, 2],
    ] as const) {
      expect(translator.translate('es', 'msg.dl.bulkOutcome.counts', { included, omitted })).toBe(
        `En el ZIP (${included}) · Sin incluir (${omitted})`
      );
    }
  });

  describe.each([
    ['en', 'Failed downloads', 'In the ZIP', 'Left out'],
    ['es', 'Descargas fallidas', 'En el ZIP', 'Sin incluir'],
    ['ar', 'العناصر التي تعذّر تنزيلها', 'في ملف ZIP', 'لم تُضمَّن'],
  ] as const)('partial ZIP notices in %s', (language, failures, included, omitted) => {
    const translator = createTranslator();

    it('renders a count-neutral partial failure notice', () => {
      for (const count of [1, 5]) {
        expect(translator.translate(language, 'msg.dl.part.b', { count })).toBe(
          `${failures} (${count}).`
        );
      }
    });

    it('renders count-neutral totals before the existing memory guidance', () => {
      const guidance = translator.translate(language, 'msg.dl.resourceLimit');
      for (const [count, failed] of [
        [1, 1],
        [5, 2],
      ] as const) {
        expect(translator.translate(language, 'msg.dl.part.resourceLimit', { count, failed })).toBe(
          `${included} (${count}) · ${omitted} (${failed}). ${guidance}`
        );
      }
    });
  });
});
