const { DynamicStructuredTool } = require('@librechat/agents/langchain/tools');
const { createFeedbackReviewService } = require('@librechat/api');
const { z } = require('zod');
const { logger } = require('@librechat/data-schemas');
const db = require('~/models');

function createFeedbackReviewTools({ req }) {
  const service = createFeedbackReviewService({ req, store: db, logger });

  const listFeedback = new DynamicStructuredTool({
    name: 'list_feedback',
    description:
      'List recent LibreChat thumbs-up and thumbs-down feedback visible to the configured review team. Returns feedback identifiers, rating, reason, optional comment, and timestamp; it does not return conversation content.',
    schema: z.object({
      rating: z
        .enum(['thumbsUp', 'thumbsDown'])
        .optional()
        .describe('Optionally filter by rating.'),
      since: z
        .string()
        .datetime()
        .optional()
        .describe('Optional inclusive start time in ISO 8601 format.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('Maximum entries; capped by server configuration.'),
    }),
    func: async (input) => JSON.stringify(await service.listFeedback(input)),
  });

  const getFeedbackContext = new DynamicStructuredTool({
    name: 'get_feedback_context',
    description:
      'Retrieve the source assistant response and surrounding conversation for one feedback entry. If linked to a request, also retrieve every tracker-confirmed participant chat with its participant identity, role, and whether that participant actually replied. A linked chat may contain only seeded context and no participant reply. The feedback ID must come from list_feedback.',
    schema: z.object({
      feedbackId: z.string().min(1).max(160).describe('The feedbackId returned by list_feedback.'),
    }),
    func: async ({ feedbackId }) => JSON.stringify(await service.getFeedbackContext(feedbackId)),
  });

  return [listFeedback, getFeedbackContext];
}

module.exports = { createFeedbackReviewTools };
