/**
 * Every way a model service is spoken to, in one table. The kind says what a model is good for: `chat` models hold a
 * conversation, `decision` models answer typed questions with probabilities, `transcription` models write down speech.
 *
 * A new protocol is an adapter (`ChatWire`, `AudioWire`) and a row here. The settings page reads this table from
 * `GET /api/providers/protocols`, so it needs no change; a new kind needs a feature that uses it as well.
 */
import { anthropicModels, bedrockModels, deepgramModels, geminiModels, ollamaModels, openAiModels, serviceModels, type ModelList } from "./model-lists.ts";
import { deepgramAudio, elevenLabsAudio, openAiAudio, type AudioWire } from "./transcription.ts";
import { bedrockWire } from "./wire-bedrock.ts";
import type { ChatWire } from "./wire-chat.ts";
import { geminiWire } from "./wire-gemini.ts";
import { ollamaWire } from "./wire-ollama.ts";

export const MODEL_KINDS = ["chat", "decision", "transcription"] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];
/** The page picks the language; the server never translates. */
export interface Words { zh: string; en: string }
/** A known service of a protocol. `model`: a name that works there, to begin with. */
export interface KnownService { label: Words; baseUrl: string; model?: string }
export interface Protocol {
  id: string;
  kind: ModelKind;
  name: Words;
  hint: Words;
  services: readonly KnownService[];
  /** Attachments it can carry. */
  media: readonly string[];
  /** Levels of thinking can be declared and are sent. */
  effort: boolean;
  /** The settings made for OpenAI-compatible servers apply (request fields, tools as JSON). */
  compatible: boolean;
  /** Temperature, top_p and seed of the lightweight profile are sent. */
  sampling: boolean;
  /** Reads the names of the models a service has. */
  list: ModelList | null;
  wire?: ChatWire;
  audio?: AudioWire;
}

const words = (zh: string, en: string): Words => ({ zh, en }), same = (name: string): Words => ({ zh: name, en: name });
const local = (name: string): Words => words(`本机 ${name}`, `Local ${name}`);
const ALL = ["image", "pdf", "video"] as const, NO_CHAT = { media: [], effort: false, compatible: false, sampling: false } as const;

