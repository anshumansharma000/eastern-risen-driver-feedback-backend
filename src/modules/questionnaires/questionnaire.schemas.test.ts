import { Check } from 'typebox/value';
import { describe, expect, it } from 'vitest';
import {
  consentBodySchema,
  createQuestionnaireBodySchema,
  questionInputSchema,
} from './questionnaire.schemas.js';

describe('questionnaire purpose contract', () => {
  it('requires a supported purpose when creating a questionnaire', () => {
    expect(
      Check(createQuestionnaireBodySchema, {
        name: 'Arrival feedback',
        purpose: 'ARRIVAL_EXPERIENCE',
      }),
    ).toBe(true);
    expect(Check(createQuestionnaireBodySchema, { name: 'Missing purpose' })).toBe(false);
    expect(Check(createQuestionnaireBodySchema, { name: 'Unknown', purpose: 'OTHER' })).toBe(false);
  });

  it('accepts arrival, tour experience, and coordination reporting categories', () => {
    for (const category of ['ARRIVAL_EXPERIENCE', 'TOUR_EXPERIENCE', 'TOUR_COORDINATION']) {
      expect(
        Check(questionInputSchema, {
          stableKey: `${category.toLowerCase()}_rating`,
          prompt: 'Rate this experience',
          questionType: 'STAR_RATING',
          category,
          isRequired: true,
          contributesToScore: true,
          scoreMin: 1,
          scoreMax: 5,
          options: [],
        }),
      ).toBe(true);
    }
  });
});

describe('feedback translations', () => {
  const question = {
    stableKey: 'safe',
    prompt: 'Was the ride safe?',
    questionType: 'YES_NO',
    category: 'DRIVING_SAFETY',
    isRequired: true,
    contributesToScore: false,
    options: [
      { valueKey: 'yes', label: 'Yes' },
      { valueKey: 'no', label: 'No' },
    ],
  };
  const translations = { hi: 'हाँ', mr: 'होय', gu: 'હા' };

  it('allows omitted or partial translations for prompts, options and consent', () => {
    expect(Check(questionInputSchema, question)).toBe(true);
    expect(
      Check(questionInputSchema, {
        ...question,
        translations: { mr: 'प्रवास सुरक्षित होता का?' },
        options: [{ ...question.options[0], translations }, question.options[1]],
      }),
    ).toBe(true);
    expect(
      Check(consentBodySchema, { content: 'I agree', translations: { gu: 'હું સંમત છું' } }),
    ).toBe(true);
  });

  it('rejects unsupported languages, blank translations and oversized text', () => {
    expect(Check(questionInputSchema, { ...question, translations: { fr: 'Oui' } })).toBe(false);
    expect(Check(questionInputSchema, { ...question, translations: { hi: '  ' } })).toBe(false);
    expect(
      Check(questionInputSchema, { ...question, translations: { mr: 'अ'.repeat(1001) } }),
    ).toBe(false);
    expect(
      Check(questionInputSchema, {
        ...question,
        options: [{ ...question.options[0], translations: { gu: 'હ'.repeat(201) } }],
      }),
    ).toBe(false);
    expect(
      Check(consentBodySchema, { content: 'I agree', translations: { gu: 'હ'.repeat(20001) } }),
    ).toBe(false);
  });
});
