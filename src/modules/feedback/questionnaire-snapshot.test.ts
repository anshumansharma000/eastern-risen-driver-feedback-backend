import { describe, expect, it } from 'vitest';
import {
  buildCompositeQuestionnaireSnapshot,
  flattenCompositeQuestions,
  questionTranslations,
  questionsForSubmission,
  type FeedbackQuestionnaireSection,
} from './questionnaire-snapshot.js';
import { validateFeedbackAnswers } from './answer.validator.js';

function section(
  purpose: FeedbackQuestionnaireSection['purpose'],
  displayOrder: number,
): FeedbackQuestionnaireSection {
  return {
    purpose,
    displayOrder,
    version: {
      id: `${purpose}-version`,
      questionnaireId: `${purpose}-questionnaire`,
      versionNumber: 1,
      questions: [
        {
          id: `${purpose}-question`,
          stableKey: `${purpose.toLowerCase()}_rating`,
          prompt: 'Rate this section',
          questionType: 'STAR_RATING',
          category:
            purpose === 'ARRIVAL_EXPERIENCE'
              ? 'ARRIVAL_EXPERIENCE'
              : purpose === 'TOUR_EXPERIENCE'
                ? 'TOUR_EXPERIENCE'
                : 'OVERALL_EXPERIENCE',
          status: 'ACTIVE',
          isRequired: true,
          displayOrder: 0,
          contributesToScore: true,
          scoreMin: 1,
          scoreMax: 5,
          options: [],
        },
      ],
    },
  };
}

describe('composite questionnaire snapshots', () => {
  it('localizes prompts and selected labels without changing the canonical snapshot or scores', () => {
    const original = section('DRIVER_FEEDBACK', 0);
    const question = {
      ...original.version.questions[0]!,
      prompt: 'Which services did you use?',
      translations: { gu: 'તમે કઈ સેવાઓનો ઉપયોગ કર્યો?' },
      questionType: 'MULTIPLE_CHOICE' as const,
      options: [
        {
          valueKey: 'a',
          label: 'Airport',
          translations: { gu: 'એરપોર્ટ' },
          scoreValue: 4,
          displayOrder: 0,
        },
        { valueKey: 'b', label: 'Hotel', scoreValue: 2, displayOrder: 1 },
      ],
    };
    const sections = [{ ...original, version: { ...original.version, questions: [question] } }];
    const snapshot = buildCompositeQuestionnaireSnapshot(sections);
    const before = structuredClone(snapshot);
    const answers = validateFeedbackAnswers(questionsForSubmission(snapshot, sections, 'gu'), [
      { questionId: question.id, value: ['b', 'a'] },
    ]);
    expect(answers[0]).toMatchObject({
      questionPromptSnapshot: 'તમે કઈ સેવાઓનો ઉપયોગ કર્યો?',
      numericScore: 3,
      answerPayload: {
        options: [
          { optionKey: 'b', label: 'Hotel' },
          { optionKey: 'a', label: 'એરપોર્ટ' },
        ],
      },
    });
    expect(snapshot).toEqual(before);
    expect(questionTranslations(sections)[0]?.translations).toEqual(question.translations);
    expect(questionsForSubmission(snapshot, sections, 'en')).toEqual(
      flattenCompositeQuestions(snapshot),
    );
  });

  it('uses fixed section ordering and passenger-facing titles', () => {
    const snapshot = buildCompositeQuestionnaireSnapshot([
      section('TOUR_EXPERIENCE', 2),
      section('ARRIVAL_EXPERIENCE', 0),
      section('DRIVER_FEEDBACK', 1),
    ]);

    expect(snapshot.schemaVersion).toBe(2);
    expect(snapshot.sections.map(({ purpose, title }) => ({ purpose, title }))).toEqual([
      { purpose: 'ARRIVAL_EXPERIENCE', title: 'Arrival and booking experience' },
      { purpose: 'DRIVER_FEEDBACK', title: 'Driver feedback' },
      { purpose: 'TOUR_EXPERIENCE', title: 'Tour coordination and experience' },
    ]);
  });

  it('attaches section purposes when flattening questions for validation', () => {
    const snapshot = buildCompositeQuestionnaireSnapshot([
      section('DRIVER_FEEDBACK', 0),
      section('TOUR_EXPERIENCE', 1),
    ]);

    expect(
      flattenCompositeQuestions(snapshot).map((question) => question.questionnairePurpose),
    ).toEqual(['DRIVER_FEEDBACK', 'TOUR_EXPERIENCE']);
  });
});
