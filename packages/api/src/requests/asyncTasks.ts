import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import { z } from 'zod';

import {
  createAsyncTask,
  getAsyncTask,
  listAsyncTaskProfiles,
  waitForAsyncTask,
  type AsyncTask,
  type RequestTrackerConfig,
} from './controlPlane';

export type AsyncTaskToolContext = {
  config: RequestTrackerConfig;
  token: string;
  userId: string;
  tenantId: string;
  conversationId: string;
  getRequestId: () => Promise<string | undefined>;
};

function formatTask(task: AsyncTask): string {
  return JSON.stringify({
    id: task.id,
    title: task.title,
    status: task.status,
    progress: task.progress,
    summary: task.summary,
    deadline: task.deadline,
  });
}

/** Creates the generic task tools using authenticated server context. */
export function createAsyncTaskTools(context: AsyncTaskToolContext): DynamicStructuredTool[] {
  const profiles = new DynamicStructuredTool({
    name: 'list_async_task_profiles',
    description:
      'List operator-configured task monitoring profiles. Use only a returned profile when registering an upstream task.',
    schema: z.object({}),
    func: async () => JSON.stringify(await listAsyncTaskProfiles(context.config, context.token)),
  });

  const register = new DynamicStructuredTool({
    name: 'register_async_task',
    description:
      'Register an upstream operation that has already returned a stable task/run ID. The task is linked to this signed-in user and chat, then the control plane monitors it using the selected configured profile. Do not use for synchronous work or invent a task ID.',
    schema: z.object({
      taskType: z.string().trim().min(1).max(80),
      profile: z.string().trim().min(1).max(80),
      externalId: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .describe('Stable task/run ID returned by the upstream system.'),
      idempotencyKey: z.string().trim().max(200).optional(),
      title: z.string().trim().max(160).optional(),
    }),
    func: async ({ taskType, profile, externalId, idempotencyKey, title }) => {
      const task = await createAsyncTask(context.config, context.token, {
        tenantId: context.tenantId,
        userId: context.userId,
        conversationId: context.conversationId,
        requestId: await context.getRequestId(),
        taskType,
        profile,
        externalId,
        idempotencyKey,
        title,
      });
      return formatTask(task);
    },
  });

  const get = new DynamicStructuredTool({
    name: 'get_async_task',
    description:
      'Get the latest status and concise summary for a previously registered task that this user can access.',
    schema: z.object({ taskId: z.string().trim().min(1).max(100) }),
    func: async ({ taskId }) =>
      formatTask(
        await getAsyncTask(context.config, context.token, taskId, context.tenantId, context.userId),
      ),
  });

  const wait = new DynamicStructuredTool({
    name: 'wait_async_task',
    description:
      'Wait for a registered task to reach a configured terminal state. Use run_in_background: true so the user can continue chatting; returns status and configured summary, not raw logs.',
    schema: z.object({ taskId: z.string().trim().min(1).max(100) }),
    func: async ({ taskId }) =>
      formatTask(
        await waitForAsyncTask(
          context.config,
          context.token,
          taskId,
          context.tenantId,
          context.userId,
        ),
      ),
  });

  return [profiles, register, get, wait];
}
