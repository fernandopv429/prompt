export interface Prompt {
  id: string;
  title: string;
  created_at: string;
  latest_content?: string;
}

export interface PromptVersion {
  id: string;
  prompt_id: string;
  content: string;
  created_at: string;
}

export interface McpToolSummary {
  name: string;
  description: string;
}

export interface McpInfo {
  configured: boolean;
  streamableHttpPath: string;
  ssePath: string;
  tools: McpToolSummary[];
}

export interface Contact {
  id: string;
  name: string;
  phone: string;
  phone_digits?: string;
  work_experience: string;
  created_at: string;
  updated_at: string;
  is_active?: boolean;
}

export interface PandapeSyncInfo {
  synced: boolean;
  action?: 'created' | 'updated';
  skipped?: boolean;
  error?: string;
}

export interface ContactSaveResponse extends Contact {
  alreadyExisted?: boolean;
  pandape?: PandapeSyncInfo;
}

export interface AgentControlState {
  triggerPhoneDigits: string;
  triggerDisplayPhone: string;
  triggerPresent: boolean;
  totalContacts: number;
  otherContactsCount: number;
  agentActiveForAll: boolean;
}






