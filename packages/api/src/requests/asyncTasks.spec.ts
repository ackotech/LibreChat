import { z } from 'zod';

import * as controlPlane from './controlPlane';
import { createAsyncTaskTools } from './asyncTasks';

const task = {
  id: 'task-1',
  tenantId: 'tenant',
  deploymentId: 'local',
  ownerId: 'user-1',
  conversationId: 'chat-1',
  requestId: 'request-1',
  taskType: 'workflow',
  profile: 'workflow',
  externalId: 'run-1',
  title: 'Build',
  status: 'running' as const,
  createdAt: '2026-11-20T00:00:00Z',
  updatedAt: '2026-11-20T00:00:00Z',
  deadline: '2026-11-20T01:00:00Z',
};

describe('async task tools', () => {
  const context = {
    config: { enabled: true, baseUrl: 'https://tracker.test', deploymentId: 'local' },
    token: 'service-token',
    userId: 'user-1',
    tenantId: 'tenant',
    conversationId: 'chat-1',
    getRequestId: jest.fn(async () => 'request-1'),
  };

  afterEach(() => {
    jest.restoreAllMocks();
    context.getRequestId.mockClear();
  });

  it('registers a stable upstream task with server-derived identity and request context', async () => {
    const create = jest.spyOn(controlPlane, 'createAsyncTask').mockResolvedValue(task);
    const tools = createAsyncTaskTools(context);
    const register = tools.find((tool) => tool.name === 'register_async_task');

    expect(register).toBeDefined();
    expect(register?.schema).toBeInstanceOf(z.ZodObject);
    if (register?.schema instanceof z.ZodObject) {
      expect(register.schema.shape).not.toHaveProperty('userId');
    }
    await register?.invoke({ taskType: 'workflow', profile: 'workflow', externalId: 'run-1' });

    expect(context.getRequestId).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(context.config, context.token, {
      tenantId: 'tenant',
      userId: 'user-1',
      conversationId: 'chat-1',
      requestId: 'request-1',
      taskType: 'workflow',
      profile: 'workflow',
      externalId: 'run-1',
      idempotencyKey: undefined,
      title: undefined,
    });
  });

  it('waits for the terminal task result and returns only the concise status summary', async () => {
    const completed = { ...task, status: 'completed' as const, summary: 'Build succeeded' };
    const wait = jest.spyOn(controlPlane, 'waitForAsyncTask').mockResolvedValue(completed);
    const tools = createAsyncTaskTools(context);
    const waitTool = tools.find((tool) => tool.name === 'wait_async_task');

    await expect(waitTool?.invoke({ taskId: 'task-1' })).resolves.toContain('Build succeeded');
    expect(wait).toHaveBeenCalledWith(context.config, context.token, 'task-1', 'tenant', 'user-1');
  });
});
