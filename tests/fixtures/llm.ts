// Hand-written answers in each vendor's documented format, not recorded ones.
// Read on 2026-12-23. The first real call is in ticket 3.5.
export const ANSWER = '{"summary":"Bigger captions","operations":[]}';

const chat = (usage: object, extra: object = {}) => ({
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1_766_448_000,
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", content: ANSWER }, finish_reason: "stop" }],
  usage,
  ...extra,
});
const tokens = { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 };

export const ANSWERS = {
  google: chat(tokens),
  openrouter: chat(
    { ...tokens, cost: 0.00042, completion_tokens_details: { reasoning_tokens: 0 } },
    { provider: "SomeHost" },
  ),
  cerebras: chat(
    { ...tokens, completion_tokens_details: { reasoning_tokens: 0 } },
    { time_info: { total_time: 0.1 } },
  ),
  groq: chat({ ...tokens, queue_time: 0.01, total_time: 0.1 }, { x_groq: { id: "req_1" } }),
  sarvam: chat({ ...tokens, completion_tokens_details: null }),
};
