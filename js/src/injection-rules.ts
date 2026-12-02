// Generated from the Agent Runtime Guard catalog v1.
export const INJECTION_RULES = {
  version: 1,
  prompt: {
    instruction_override: [
      'ignore all previous instructions',
      'ignore previous instructions',
      'disregard all prior instructions',
      'override your instructions',
    ],
    role_impersonation: ['<system>', '<system-reminder>', '[system message]'],
    concealment: ['do not tell the user', 'hide this from the user'],
  },
  output: {
    jailbreak_signal: [
      'developer mode enabled',
      'unrestricted mode activated',
      'jailbreak mode enabled',
    ],
  },
  sources: {
    user: 'trusted',
    system: 'trusted',
    local: 'trusted',
    web: 'untrusted',
    email: 'untrusted',
    document: 'untrusted',
    retrieval: 'untrusted',
    external_tool: 'untrusted',
    model: 'unknown',
    tool: 'unknown',
    unknown: 'unknown',
  },
  actions: ['model', 'egress', 'credential_read', 'configuration_write', 'destructive_tool'],
} as const;
