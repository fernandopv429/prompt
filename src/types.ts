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
  email: string;
  company: string;
  notes: string;
  created_at: string;
  updated_at: string;
}


