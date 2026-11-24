import { getTrackedRequest } from '../requests/controlPlane';
import { createFeedbackReviewService } from './review';

jest.mock('../requests/controlPlane', () => ({
  getTrackedRequest: jest.fn(),
}));

const mockedGetTrackedRequest = jest.mocked(getTrackedRequest);
const logger = { warn: jest.fn() };
const reviewer = {
  user: { id: 'reviewer-1', email: 'reviewer@example.com', tenantId: 'tenant-a' },
  config: {
    feedbackReview: {
      enabled: true,
      reviewerEmails: ['reviewer@example.com'],
      maxResults: 2,
      maxMessagesPerChat: 4,
    },
  },
};

function makeStore() {
  return {
    getMessages: jest.fn(),
    getConvo: jest.fn(),
    getUserById: jest.fn(),
  };
}

describe('feedback review service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('denies callers outside the configured reviewer allowlist', () => {
    const store = makeStore();
    expect(() =>
      createFeedbackReviewService({
        req: { ...reviewer, user: { ...reviewer.user, email: 'other@example.com' } },
        store,
        logger,
      }),
    ).toThrow('Feedback review is not available to this account.');
    expect(store.getMessages).not.toHaveBeenCalled();
  });

  it('rechecks reviewer authorization when a tool is invoked', async () => {
    const store = makeStore();
    const req = structuredClone(reviewer);
    const service = createFeedbackReviewService({ req, store, logger });
    req.user.email = 'other@example.com';

    await expect(service.listFeedback({})).rejects.toThrow(
      'Feedback review is not available to this account.',
    );
    expect(store.getMessages).not.toHaveBeenCalled();
  });

  it('lists bounded, tenant-scoped feedback without conversation text', async () => {
    const store = makeStore();
    store.getMessages.mockResolvedValue([
      {
        conversationId: 'conversation-1',
        messageId: 'message-1',
        feedback: { rating: 'thumbsDown', tag: 'incorrect', text: 'wrong answer' },
        createdAt: new Date('2026-11-01T00:00:00Z'),
        text: 'must not be returned',
      },
    ]);
    const service = createFeedbackReviewService({ req: reviewer, store, logger });

    const result = await service.listFeedback({ rating: 'thumbsDown', limit: 99 });

    expect(store.getMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-a',
        isCreatedByUser: false,
        $and: [
          { $or: [{ expiredAt: null }, { expiredAt: { $gt: expect.any(Date) } }] },
          {
            $or: [
              { feedbackHistory: { $elemMatch: { rating: 'thumbsDown' } } },
              { feedback: { $ne: null }, 'feedback.rating': 'thumbsDown' },
            ],
          },
        ],
      }),
      'messageId conversationId feedback feedbackHistory createdAt',
      { sort: { createdAt: -1 }, limit: 2 },
    );
    expect(result.feedback).toEqual([
      expect.objectContaining({
        feedbackId: 'conversation-1/message-1',
        rating: 'thumbsDown',
        reason: 'incorrect',
        comment: 'wrong answer',
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('must not be returned');
  });

  it('returns every saved submission for a message as a separate feedback entry', async () => {
    const store = makeStore();
    store.getMessages.mockResolvedValue([
      {
        conversationId: 'conversation-1',
        messageId: 'message-1',
        feedback: { rating: 'thumbsDown', tag: 'incorrect', text: 'latest comment' },
        feedbackHistory: [
          {
            feedbackId: 'submission-1',
            rating: 'thumbsDown',
            tag: 'incorrect',
            text: 'first comment',
            submittedAt: new Date('2026-11-01T00:00:00Z'),
          },
          {
            feedbackId: 'submission-2',
            rating: 'thumbsDown',
            tag: 'incorrect',
            text: 'latest comment',
            submittedAt: new Date('2026-11-02T00:00:00Z'),
          },
        ],
        createdAt: new Date('2026-10-30T00:00:00Z'),
      },
      {
        conversationId: 'conversation-2',
        messageId: 'message-2',
        feedback: null,
        createdAt: new Date('2026-11-03T00:00:00Z'),
      },
    ]);
    const service = createFeedbackReviewService({ req: reviewer, store, logger });

    const result = await service.listFeedback({ rating: 'thumbsDown' });

    expect(result.feedback).toEqual([
      expect.objectContaining({
        feedbackId: 'conversation-1/message-1/submission-2',
        reason: 'incorrect',
        comment: 'latest comment',
      }),
      expect.objectContaining({
        feedbackId: 'conversation-1/message-1/submission-1',
        reason: 'incorrect',
        comment: 'first comment',
      }),
    ]);
  });

  it('rejects an unknown submission ID instead of returning the message latest feedback', async () => {
    const store = makeStore();
    store.getMessages.mockResolvedValue([
      {
        user: 'requester-1',
        conversationId: 'conversation-1',
        messageId: 'message-1',
        feedback: { rating: 'thumbsDown', tag: 'incorrect', text: 'latest comment' },
        feedbackHistory: [
          {
            feedbackId: 'known-submission',
            rating: 'thumbsDown',
            tag: 'incorrect',
            text: 'saved comment',
            submittedAt: new Date('2026-11-01T00:00:00Z'),
          },
        ],
      },
    ]);
    store.getConvo.mockResolvedValue({ tenantId: 'tenant-a' });
    const service = createFeedbackReviewService({ req: reviewer, store, logger });

    await expect(
      service.getFeedbackContext('conversation-1/message-1/unknown-submission'),
    ).rejects.toThrow('Feedback entry not found.');
    expect(store.getConvo).not.toHaveBeenCalled();
  });

  it('includes request chats only after the tracker confirms the source chat link', async () => {
    const store = makeStore();
    store.getMessages
      .mockResolvedValueOnce([
        {
          user: 'requester-1',
          conversationId: 'conversation-1',
          messageId: 'message-1',
          feedback: { rating: 'thumbsUp', tag: { key: 'helpful' }, text: 'useful' },
        },
      ])
      .mockResolvedValueOnce([
        { messageId: 'message-1', text: 'assistant answer', isCreatedByUser: false },
      ])
      .mockResolvedValueOnce([
        { messageId: 'message-1', text: 'assistant answer', isCreatedByUser: false },
      ])
      .mockResolvedValueOnce([
        { messageId: 'review-message', text: 'review note', isCreatedByUser: true },
      ]);
    store.getUserById.mockImplementation(async (userId) => ({
      _id: userId,
      name: userId === 'requester-1' ? 'Case Owner' : 'Review Admin',
      email: userId === 'requester-1' ? 'case@example.com' : 'admin@example.com',
      tenantId: 'tenant-a',
    }));
    store.getConvo.mockResolvedValue({ tenantId: 'tenant-a', requestId: 'request-1' });
    mockedGetTrackedRequest.mockResolvedValue({
      id: 'request-1',
      title: 'Review request',
      status: 'review',
      chats: [
        {
          userId: 'requester-1',
          conversationId: 'conversation-1',
          role: 'requester',
          name: 'Case Owner',
        },
        {
          userId: 'reviewer-2',
          conversationId: 'conversation-2',
          role: 'approver',
          name: 'Review Admin',
        },
      ],
    } as Awaited<ReturnType<typeof getTrackedRequest>>);
    const service = createFeedbackReviewService({
      req: {
        ...reviewer,
        config: {
          ...reviewer.config,
          requestTracker: {
            enabled: true,
            baseUrl: 'https://tracker.example.com',
            deploymentId: 'test',
          },
        },
      },
      store,
      logger,
    });

    const result = await service.getFeedbackContext('conversation-1/message-1');

    expect(mockedGetTrackedRequest).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true }),
      undefined,
      'request-1',
      'tenant-a',
      'requester-1',
    );
    expect(logger.warn).not.toHaveBeenCalled();
    expect(result.request).toEqual(
      expect.objectContaining({
        requestId: 'request-1',
        chats: [
          expect.objectContaining({
            conversationId: 'conversation-1',
            role: 'requester',
            participant: expect.objectContaining({
              name: 'Case Owner',
              email: 'case@example.com',
            }),
            participantLabel: 'Requester — Case Owner',
            participantReplyStatus: 'no_reply',
            participantMessagesInContext: 0,
            messages: [expect.objectContaining({ text: 'assistant answer' })],
          }),
          expect.objectContaining({
            conversationId: 'conversation-2',
            role: 'approver',
            participant: expect.objectContaining({
              name: 'Review Admin',
              email: 'admin@example.com',
            }),
            participantLabel: 'Approver — Review Admin',
            participantReplyStatus: 'replied',
            participantMessagesInContext: 1,
            messages: [expect.objectContaining({ text: 'review note' })],
          }),
        ],
      }),
    );
    expect(result.feedback).toEqual(expect.objectContaining({ reason: 'helpful' }));
  });

  it('checks older messages before marking a truncated participant chat as unanswered', async () => {
    const store = makeStore();
    store.getMessages
      .mockResolvedValueOnce([
        {
          user: 'requester-1',
          conversationId: 'conversation-1',
          messageId: 'message-1',
          feedback: { rating: 'thumbsDown' },
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { messageId: 'newer-1', isCreatedByUser: false },
        { messageId: 'newer-2', isCreatedByUser: false },
        { messageId: 'newer-3', isCreatedByUser: false },
        { messageId: 'newer-4', isCreatedByUser: false },
        { messageId: 'newer-5', isCreatedByUser: false },
      ])
      .mockResolvedValueOnce([{ messageId: 'older-reply', isCreatedByUser: true }]);
    store.getUserById.mockResolvedValue({ name: 'Security Reviewer', tenantId: 'tenant-a' });
    store.getConvo.mockResolvedValue({ tenantId: 'tenant-a', requestId: 'request-1' });
    mockedGetTrackedRequest.mockResolvedValue({
      id: 'request-1',
      title: 'Review request',
      status: 'review',
      chats: [
        { userId: 'requester-1', conversationId: 'conversation-1', role: 'requester' },
        { userId: 'reviewer-2', conversationId: 'conversation-2', role: 'collaborator' },
      ],
    } as Awaited<ReturnType<typeof getTrackedRequest>>);
    const service = createFeedbackReviewService({
      req: {
        ...reviewer,
        config: {
          ...reviewer.config,
          requestTracker: {
            enabled: true,
            baseUrl: 'https://tracker.example.com',
            deploymentId: 'test',
          },
        },
      },
      store,
      logger,
    });

    const result = await service.getFeedbackContext('conversation-1/message-1');
    const collaboratorChat = (result.request as { chats: Array<Record<string, unknown>> }).chats[1];

    expect(collaboratorChat).toEqual(
      expect.objectContaining({
        participantLabel: 'Collaborator — Security Reviewer',
        participantReplyStatus: 'replied',
        participantMessagesInContext: 0,
        truncated: true,
      }),
    );
    expect(store.getMessages).toHaveBeenNthCalledWith(
      5,
      expect.objectContaining({ conversationId: 'conversation-2', isCreatedByUser: true }),
      'messageId',
      { sort: { createdAt: -1 }, limit: 1 },
    );
  });

  it('retrieves the selected historical submission rather than only the current rating', async () => {
    const store = makeStore();
    store.getMessages
      .mockResolvedValueOnce([
        {
          user: 'requester-1',
          conversationId: 'conversation-1',
          messageId: 'message-1',
          feedback: { rating: 'thumbsUp', tag: 'accurate_reliable', text: 'latest' },
          feedbackHistory: [
            {
              feedbackId: 'submission-1',
              rating: 'thumbsDown',
              tag: 'inaccurate',
              text: 'first submission',
              submittedAt: new Date('2026-11-01T00:00:00Z'),
            },
            {
              feedbackId: 'submission-2',
              rating: 'thumbsUp',
              tag: 'accurate_reliable',
              text: 'latest',
              submittedAt: new Date('2026-11-02T00:00:00Z'),
            },
          ],
        },
      ])
      .mockResolvedValueOnce([]);
    store.getConvo.mockResolvedValue({ tenantId: 'tenant-a' });
    const service = createFeedbackReviewService({ req: reviewer, store, logger });

    const result = await service.getFeedbackContext('conversation-1/message-1/submission-1');

    expect(result.feedback).toEqual({
      rating: 'thumbsDown',
      reason: 'inaccurate',
      comment: 'first submission',
      submittedAt: new Date('2026-11-01T00:00:00Z'),
    });
  });

  it('retrieves message text and tool names from content when the legacy text field is empty', async () => {
    const store = makeStore();
    store.getMessages
      .mockResolvedValueOnce([
        {
          user: 'requester-1',
          conversationId: 'conversation-1',
          messageId: 'message-1',
          feedback: { rating: 'thumbsDown', tag: 'inaccurate', text: 'Missing key details' },
        },
      ])
      .mockResolvedValueOnce([
        {
          messageId: 'message-1',
          text: '',
          content: [
            { type: 'text', text: { value: 'The response should explain the existing table.' } },
            { type: 'tool_call', tool_call: { function: { name: 'query_catalog' } } },
          ],
          isCreatedByUser: false,
        },
      ]);
    store.getConvo.mockResolvedValue({ tenantId: 'tenant-a' });
    const service = createFeedbackReviewService({ req: reviewer, store, logger });

    const result = await service.getFeedbackContext('conversation-1/message-1');

    expect(result.sourceChat).toEqual(
      expect.objectContaining({
        messages: [
          expect.objectContaining({
            messageId: 'message-1',
            text: 'The response should explain the existing table.\n[Tool call: query_catalog]',
          }),
        ],
      }),
    );
    expect(store.getMessages.mock.calls[1][1]).toContain('content');
  });

  it('does not expose linked chats when the tracker does not link the source chat', async () => {
    const store = makeStore();
    store.getMessages
      .mockResolvedValueOnce([
        {
          user: 'requester-1',
          conversationId: 'conversation-1',
          messageId: 'message-1',
          feedback: { rating: 'thumbsDown' },
        },
      ])
      .mockResolvedValueOnce([]);
    store.getConvo.mockResolvedValue({ tenantId: 'tenant-a', requestId: 'request-1' });
    mockedGetTrackedRequest.mockResolvedValue({
      id: 'request-1',
      title: 'Different request',
      status: 'review',
      chats: [{ userId: 'someone-else', conversationId: 'other-chat', role: 'requester' }],
    } as Awaited<ReturnType<typeof getTrackedRequest>>);
    const service = createFeedbackReviewService({
      req: {
        ...reviewer,
        config: {
          ...reviewer.config,
          requestTracker: {
            enabled: true,
            baseUrl: 'https://tracker.example.com',
            deploymentId: 'test',
          },
        },
      },
      store,
      logger,
    });

    const result = await service.getFeedbackContext('conversation-1/message-1');

    expect(result).not.toHaveProperty('request');
    expect(store.getMessages).toHaveBeenCalledTimes(2);
  });
});
