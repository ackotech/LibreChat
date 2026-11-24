import { FEEDBACK_TAGS, feedbackSchema, fromMinimalFeedback } from './feedback';

describe('feedbackSchema', () => {
  it.each(FEEDBACK_TAGS)('accepts $key with its $direction rating', ({ direction, key }) => {
    expect(feedbackSchema.safeParse({ rating: direction, tag: key }).success).toBe(true);
  });

  it.each(FEEDBACK_TAGS)('rejects $key with the opposite rating', ({ direction, key }) => {
    const oppositeRating = direction === 'thumbsUp' ? 'thumbsDown' : 'thumbsUp';

    expect(feedbackSchema.safeParse({ rating: oppositeRating, tag: key }).success).toBe(false);
  });
});

describe('fromMinimalFeedback', () => {
  it('restores the selected UI feedback from the stored string tag', () => {
    expect(
      fromMinimalFeedback({
        rating: 'thumbsDown',
        tag: 'inaccurate',
        text: 'The answer is incorrect',
      }),
    ).toEqual({
      rating: 'thumbsDown',
      tag: FEEDBACK_TAGS.find(({ key }) => key === 'inaccurate'),
      text: 'The answer is incorrect',
    });
  });
});
