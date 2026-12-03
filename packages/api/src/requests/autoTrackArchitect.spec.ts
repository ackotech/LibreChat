import { ensureArchitectRequestTracked } from './autoTrackArchitect';
import type { RequestTrackerConfig, TrackedRequest } from './controlPlane';

const config: RequestTrackerConfig = {
  enabled: true,
  baseUrl: 'https://tracker.test',
  deploymentId: 'local',
  architectAgentIds: ['architect-agent'],
};

const request: TrackedRequest = {
  id: 'req_architect',
  tenantId: 'team-a',
  deploymentId: 'local',
  createdBy: 'user-1',
  title: 'Architect request',
  summary: '',
  status: 'discovering',
  planRevision: 1,
  planHash: 'hash',
  chats: [
    {
      userId: 'user-1',
      conversationId: 'chat-1',
      role: 'requester',
      linkedAt: '2026-12-03T00:00:00.000Z',
    },
  ],
  approvals: [],
  events: [],
  createdAt: '',
  updatedAt: '',
  revision: 1,
};

function dependencies(
  overrides: Partial<{
    saveLink: jest.Mock;
    listRequests: jest.Mock;
    resolveChat: jest.Mock;
  }> = {},
) {
  return {
    saveLink: overrides.saveLink ?? jest.fn().mockResolvedValue(undefined),
    listRequests: overrides.listRequests ?? jest.fn().mockResolvedValue([]),
    resolveChat: overrides.resolveChat ?? jest.fn().mockResolvedValue(request),
  };
}

describe('ensureArchitectRequestTracked', () => {
  it('creates a requester entry and persists its ID before an Architect turn runs tools', async () => {
    const deps = dependencies();
    await expect(
      ensureArchitectRequestTracked(
        {
          config,
          user: { id: 'user-1', email: 'dev@example.test', tenantId: 'team-a' },
          agentId: 'architect-agent',
          conversationId: 'chat-1',
          hasUserMessage: true,
          title: 'Add an SQS queue for claim events',
        },
        deps,
      ),
    ).resolves.toBe('req_architect');

    expect(deps.resolveChat).toHaveBeenCalledWith(
      config,
      undefined,
      expect.objectContaining({
        tenantId: 'team-a',
        deploymentId: 'local',
        userId: 'user-1',
        conversationId: 'chat-1',
        role: 'requester',
        agentId: 'architect-agent',
        title: 'Add an SQS queue for claim events',
      }),
    );
    expect(deps.saveLink).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'req_architect', requestRole: 'requester' }),
    );
  });

  it('leaves non-Architect chats and turns without a user message untracked', async () => {
    const deps = dependencies();
    await expect(
      ensureArchitectRequestTracked(
        {
          config,
          user: { id: 'user-1' },
          agentId: 'other-agent',
          conversationId: 'chat-1',
          hasUserMessage: true,
        },
        deps,
      ),
    ).resolves.toBeUndefined();
    await expect(
      ensureArchitectRequestTracked(
        {
          config,
          user: { id: 'user-1' },
          agentId: 'architect-agent',
          conversationId: 'chat-1',
          hasUserMessage: false,
        },
        deps,
      ),
    ).resolves.toBeUndefined();
    expect(deps.listRequests).not.toHaveBeenCalled();
  });

  it('reuses an existing participant assignment instead of opening a second request', async () => {
    const participantRequest: TrackedRequest = {
      ...request,
      id: 'req_existing',
      chats: [
        {
          userId: 'user-1',
          conversationId: 'chat-1',
          role: 'collaborator',
          linkedAt: '2026-12-03T00:00:00.000Z',
        },
      ],
    };
    const deps = dependencies({ listRequests: jest.fn().mockResolvedValue([participantRequest]) });
    await expect(
      ensureArchitectRequestTracked(
        {
          config,
          user: { id: 'user-1' },
          agentId: 'architect-agent',
          conversationId: 'chat-1',
          hasUserMessage: true,
        },
        deps,
      ),
    ).resolves.toBe('req_existing');
    expect(deps.resolveChat).not.toHaveBeenCalled();
    expect(deps.saveLink).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'req_existing', requestRole: 'collaborator' }),
    );
  });

  it('fails closed when an enabled Architect is missing tracker configuration', async () => {
    const deps = dependencies();
    await expect(
      ensureArchitectRequestTracked(
        {
          config: { ...config, enabled: false },
          user: { id: 'user-1' },
          agentId: 'architect-agent',
          conversationId: 'chat-1',
          hasUserMessage: true,
        },
        deps,
      ),
    ).rejects.toThrow('Request tracking is temporarily unavailable');
  });
});
