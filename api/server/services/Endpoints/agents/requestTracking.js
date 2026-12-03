const {
  ensureArchitectRequestTracked,
  getConversationWriteContext,
  listTrackedRequests,
  resolveRequestChat,
} = require('@librechat/api');
const db = require('~/models');

function getFirstUserMessageTitle(messages = []) {
  const content = messages.find((message) => message?.role === 'user')?.content;
  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join(' ');
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** Creates or recovers the tracker link before an Architect run can call tools. */
async function ensureArchitectRequestTracking({
  req,
  agentId,
  conversationId,
  conversation,
  messages,
}) {
  return ensureArchitectRequestTracked(
    {
      config: req.config?.requestTracker,
      user: {
        id: req.user?.id,
        email: req.user?.email,
        name: req.user?.name,
        tenantId: req.user?.tenantId,
      },
      agentId,
      conversationId,
      conversation,
      hasUserMessage: messages.some((message) => message?.role === 'user'),
      title: getFirstUserMessageTitle(messages),
    },
    {
      listRequests: listTrackedRequests,
      resolveChat: resolveRequestChat,
      saveLink: async ({
        conversationId: trackedConversationId,
        requestId,
        requestRole,
        agentId: trackedAgentId,
        isNewConversation,
      }) => {
        const saved = await db.saveConvo(
          getConversationWriteContext(req),
          {
            conversationId: trackedConversationId,
            requestId,
            requestRole,
            ...(isNewConversation
              ? {
                  endpoint: 'agents',
                  model: trackedAgentId,
                  agent_id: trackedAgentId,
                  title: getFirstUserMessageTitle(messages) || 'Architect request',
                }
              : {}),
          },
          {
            context: 'auto-track Architect request',
            appendMessageIds: [],
            ...(isNewConversation && {
              initialAgentId: trackedAgentId,
              createdAtOnInsert: req.conversationCreatedAt
                ? new Date(req.conversationCreatedAt)
                : undefined,
            }),
          },
        );
        if (!saved) {
          throw new Error('Could not persist the Architect request link.');
        }
        req.resolvedConversation = saved;
        return saved;
      },
    },
  );
}

module.exports = { ensureArchitectRequestTracking, getFirstUserMessageTitle };
