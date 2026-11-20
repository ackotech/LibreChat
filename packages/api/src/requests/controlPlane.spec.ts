import {
  RequestTrackerUnavailableError,
  createAsyncTask,
  resolveRequestChat,
  waitForAsyncTask,
} from './controlPlane';

describe('request tracker client configuration', () => {
  it('does not make a request when its base URL is empty', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');

    await expect(
      resolveRequestChat({ enabled: true, baseUrl: '', deploymentId: 'test' }, 'service-token', {
        tenantId: 'tenant',
        deploymentId: 'test',
        conversationId: 'conversation',
        userId: 'user',
        role: 'requester',
      }),
    ).rejects.toBeInstanceOf(RequestTrackerUnavailableError);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not make a request when its base URL is missing', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');

    await expect(
      resolveRequestChat({ enabled: true, deploymentId: 'test' }, 'service-token', {
        tenantId: 'tenant',
        deploymentId: 'test',
        conversationId: 'conversation',
        userId: 'user',
        role: 'requester',
      }),
    ).rejects.toBeInstanceOf(RequestTrackerUnavailableError);

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('async task control plane client', () => {
  const config = { enabled: true, baseUrl: 'https://tracker.test', deploymentId: 'local' };
  const task = {
    id: 'task-1',
    tenantId: 'tenant',
    deploymentId: 'local',
    ownerId: 'user',
    conversationId: 'chat',
    taskType: 'workflow',
    profile: 'workflow',
    externalId: 'run-1',
    title: 'Build',
    status: 'running',
    createdAt: '2026-11-20T00:00:00Z',
    updatedAt: '2026-11-20T00:00:00Z',
    deadline: '2026-11-20T01:00:00Z',
  };

  it('creates a task using the signed-in backend identity and configured deployment', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(task), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await createAsyncTask(config, 'service-token', {
      tenantId: 'tenant',
      userId: 'user',
      conversationId: 'chat',
      requestId: 'request-1',
      taskType: 'workflow',
      profile: 'workflow',
      externalId: 'run-1',
    });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toBe('https://tracker.test/v1/async-tasks');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      ownerId: 'user',
      tenantId: 'tenant',
      deploymentId: 'local',
      conversationId: 'chat',
      requestId: 'request-1',
    });
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer service-token');
  });

  it('keeps the wait-for-terminal request open without the short request timeout', async () => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ ...task, status: 'completed' }), { status: 200 }),
      );
    await waitForAsyncTask(config, 'service-token', 'task-1', 'tenant', 'user');
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toContain('/v1/async-tasks/task-1/wait?');
    expect(init?.signal).toBeUndefined();
  });
});
