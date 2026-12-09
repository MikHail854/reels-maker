/// <reference types="node" />
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  CAPTION_SCENES,
  type CaptionBank,
  type CaptionSlot,
  type CaptionTemplate,
  captionTemplateSlots,
  loadCaptionBankRu,
  parseCaptionBank,
} from '../src/captions';

const RAW: unknown = JSON.parse(
  readFileSync(new URL('../captions/ru.json', import.meta.url), 'utf8'),
);
const BANK: CaptionBank = parseCaptionBank(RAW);
const TEMPLATES = BANK.templates;

// Realistic slot values (prd 3.22.8.3): the shortest and the longest fill bound the length rule.
const SHORT_FILL: Readonly<Record<CaptionSlot, string>> = {
  place: 'Казбеги',
  time: '6 утра',
  dayPart: 'день',
  date: '1 мая',
  days: '2 дня',
};
const LONG_FILL: Readonly<Record<CaptionSlot, string>> = {
  place: 'Санкт-Петербург',
  time: '11 вечера',
  dayPart: 'вечер',
  date: '14 сентября',
  days: '14 дней',
};

// prd 3.22.8.2
const BANNED_STEMS = [
  'незабываем',
  'волшебн',
  'атмосферн',
  'окунул',
  'невероятн',
  'потрясающ',
  'райск',
  'сказочн',
  'лучшие моменты',
  'эмоци',
  'впечатлени',
  'делюсь',
  'подписыва',
  'лайк',
  'пишите в комментари',
];
const WE_WORDS = /(?<![\p{L}])(мы|нас|нам|нами)(?![\p{L}])/iu;
const PREPOSITIONS = new Set(
  'в во на из к ко по у с со до от о об обо за под над при через для без про из-за из-под'.split(
    ' ',
  ),
);

function fill(text: string, values: Readonly<Record<CaptionSlot, string>>): string {
  return text.replace(/\{(\w+)\}/g, (_, slot: CaptionSlot) => values[slot]);
}

function emojiCount(text: string): number {
  const segmenter = new Intl.Segmenter('ru', { granularity: 'grapheme' });
  return [...segmenter.segment(text)].filter((s) => /\p{Extended_Pictographic}/u.test(s.segment))
    .length;
}

function stripEmoji(text: string): string {
  return text.replace(/[\p{Extended_Pictographic}️‍]/gu, '');
}

function countBy(pred: (t: CaptionTemplate) => boolean): number {
  return TEMPLATES.filter(pred).length;
}

