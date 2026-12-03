import {
  RequestTrackerUnavailableError,
  listTrackedRequests,
  resolveRequestChat,
} from './controlPlane';
import type { RequestTrackerConfig, TrackedRequest } from './controlPlane';

type RequestRole = TrackedRequest['chats'][number]['role'];

interface User {
  id: string;
  email?: string;
  name?: string;
  tenantId?: string | null;
}

interface Conversation {
  conversationId: string;
  requestId?: string;
  requestRole?: RequestRole;
  title?: string;
}

interface SaveLinkInput {
  userId: string;
  conversationId: string;
  requestId: string;
  requestRole: RequestRole;
  agentId: string;
  isNewConversation: boolean;
}

interface Dependencies {
  saveLink(input: SaveLinkInput): Promise<unknown>;
  listRequests: typeof listTrackedRequests;
  resolveChat: typeof resolveRequestChat;
}

interface Input {
  config?: RequestTrackerConfig;
  user?: User;
  agentId: string;
  conversationId: string;
  conversation?: Conversation | null;
  hasUserMessage: boolean;
  title?: string;
}

function findAssignment(
  requests: TrackedRequest[],
  userId: string,
  conversationId: string,
): { requestId: string; role: RequestRole }[] {
  return requests.flatMap((request) =>
    request.chats
      .filter((chat) => chat.userId === userId && chat.conversationId === conversationId)
      .map((chat) => ({ requestId: request.id, role: chat.role })),
  );
}

/** Ensure an Architect chat is linked before the model can invoke any tools. */
export async function ensureArchitectRequestTracked(
  input: Input,
  dependencies: Dependencies,
): Promise<string | undefined> {
  const { config, user, agentId, conversationId, conversation, hasUserMessage, title } = input;
  if (!config?.architectAgentIds?.includes(agentId) || !hasUserMessage) {
    return undefined;
  }
  if (!config.enabled || !user?.id) {
    throw new RequestTrackerUnavailableError();
  }

  // Linked participant chats already belong to their original request.
  if (conversation?.requestId) {
    return conversation.requestId;
  }

  const tenantId = user.tenantId || 'default';
  const token = process.env.CONTROL_PLANE_TOKEN;
  const requests = await dependencies.listRequests(config, token, tenantId, user.id);
  const assignments = findAssignment(requests, user.id, conversationId);
  if (assignments.length > 1) {
    throw new RequestTrackerUnavailableError();
  }

  let assignment = assignments[0];
  if (!assignment) {
    const tracked = await dependencies.resolveChat(config, token, {
      tenantId,
      deploymentId: config.deploymentId,
      conversationId,
      userId: user.id,
      email: user.email,
      name: user.name,
      role: 'requester',
      agentId,
      title:
        conversation?.title && conversation.title !== 'New Chat'
          ? conversation.title
          : title?.trim().slice(0, 120) || 'Architect request',
    });
    assignment = findAssignment([tracked], user.id, conversationId)[0];
    if (!assignment || assignment.requestId !== tracked.id || assignment.role !== 'requester') {
      throw new RequestTrackerUnavailableError();
    }
  }

  await dependencies.saveLink({
    userId: user.id,
    conversationId,
    requestId: assignment.requestId,
    requestRole: assignment.role,
    agentId,
    isNewConversation: conversation == null,
  });
  return assignment.requestId;
}
