const { createAsyncTaskTools: createAsyncTaskToolSet } = require('@librechat/api');
const db = require('~/models');

function createAsyncTaskTools({ req }) {
  const config = req?.config?.requestTracker;
  const userId = req?.user?.id;
  const tenantId = req?.user?.tenantId || 'default';
  const conversationId = req?.body?.conversationId;
  if (config?.enabled !== true || !config.baseUrl || !process.env.CONTROL_PLANE_TOKEN) {
    throw new Error('Background task tracking is unavailable. Contact the platform administrator.');
  }
  if (!userId || !conversationId) {
    throw new Error('The signed-in user and current chat are required to track this task.');
  }

  return createAsyncTaskToolSet({
    config,
    token: process.env.CONTROL_PLANE_TOKEN,
    userId: String(userId),
    tenantId,
    conversationId,
    getRequestId: async () => {
      const conversation = await db.getConvo(String(userId), conversationId);
      return conversation?.requestId || undefined;
    },
  });
}

module.exports = { createAsyncTaskTools };