describe('caption phrase bank ru', () => {
  describe('style rules on every template (prd 3.22.8.2)', () => {
    it.each(TEMPLATES.map((t) => [t.id, t] as const))(
      'keeps %s within 40..140 characters when filled with short and long values',
      (_, t) => {
        // prd 3.22.8.2: 40–140 characters
        const lengths = [fill(t.text, SHORT_FILL), fill(t.text, LONG_FILL)].map(
          (s) => [...s].length,
        );

        expect(Math.min(...lengths)).toBeGreaterThanOrEqual(40);
        expect(Math.max(...lengths)).toBeLessThanOrEqual(140);
      },
    );

    it.each(TEMPLATES.map((t) => [t.id, t] as const))('has 1 or 2 emoji in %s', (_, t) => {
      // prd 3.22.8.2: exactly 1 or 2 emoji
      const count = emojiCount(t.text);

      expect(count).toBeGreaterThanOrEqual(1);
      expect(count).toBeLessThanOrEqual(2);
    });

    it.each(TEMPLATES.map((t) => [t.id, t] as const))(
      'has at most one «!» and no «?» or «#» in %s',
      (_, t) => {
        // prd 3.22.8.2
        expect(t.text.split('!').length - 1).toBeLessThanOrEqual(1);
        expect(t.text).not.toContain('?');
        expect(t.text).not.toContain('#');
      },
    );

    it.each(TEMPLATES.map((t) => [t.id, t] as const))('uses no banned word in %s', (_, t) => {
      // prd 3.22.8.2
      const lower = t.text.toLowerCase();

      expect(BANNED_STEMS.filter((stem) => lower.includes(stem))).toEqual([]);
    });

    it.each(TEMPLATES.filter((t) => !t.people).map((t) => [t.id, t] as const))(
      'avoids «мы» in %s when the template is not a people template',
      (_, t) => {
        // prd 3.22.8.2: no «мы» unless the carousel has a people slide
        expect(t.text).not.toMatch(WE_WORDS);
      },
    );
  });

  describe('slots (prd 3.22.8.3)', () => {
    it.each(TEMPLATES.filter((t) => t.needs.includes('place')).map((t) => [t.id, t] as const))(
      'puts {place} at a sentence start or before punctuation, never after a preposition, in %s',
      (_, t) => {
        const index = t.text.indexOf('{place}');
        const before = stripEmoji(t.text.slice(0, index)).trimEnd();
        const after = t.text.slice(index + '{place}'.length);
        const prevWord = /([\p{L}-]+)$/u.exec(before)?.[1]?.toLowerCase() ?? '';

        const sentenceStart = before === '' || /[.!…:]$/u.test(before);
        const beforePunctuation = /^\s?[,.—–-]/u.test(after);
        expect(sentenceStart || beforePunctuation).toBe(true);
        expect(PREPOSITIONS.has(prevWord)).toBe(false);
      },
    );

    it.each(TEMPLATES.filter((t) => t.needs.includes('dayPart')).map((t) => [t.id, t] as const))(
      'never starts a sentence with the lower-case {dayPart} in %s',
      (_, t) => {
        const before = stripEmoji(t.text.slice(0, t.text.indexOf('{dayPart}'))).trimEnd();

        expect(before === '' || /[.!…]$/u.test(before)).toBe(false);
      },
    );

    it('lists exactly the used slots in needs', () => {
      for (const t of TEMPLATES) {
        expect([...t.needs].sort(), t.id).toEqual([...captionTemplateSlots(t.text)].sort());
      }
    });
  });

  describe('counts (prd 3.22.8.3)', () => {
    it.each(CAPTION_SCENES)('has at least 8 chapter templates for scene %s', (scene) => {
      expect(countBy((t) => t.kind === 'chapter' && t.scene === scene)).toBeGreaterThanOrEqual(8);
    });

    it.each(CAPTION_SCENES)('has at least 3 templates without {place} for scene %s', (scene) => {
      expect(
        countBy((t) => t.kind === 'chapter' && t.scene === scene && !t.needs.includes('place')),
      ).toBeGreaterThanOrEqual(3);
    });

    it('has at least 12 chapter templates for any scene', () => {
      expect(countBy((t) => t.kind === 'chapter' && t.scene === 'any')).toBeGreaterThanOrEqual(12);
    });

    it('has at least 10 summary templates', () => {
      expect(countBy((t) => t.kind === 'summary')).toBeGreaterThanOrEqual(10);
    });

    it('keeps at least 6 summary templates usable for a 1-day trip', () => {
      expect(
        countBy((t) => t.kind === 'summary' && t.minDays === undefined),
      ).toBeGreaterThanOrEqual(6);
    });

    it('marks the multi-day summary lines with minDays 2', () => {
      const ids = TEMPLATES.filter((t) => t.minDays !== undefined).map((t) => [t.id, t.minDays]);

      expect(ids).toEqual([
        ['summary-04', 2],
        ['summary-05', 2],
        ['summary-10', 2],
      ]);
    });
  });
});

describe('parseCaptionBank', () => {
  function bankWith(patch: Record<string, unknown>): unknown {
    const template = {
      id: 'x-01',
      kind: 'chapter',
      scene: 'any',
      dayPart: 'any',
      people: false,
      needs: ['place'],
      text: '{place}. Текст',
    };
    return { version: 1, templates: [{ ...template, ...patch }] };
  }

  it('accepts a valid template', () => {
    expect(parseCaptionBank(bankWith({})).templates).toHaveLength(1);
  });

  it('rejects needs that differ from the slots of the text', () => {
    expect(() => parseCaptionBank(bankWith({ needs: [] }))).toThrow(/needs must equal/);
  });

  it('rejects an unknown slot', () => {
    expect(() => parseCaptionBank(bankWith({ text: '{city}. Текст', needs: [] }))).toThrow(
      /unknown slots city/,
    );
  });

  it('rejects minDays on a chapter template', () => {
    expect(() => parseCaptionBank(bankWith({ minDays: 2 }))).toThrow(/summary templates only/);
  });

  it('rejects minDays below 2', () => {
    expect(() => parseCaptionBank(bankWith({ kind: 'summary', minDays: 1 }))).toThrow();
  });

  it('accepts minDays on a summary template', () => {
    const bank = parseCaptionBank(bankWith({ kind: 'summary', minDays: 3 }));

    expect(bank.templates[0]?.minDays).toBe(3);
  });

  it('rejects an unknown scene', () => {
    expect(() => parseCaptionBank(bankWith({ scene: 'desert' }))).toThrow();
  });

  it('rejects duplicate ids', () => {
    const bank = bankWith({}) as { version: number; templates: unknown[] };

    expect(() =>
      parseCaptionBank({ ...bank, templates: [...bank.templates, ...bank.templates] }),
    ).toThrow(/duplicate template id x-01/);
  });
});

describe('loadCaptionBankRu', () => {
  it('loads the same bank as the committed json', async () => {
    const bank = await loadCaptionBankRu();

    expect(bank).toEqual(BANK);
  });
});