export const PROTOCOLS: readonly Protocol[] = [
  {
    id: "openai", kind: "chat", name: words("OpenAI 兼容（Chat Completions）", "OpenAI-compatible (Chat Completions)"), media: ALL, effort: true, compatible: true, sampling: true, list: openAiModels,
    hint: words("大多数服务和本机模型都支持，拿不准就选这个。", "Most services and local servers speak it. Take this one when in doubt."),
    services: [
      { label: same("OpenAI"), baseUrl: "https://api.openai.com/v1" }, { label: same("DeepSeek"), baseUrl: "https://api.deepseek.com/v1" }, { label: words("阿里百炼", "Alibaba Model Studio"), baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
      { label: words("智谱", "Zhipu"), baseUrl: "https://open.bigmodel.cn/api/paas/v4" }, { label: words("硅基流动", "SiliconFlow"), baseUrl: "https://api.siliconflow.cn/v1" }, { label: same("Kimi"), baseUrl: "https://api.moonshot.cn/v1" },
      { label: same("OpenRouter"), baseUrl: "https://openrouter.ai/api/v1" }, { label: same("xAI"), baseUrl: "https://api.x.ai/v1" }, { label: same("Groq"), baseUrl: "https://api.groq.com/openai/v1" }, { label: same("Mistral"), baseUrl: "https://api.mistral.ai/v1" },
    ],
  },
  {
    id: "responses", kind: "chat", name: same("OpenAI Responses"), media: ALL, effort: true, compatible: true, sampling: true, list: openAiModels,
    hint: words("OpenAI 现在主推的接口，别的服务支持的还不多。地址照样填到 /v1。", "The interface OpenAI recommends now; few other services have it. The address still ends in /v1."),
    services: [{ label: same("OpenAI"), baseUrl: "https://api.openai.com/v1" }, { label: same("xAI"), baseUrl: "https://api.x.ai/v1" }],
  },
  {
    id: "anthropic", kind: "chat", name: same("Anthropic Messages"), media: ALL, effort: false, compatible: false, sampling: false, list: anthropicModels,
    hint: words("Claude 自己的接口，不少国内服务也有一份。", "Claude's own interface; a number of other services offer it too."),
    services: [{ label: same("Anthropic"), baseUrl: "https://api.anthropic.com/v1" }, { label: same("DeepSeek"), baseUrl: "https://api.deepseek.com/anthropic" }, { label: words("智谱", "Zhipu"), baseUrl: "https://open.bigmodel.cn/api/anthropic" }, { label: same("Kimi"), baseUrl: "https://api.moonshot.cn/anthropic" }],
  },
  {
    id: "gemini", kind: "chat", name: same("Google Gemini"), media: geminiWire.media, effort: true, compatible: false, sampling: true, list: geminiModels, wire: geminiWire,
    hint: words("Gemini 自己的接口：看得到思考过程，PDF 直接传，工具调用更稳。", "Gemini's own interface: its thinking shows, PDFs go as they are, and tool calls hold up better."),
    services: [{ label: same("Google AI Studio"), baseUrl: "https://generativelanguage.googleapis.com/v1beta" }, { label: words("Vertex AI 快捷模式", "Vertex AI express mode"), baseUrl: "https://aiplatform.googleapis.com/v1/publishers/google" }],
  },
  {
    id: "ollama", kind: "chat", name: same("Ollama"), media: ollamaWire.media, effort: true, compatible: false, sampling: true, list: ollamaModels, wire: ollamaWire,
    hint: words("Ollama 自己的接口：按下面填的上下文窗口载入模型。走兼容接口时它只给很小的窗口，长对话会被悄悄截掉。", "Ollama's own interface loads the model with the context window set below. Over the compatible one it only gives a small window and quietly cuts long conversations."),
    services: [{ label: local("Ollama"), baseUrl: "http://127.0.0.1:11434" }, { label: same("Ollama Cloud"), baseUrl: "https://ollama.com" }],
  },
  {
    id: "bedrock", kind: "chat", name: same("Amazon Bedrock"), media: bedrockWire.media, effort: true, compatible: false, sampling: true, list: bedrockModels, wire: bedrockWire,
    hint: words("AWS 的 Converse 接口。密钥填 Bedrock API key，模型名填模型 ID 或推理配置 ID。", "AWS's Converse interface. The key is a Bedrock API key; the model is a model ID or an inference profile ID."),
    services: [{ label: words("美国东部", "US East"), baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com" }, { label: words("新加坡", "Singapore"), baseUrl: "https://bedrock-runtime.ap-southeast-1.amazonaws.com" }, { label: words("东京", "Tokyo"), baseUrl: "https://bedrock-runtime.ap-northeast-1.amazonaws.com" }, { label: words("法兰克福", "Frankfurt"), baseUrl: "https://bedrock-runtime.eu-central-1.amazonaws.com" }],
  },
  {
    id: "systemone", kind: "decision", name: words("System One 决策", "System One decisions"), ...NO_CHAT, list: serviceModels,
    hint: words("不聊天，只回答选择题、是非题和打分题，给出概率。MOBIUS、Jev、Gemini Decision 都用这一条；填 Google 的地址时会自动换成它的写法。", "It does not chat: it answers multiple choice, yes or no, and scoring questions with probabilities. MOBIUS, Jev and Gemini Decision all go through this one; a Google address switches to Google's spelling by itself."),
    services: [
      { label: same("MOBIUS"), baseUrl: "https://app.vllm-sr.ai/v1", model: "vllm-sr/mobius-1" }, { label: same("Jev"), baseUrl: "https://api.typesafe.ai/v1", model: "jev-latest" }, { label: same("Gemini Decision"), baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-decision-1" },
      { label: same("OpenRouter"), baseUrl: "https://openrouter.ai/api/v1", model: "typesafe/jev-1.13" }, { label: local("Ollama"), baseUrl: "http://127.0.0.1:11434/v1", model: "nimble" },
    ],
  },
  {
    id: "deepgram", kind: "transcription", name: words("Deepgram 语音转文字", "Deepgram speech to text"), ...NO_CHAT, list: deepgramModels, audio: deepgramAudio,
    hint: words("Deepgram 自己的接口，Nova-3 这一类转写模型用它。", "Deepgram's own interface, for transcription models such as Nova-3."),
    services: [{ label: same("Deepgram"), baseUrl: "https://api.deepgram.com/v1", model: "nova-3" }],
  },
  {
    id: "openai-audio", kind: "transcription", name: words("OpenAI 式语音转文字", "OpenAI-style speech to text"), ...NO_CHAT, list: openAiModels, audio: openAiAudio,
    hint: words("/audio/transcriptions 这个接口，Whisper 一类的服务和本机程序大多用它。", "The /audio/transcriptions interface; most Whisper services and local servers have it."),
    services: [
      { label: same("OpenAI"), baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe" }, { label: words("硅基流动", "SiliconFlow"), baseUrl: "https://api.siliconflow.cn/v1", model: "FunAudioLLM/SenseVoiceSmall" },
      { label: same("Groq"), baseUrl: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo" }, { label: local("Whisper"), baseUrl: "http://127.0.0.1:8178/v1", model: "whisper-1" },
    ],
  },
  {
    id: "elevenlabs", kind: "transcription", name: words("ElevenLabs 语音转文字", "ElevenLabs speech to text"), ...NO_CHAT, list: null, audio: elevenLabsAudio,
    hint: words("ElevenLabs 的 Scribe 转写模型。", "ElevenLabs' Scribe transcription models."),
    services: [{ label: same("ElevenLabs"), baseUrl: "https://api.elevenlabs.io/v1", model: "scribe_v2" }],
  },
];

const BY_ID = new Map(PROTOCOLS.map((row) => [row.id, row]));
/** The protocol of a stored profile; one without a name is from before there were several. */
export const protocolOf = (id: unknown): Protocol | null => BY_ID.get(id === undefined || id === null || id === "" ? "openai" : String(id)) ?? null;
export const kindOf = (id: unknown): ModelKind | null => protocolOf(id)?.kind ?? null;
export const protocolIds = (...kinds: readonly ModelKind[]): string[] => PROTOCOLS.filter((row) => !kinds.length || kinds.includes(row.kind)).map((row) => row.id);
/** What the settings page is told about each. */
export const publicProtocols = (): Record<string, unknown>[] => PROTOCOLS.map(({ wire: _wire, audio: _audio, list, ...row }) => ({ ...row, lists: list !== null }));
