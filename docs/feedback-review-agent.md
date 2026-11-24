# Feedback Review agent

The Feedback Review agent is a small, read-only POC for turning LibreChat's existing message feedback into reviewed knowledge-change drafts. Feedback remains on its source message in MongoDB. The agent uses two backend tools and does not need Langfuse, a new service, a feedback account, or a tracker schema change.

## Configure reviewer access

Add this to `librechat.yaml`, replacing the sample address with the authenticated email addresses of the intended reviewers:

```yaml
feedbackReview:
  enabled: true
  reviewerEmails:
    - 'knowledge-reviewer@acko.tech'
  maxResults: 25
  maxMessagesPerChat: 60
```

Restart LibreChat after changing the config. If `enabled` is false or the signed-in email is not listed, both tools deny access. Keep the agent itself shared only with the same reviewer set through LibreChat's Agent access controls; importing the agent file does not configure sharing.

If the deployment enforces `modelSpecs`, add a selectable entry for the imported agent using the ID returned by the agent sync/import step:

```yaml
modelSpecs:
  list:
    - name: feedback-review
      label: Feedback Review
      preset:
        endpoint: agents
        agent_id: '<imported-feedback-review-agent-id>'
```

The agent ID is deployment-specific. LibreChat filters private-agent model specs against the signed-in user's Agent access, while the server-side email allowlist remains the data-access check.

## Available tools

- `list_feedback`: returns recent feedback IDs, rating, reason tag, optional comment, and timestamp. It does not return conversation text. Results are tenant-scoped and bounded by the configured maximum.
- `get_feedback_context`: takes an ID returned by `list_feedback`, then fetches the source conversation. When that stored conversation has a request ID, it also fetches linked chats only after the tracker confirms that the source chat belongs to the request. Each linked chat includes a role and participant label, plus `participantReplyStatus` (`replied` or `no_reply`) so an existing chat with only seeded context is not mistaken for a participant response. The request transcript is read-only and bounded per chat.

Tool authorization is enforced on the server at each invocation; a prompt or agent ACL is not the data-access boundary. The tools do not mutate feedback, create inbox threads, send notifications, edit the OKF repository, or raise a PR. Reviewers use the agent to prepare a draft; a human follows the existing Git workflow to submit and approve the knowledge change.

## Agent definition

The versioned agent definition is in `workspace/DeveloperProductivity/developer-productivity-platform/agents/feedback-review`. Sync it with the existing `scripts/import_agents.py` workflow after the custom fork containing these tools is deployed. Then set Agent sharing to the intended reviewers and verify it separately.
