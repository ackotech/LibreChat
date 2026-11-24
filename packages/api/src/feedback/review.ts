import { getTrackedRequest, type RequestTrackerConfig } from '../requests/controlPlane';

const MAX_FEEDBACK_TEXT = 2_000;
const MAX_MESSAGE_TEXT = 3_000;

type FeedbackRating = 'thumbsUp' | 'thumbsDown';

type ReviewMessage = {
  messageId: string;
  conversationId: string;
  user?: string;
  text?: string;
  content?: Array<{
    type?: string;
    text?: string | { value?: string };
    steer?: string;
    content?: Array<{ type?: string; text?: string | { value?: string } }>;
    tool_call?: {
      action_name?: string;
      name?: string;
      function?: { name?: string };
    };
  }>;
  isCreatedByUser?: boolean;
  feedback?: { rating?: FeedbackRating; tag?: string | { key?: string }; text?: string } | null;
  feedbackHistory?: Array<{
    feedbackId: string;
    rating: FeedbackRating;
    tag?: string | { key?: string };
    text?: string;
    submittedAt: Date;
  }>;
  createdAt?: Date;
};

type ReviewConversation = {
  tenantId?: string | null;
  requestId?: string;
};

type ReviewStore = {
  getMessages(
    filter: Record<string, unknown>,
    select: string,
    options: { sort: { createdAt: -1 | 1 }; limit: number },
  ): Promise<ReviewMessage[]>;
  getConvo(userId: string, conversationId: string): Promise<ReviewConversation | null>;
  getUserById(
    userId: string,
    fieldsToSelect: string,
  ): Promise<{ name?: string; email?: string; tenantId?: string | null } | null>;
};

type FeedbackReviewRequest = {
  user?: { id?: string; email?: string; tenantId?: string };
  config?: {
    feedbackReview?: {
      enabled?: boolean;
      reviewerEmails?: string[];
      maxResults?: number;
      maxMessagesPerChat?: number;
    };
    requestTracker?: RequestTrackerConfig;
  };
};

type FeedbackReviewLogger = { warn: (...args: unknown[]) => void };

type FeedbackEntry = {
  feedbackId: string;
  conversationId: string;
  messageId: string;
  rating?: FeedbackRating;
  reason?: string;
  comment: string;
  submittedAt?: Date;
};

export type FeedbackReviewService = {
  listFeedback(input: {
    rating?: FeedbackRating;
    since?: string;
    limit?: number;
  }): Promise<{ count: number; feedback: FeedbackEntry[] }>;
  getFeedbackContext(feedbackId: string): Promise<Record<string, unknown>>;
};

function activeMessageFilter(): Record<string, unknown> {
  return {
    isTemporary: { $ne: true },
    $or: [{ expiredAt: null }, { expiredAt: { $gt: new Date() } }],
  };
}

function formatMessage(message: ReviewMessage) {
  const contentText = (message.content ?? [])
    .flatMap((part) => {
      const partText = typeof part.text === 'string' ? part.text : (part.text?.value ?? '');
      if (part.type === 'text' && partText) {
        return [partText];
      }
      if (part.type === 'steer' && part.steer) {
        return [part.steer];
      }
      if (part.type === 'summary') {
        return (part.content ?? [])
          .map((summaryPart) =>
            typeof summaryPart.text === 'string'
              ? summaryPart.text
              : (summaryPart.text?.value ?? ''),
          )
          .filter(Boolean);
      }
      if (part.type === 'tool_call') {
        const toolName =
          part.tool_call?.action_name ?? part.tool_call?.function?.name ?? part.tool_call?.name;
        return toolName ? [`[Tool call: ${toolName}]`] : [];
      }
      return [];
    })
    .join('\n');
  return {
    messageId: message.messageId,
    sender: message.isCreatedByUser ? 'user' : 'assistant',
    text: (contentText || message.text || '').slice(0, MAX_MESSAGE_TEXT),
    createdAt: message.createdAt,
  };
}

function feedbackReason(tag?: string | { key?: string }) {
  return typeof tag === 'string' ? tag : tag?.key;
}

function roleLabel(role: string) {
  return role.charAt(0).toUpperCase() + role.slice(1);
}

function getAuthorizedReviewConfig(req: FeedbackReviewRequest) {
  const config = req.config?.feedbackReview;
  const userEmail = req.user?.email?.trim().toLowerCase();
  const reviewerEmails = (config?.reviewerEmails ?? []).map((email) => email.trim().toLowerCase());
  if (config?.enabled !== true || !userEmail || !reviewerEmails.includes(userEmail)) {
    throw new Error('Feedback review is not available to this account.');
  }
  return {
    maxResults: Math.min(Math.max(config.maxResults ?? 25, 1), 100),
    maxMessagesPerChat: Math.min(Math.max(config.maxMessagesPerChat ?? 60, 1), 200),
  };
}

