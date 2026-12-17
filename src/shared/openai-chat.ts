/**
 * OpenAI 相容的 chat/completions（例如 CPA）與 Messages API 之間的轉換：request 送出前把 Messages 的 body 轉成
 * chat 的 body，回應回來後轉回 ApiResponse，讓 claude-request.ts 的解析與 suspectLines 等檢查不分家。
 * 只處理翻譯用到的欄位：system、單段文字的 user message、max_tokens、json_schema 輸出。thinking、effort 這些
 * 沒有對應的欄位，直接丟掉。純函式，不碰網路。
 */
import type { ApiResponse } from './claude-request.ts';

type BlockContent = string | { type: string; text?: string }[];

/** 送進 createClaudeTranslator 的 Messages body 的形狀（只看這裡用到的欄位）。 */
export interface MessagesBody {
  model: string;
  max_tokens: number;
  system?: { text: string }[];
  messages: { role: string; content: BlockContent }[];
  output_config?: { format?: { type: string; schema: unknown } };
}

export interface ChatRequest {
  model: string;
  max_tokens: number;
  messages: { role: string; content: string }[];
  response_format?: { type: 'json_schema'; json_schema: { name: string; schema: unknown; strict: true } };
}

/** chat/completions 回應裡用得到的部分。 */
export interface ChatResponse {
  model: string;
  choices: { finish_reason: string | null; message: { content: string | null } }[];
  usage?: { prompt_tokens: number; completion_tokens: number; prompt_tokens_details?: { cached_tokens?: number } };
}

/** Messages body → chat body；model 由呼叫端指定（CPA 的模型名稱與 Claude 的不同）。 */
export function toChatRequest(body: MessagesBody, model: string): ChatRequest {
  const system = (body.system ?? []).map((b) => b.text).join('\n\n');
  const schema = body.output_config?.format?.schema;
  return {
    model,
    max_tokens: body.max_tokens,
    messages: [
      ...(system ? [{ role: 'system', content: system }] : []),
      ...body.messages.map((m) => ({
        role: m.role,
        content: typeof m.content === 'string' ? m.content : m.content.map((b) => b.text ?? '').join('\n\n'),
      })),
    ],
    ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema, strict: true } } } : {}),
  };
}

/** chat 回應 → ApiResponse。input_tokens 不含快取命中，與 Messages API 的語意一致（callInfo 會再加回去）。 */
export function fromChatResponse(json: ChatResponse): ApiResponse {
  const choice = json.choices[0];
  const finish = choice?.finish_reason ?? null;
  const cached = json.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    model: json.model,
    unpriced: true,
    stop_reason: finish === 'stop' ? 'end_turn' : finish === 'length' ? 'max_tokens' : finish,
    content: [{ type: 'text', text: choice?.message.content ?? '' }],
    usage: {
      input_tokens: (json.usage?.prompt_tokens ?? 0) - cached,
      output_tokens: json.usage?.completion_tokens ?? 0,
      cache_read_input_tokens: cached,
    },
  };
}
