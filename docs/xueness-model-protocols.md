# 模型协议

更新于 2026-12-28。归属 `providers` 插件。

「设置 → 模型供应商」加一个服务时，先选它说哪一种协议。模型分三类：**对话**、**决策**（不聊天，只回答选择题、是非题和打分题，给出概率）、**语音转文字**。

| 类别 | 协议 | 用在哪里 | 现成的服务 |
| :-- | :-- | :-- | :-- |
| 对话 | OpenAI 兼容（Chat Completions） | 大多数服务和本机模型；拿不准就选它 | OpenAI、DeepSeek、阿里百炼、智谱、硅基流动、Kimi、OpenRouter、xAI、Groq、Mistral |
| 对话 | OpenAI Responses | OpenAI 现在主推的接口 | OpenAI、xAI |
| 对话 | Anthropic Messages | Claude 自己的接口 | Anthropic、DeepSeek、智谱、Kimi |
| 对话 | Google Gemini | 看得到思考过程，PDF 直接传 | Google AI Studio、Vertex AI 快捷模式 |
| 对话 | Ollama | 按你填的上下文窗口载入模型；走兼容接口时它只给很小的窗口，长对话会被悄悄截掉 | 本机 Ollama、Ollama Cloud |
| 对话 | Amazon Bedrock | AWS 的 Converse 接口 | 美国东部、新加坡、东京、法兰克福 |
| 决策 | System One | MOBIUS、Jev、Gemini Decision 共用；填 Google 的地址时自动换成它的写法 | MOBIUS、Jev、Gemini Decision、OpenRouter、本机 Ollama |
| 语音转文字 | Deepgram | Nova-3 一类 | Deepgram |
| 语音转文字 | OpenAI 式 | Whisper 一类的服务和本机程序 | OpenAI、硅基流动、Groq、本机 Whisper |
| 语音转文字 | ElevenLabs | Scribe | ElevenLabs |

- 决策模型用在「[工具调用判定](xueness-tool-judge.md)」，转写模型用在「[实时语音](xueness-voice.md)」。它们不会出现在对话、蜂群、子智能体这些要聊天的选单里。
- 选了现成的服务会填好地址和一个能用的模型名，填完以服务商现在的文档为准。
- MOBIUS 官方的免费 Key 只限研究和评测。

## 本机模型让出显存

`local-room.ts` 知道本机的 Ollama、LM Studio、llama.cpp、vLLM 和 KoboldCpp 现在占着什么，能请前四种让出来，也能打开关着的 Ollama 和 LM Studio。现在只有 [ComfyUI 画室](xueness-comfyui-studio.md)用它。

- 只问这台电脑：用户自己填的本机地址，加上这几个服务的常用端口。
- 只带出模型的名字和大小。Key 只发给它自己那个地址。
- Xueness 打开的 Ollama 跟着 Xueness 退出；你自己开的不动。

## 加一种协议

1. 对话协议写一个 `ChatWire`（`wire-*.ts`），转写协议写一个 `AudioWire`（`transcription.ts`）。
2. 在 `ts/packages/providers/src/protocols.ts` 的表里加一行：类别、名称、一句话说明、现成的服务、能带什么附件。
3. 设置页读的就是这张表（`GET /api/providers/protocols`），不用改。
4. 加一个新的**类别**，还要有用得上它的功能。

## 顺手修好的

- 换协议或换模型以后，带签名的思考会原样发给不认识它的服务，对方直接报错。现在只发给签它的那一种。
- Anthropic 协议现在也能列出服务有哪些模型。

## 验证范围

每种协议都照官方文档写，用本机的模拟服务验过：普通和流式回答、思考、工具调用、图片、出错、取消、列出模型。**没有用真实的 Key 连过任何一家。**