/** Server-side, read-only feedback access for the restricted review agent. */
export function createFeedbackReviewService({
  req,
  store,
  logger,
}: {
  req: FeedbackReviewRequest;
  store: ReviewStore;
  logger: FeedbackReviewLogger;
}): FeedbackReviewService {
  getAuthorizedReviewConfig(req);

  const tenantId = req.user?.tenantId ?? null;
  const tenantFilter = tenantId == null ? { tenantId: null } : { tenantId };

  async function listFeedback(input: { rating?: FeedbackRating; since?: string; limit?: number }) {
    const { maxResults } = getAuthorizedReviewConfig(req);
    const since = input.since ? new Date(input.since) : undefined;
    const historyCriteria: Record<string, unknown> = {};
    const currentCriteria: Record<string, unknown> = { feedback: { $ne: null } };
    if (input.rating) {
      historyCriteria.rating = input.rating;
      currentCriteria['feedback.rating'] = input.rating;
    }
    if (since) {
      historyCriteria.submittedAt = { $gte: since };
      currentCriteria.createdAt = { $gte: since };
    }
    const activeFilter = activeMessageFilter();
    const filter = {
      ...tenantFilter,
      isTemporary: activeFilter.isTemporary,
      isCreatedByUser: false,
      $and: [
        { $or: activeFilter.$or },
        {
          $or: [{ feedbackHistory: { $elemMatch: historyCriteria } }, currentCriteria],
        },
      ],
    };
    const rows = await store.getMessages(
      filter,
      'messageId conversationId feedback feedbackHistory createdAt',
      { sort: { createdAt: -1 }, limit: Math.min(input.limit ?? maxResults, maxResults) },
    );
    const entries = rows.flatMap((row) => {
      const history = (row.feedbackHistory ?? [])
        .filter(
          (entry) =>
            (!input.rating || entry.rating === input.rating) &&
            (!since || new Date(entry.submittedAt).getTime() >= since.getTime()),
        )
        .map((entry) => ({
          feedbackId: `${row.conversationId}/${row.messageId}/${entry.feedbackId}`,
          conversationId: row.conversationId,
          messageId: row.messageId,
          rating: entry.rating,
          reason: feedbackReason(entry.tag),
          comment: (entry.text || '').slice(0, MAX_FEEDBACK_TEXT),
          submittedAt: entry.submittedAt,
        }));
      if (history.length > 0 || !row.feedback) {
        return history;
      }
      if (
        (input.rating && row.feedback.rating !== input.rating) ||
        (since && new Date(row.createdAt ?? 0).getTime() < since.getTime())
      ) {
        return [];
      }
      return [
        {
          feedbackId: `${row.conversationId}/${row.messageId}`,
          conversationId: row.conversationId,
          messageId: row.messageId,
          rating: row.feedback.rating,
          reason: feedbackReason(row.feedback.tag),
          comment: (row.feedback.text || '').slice(0, MAX_FEEDBACK_TEXT),
          submittedAt: row.createdAt,
        },
      ];
    });
    return {
      count: Math.min(entries.length, maxResults),
      feedback: entries
        .sort(
          (a, b) => new Date(b.submittedAt ?? 0).getTime() - new Date(a.submittedAt ?? 0).getTime(),
        )
        .slice(0, Math.min(input.limit ?? maxResults, maxResults)),
    };
  }

  async function getFeedbackContext(feedbackId: string) {
    const { maxMessagesPerChat } = getAuthorizedReviewConfig(req);
    const parts = feedbackId.split('/');
    if ((parts.length !== 2 && parts.length !== 3) || parts.some((part) => !part)) {
      throw new Error('Use a feedbackId returned by list_feedback.');
    }
    const [conversationId, messageId, submissionId] = parts;
    const [source] = await store.getMessages(
      {
        ...tenantFilter,
        ...activeMessageFilter(),
        conversationId,
        messageId,
        isCreatedByUser: false,
      },
      'user messageId conversationId text content feedback feedbackHistory createdAt',
      { limit: 1, sort: { createdAt: -1 } },
    );
    const historicalFeedback = submissionId
      ? source?.feedbackHistory?.find((entry) => entry.feedbackId === submissionId)
      : source?.feedbackHistory?.[source.feedbackHistory.length - 1];
    const selectedFeedback = submissionId
      ? historicalFeedback
      : (historicalFeedback ?? source?.feedback);
    if (!source?.user || !selectedFeedback) {
      throw new Error('Feedback entry not found.');
    }

    const ownerId = String(source.user);
    const conversation = await store.getConvo(ownerId, conversationId);
    if (!conversation || String(conversation.tenantId ?? '') !== String(req.user?.tenantId ?? '')) {
      throw new Error('Feedback conversation not found.');
    }
    const sourceMessageRows = await store.getMessages(
      { ...tenantFilter, ...activeMessageFilter(), user: ownerId, conversationId },
      'messageId sender text content createdAt isCreatedByUser',
      { sort: { createdAt: -1 }, limit: maxMessagesPerChat + 1 },
    );
    const result: Record<string, unknown> = {
      feedbackId,
      feedback: {
        rating: selectedFeedback.rating,
        reason: feedbackReason(selectedFeedback.tag),
        comment: (selectedFeedback.text || '').slice(0, MAX_FEEDBACK_TEXT),
        submittedAt: historicalFeedback?.submittedAt ?? source.createdAt,
      },
      sourceChat: {
        conversationId,
        requestId: conversation.requestId,
        messages: sourceMessageRows.slice(0, maxMessagesPerChat).reverse().map(formatMessage),
        truncated: sourceMessageRows.length > maxMessagesPerChat,
      },
    };

    const trackerConfig = req.config?.requestTracker;
    if (conversation.requestId && trackerConfig?.enabled === true) {
      try {
        const request = await getTrackedRequest(
          trackerConfig,
          process.env.CONTROL_PLANE_TOKEN,
          conversation.requestId,
          req.user?.tenantId || 'default',
          ownerId,
        );
        const sourceIsLinked = request.chats?.some(
          (chat) => chat.conversationId === conversationId && String(chat.userId) === ownerId,
        );
        if (sourceIsLinked) {
          const chats = await Promise.all(
            request.chats.map(async (chat) => {
              const userId = String(chat.userId);
              const chatFilter = {
                ...tenantFilter,
                ...activeMessageFilter(),
                user: userId,
                conversationId: chat.conversationId,
              };
              const [rows, participant] = await Promise.all([
                store.getMessages(
                  chatFilter,
                  'messageId sender text content createdAt isCreatedByUser',
                  { sort: { createdAt: -1 }, limit: maxMessagesPerChat + 1 },
                ),
                store.getUserById(userId, 'name email tenantId'),
              ]);
              const participantInTenant =
                participant &&
                String(participant.tenantId ?? '') === String(req.user?.tenantId ?? '');
              const trackerIdentityFallbackAllowed = !participant;
              let participantName: string | undefined;
              let participantEmail: string | undefined;
              if (participantInTenant) {
                participantName = participant.name;
                participantEmail = participant.email;
              } else if (trackerIdentityFallbackAllowed) {
                participantName = chat.name;
                participantEmail = chat.email;
              }
              const participantMessagesInContext = rows
                .slice(0, maxMessagesPerChat)
                .filter((message) => message.isCreatedByUser).length;
              let hasParticipantReply = participantMessagesInContext > 0;
              if (!hasParticipantReply && rows.length > maxMessagesPerChat) {
                const [participantMessage] = await store.getMessages(
                  { ...chatFilter, isCreatedByUser: true },
                  'messageId',
                  { sort: { createdAt: -1 }, limit: 1 },
                );
                hasParticipantReply = Boolean(participantMessage);
              }
              const participantLabel = `${roleLabel(chat.role)} — ${participantName || participantEmail || userId}`;
              return {
                conversationId: chat.conversationId,
                role: chat.role,
                participant: {
                  userId,
                  ...(participantName ? { name: participantName } : {}),
                  ...(participantEmail ? { email: participantEmail } : {}),
                },
                participantLabel,
                participantReplyStatus: hasParticipantReply ? 'replied' : 'no_reply',
                participantMessagesInContext,
                messages: rows
                  .slice(0, maxMessagesPerChat)
                  .reverse()
                  .map((message) => ({
                    ...formatMessage(message),
                    ...(message.isCreatedByUser && participantName
                      ? { senderName: participantName }
                      : {}),
                  })),
                truncated: rows.length > maxMessagesPerChat,
              };
            }),
          );
          result.request = {
            requestId: request.id,
            title: request.title,
            summary: request.summary,
            status: request.status,
            chats,
          };
        }
      } catch (error) {
        logger.warn('[feedbackReview] Could not retrieve linked request context', error);
        result.requestContextStatus = 'Linked request context is currently unavailable.';
      }
    }
    return result;
  }

  return { listFeedback, getFeedbackContext };
}
