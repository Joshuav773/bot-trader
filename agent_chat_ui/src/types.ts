export interface Message {
  id: string
  role: 'user' | 'assistant'
  type?: 'thinking'
  content: string
  timestamp: Date
  agentId?: string
  meta?: string
  /** Thumbnails (data: URLs) for images sent in this session's live view. */
  images?: string[]
  /** Number of images attached; a reloaded conversation has the count but not the pictures. */
  imageCount?: number
  /** Tokens and estimated cost of the turn that produced this reply. */
  usage?: ReplyUsage
}

export interface ReplyUsage {
  model: string
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  apiCalls: number
  costUsd: number | null
}

export interface Agent {
  id: string
  label: string
  description: string
  avatar: string
}

export interface Conversation {
  id: string
  agentId: string
  title: string | null
  status: 'idle' | 'streaming' | 'error'
  createdAt: string
  updatedAt?: string
}
