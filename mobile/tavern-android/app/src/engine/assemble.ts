import { sha256U32BESync } from "./hash.ts";
import { memorySection } from "./memory.ts";
import type {
  BookRole,
  Character,
  ChatMessage,
  Persona,
  Playthrough,
  Preset,
  RoleplayReasoningEffort,
  SectionId,
  StoryMemory,
  TavernMeta,
  WorldBook,
} from "./types.ts";
import { activateWorldInfo, type Activated, type SourcedEntry } from "./worldinfo.ts";

export type CardPov = "second" | "third" | "auto";

export interface AssembledAtDepth {
  name: string;
  content: string;
  depth: number;
  role: BookRole;
}

export interface AssembledSection {
  id: SectionId | "memory" | "rules";
  title: string;
  text: string;
}

export interface AssembleInput {
  character: Character;
  persona: Persona | null;
  userName: string;
  preset: Preset;
  books: readonly WorldBook[];
  greeting: number;
  history: readonly { role: string; content: string }[];
  seed: string;
  now?: Date;
  memory?: { title: string; text: string } | null;
}

export interface Assembled {
  system: string;
  sections: AssembledSection[];
  greeting: string;
  authorNote: { text: string; depth: number } | null;
  postHistory: string;
  reminder: string;
  atDepthEntries: AssembledAtDepth[];
  activated: {
    name: string;
    source: string;
    reason: Activated["reason"];
    key: string;
    position: "before" | "after" | "at_depth";
    content: string;
  }[];
  droppedEntries: number;
  droppedNames: string[];
}

export interface ApiMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface PreparedRoleplayPayload {
  messages: ApiMessage[];
  systemPrompt: string;
  options: {
    temperature?: number;
    topP?: number;
    maxOutputTokens?: number;
    reasoningEffort?: RoleplayReasoningEffort;
  };
  tavernMeta: TavernMeta;
  assembled: Assembled;
}

const MAX_SYSTEM_CHARS = 120_000;
export const RAW_HISTORY_COMPACT_CHARS = 95_000;
export const DEFAULT_WINDOW_TURNS = 14;
const INLINE_THINK_RE = /<(?:think|thinking)\b[^>]*>[\s\S]*?<\/(?:think|thinking)>\s*/giu;
const STATUS_TEMPLATE = /<StatusBlocks>|状态栏|status (?:panel|bar)/iu;

const TITLES: Readonly<Record<SectionId, string>> = {
  main: "",
  persona: "{{user}}",
  description: "{{char}}",
  personality: "{{char}}'s personality",
  scenario: "Scenario",
  worldBefore: "World information",
  examples: "Example dialogue",
  worldAfter: "World information",
};

export const stripRoleplayThinking = (value: string): string => value.replace(INLINE_THINK_RE, "").trim();

export const storyIsChinese = (character: Character, greeting: string): boolean =>
  /[㐀-鿿]/u.test(`${character.name}\n${character.description}\n${greeting}`);

export const greetingsOf = (character: Character): string[] =>
  [character.firstMessage, ...character.alternateGreetings].filter((t) => t.trim());

export function fillMacros(
  text: string,
  values: { char: string; user: string; persona: string; description: string; personality: string; scenario: string },
  seed: string,
  now = new Date()
): string {
  let counter = 0;
  return text
    .replace(/\{\{char\}\}|<BOT>/gi, values.char)
    .replace(/\{\{user\}\}|<USER>/gi, values.user)
    .replace(/\{\{persona\}\}/gi, values.persona)
    .replace(/\{\{description\}\}/gi, values.description)
    .replace(/\{\{personality\}\}/gi, values.personality)
    .replace(/\{\{scenario\}\}/gi, values.scenario)
    .replace(/\{\{time\}\}/gi, now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }))
    .replace(/\{\{date\}\}/gi, now.toISOString().slice(0, 10))
    .replace(/\{\{weekday\}\}/gi, now.toLocaleDateString("en-GB", { weekday: "long" }))
    .replace(/\{\{random(?:::|:)([^}]*)\}\}/gi, (_whole, list: string) => {
      const options = list
        .split(list.includes("::") ? "::" : ",")
        .map((item) => item.trim())
        .filter(Boolean);
      if (!options.length) return "";
      const index = sha256U32BESync(`${seed}\u0000random\u0000${counter++}`) % options.length;
      return options[index]!;
    })
    .replace(/\{\{newline\}\}/gi, "\n")
    .replace(/\{\{noop\}\}/gi, "")
    .replace(/\s*\{\{trim\}\}\s*/gi, "");
}

export function detectCardPov(character: Character): CardPov {
  const combined = `${character.systemPrompt}\n${character.personality}\n${character.firstMessage}\n${character.scenario}`;
  if (/第二视角|第二人称/u.test(combined)) return "second";
  if (/第三视角|第三人称/u.test(combined)) return "third";
  if (/(?:你(?:是|作为)一名|以第二人称|你站在|你睁开眼)/u.test(character.firstMessage)) return "second";
  return "auto";
}

export function inferUserNameFromHistory(messages: readonly { role?: string; content?: string }[], fallback = "User"): string {
  const nameRe =
    /(?:^|\n)[ \t]*(?:\*\*)?(?:(?:\{\{user\}\}|<USER>)的)?姓名(?:\*\*)?[ \t]*[:：][ \t]*(?:\*\*)?[ \t]*([^\r\n（()|｜*<>{}]{1,20})/u;
  for (const message of messages) {
    if (message.role !== "user" || typeof message.content !== "string") continue;
    const match = nameRe.exec(message.content);
    if (!match) continue;
    const candidate = match[1]!.replace(/[*_`"'“”‘’]/g, "").trim();
    if (candidate && !/^(?:未知|待填|无|暂无|user|\{\{user\}\})$/iu.test(candidate)) {
      return candidate;
    }
  }
  return fallback;
}

export const replyHeadings = (chinese: boolean) =>
  chinese ? { status: "状态栏", options: "可选回复" } : { status: "Status panel", options: "Reply options" };

export function roleplayRules(
  preset: Preset,
  input: { user: string; chinese: boolean; cardPanel: boolean; pov?: CardPov }
): string {
  const { user } = input;
  const pov = input.pov ?? "auto";
  const heading = replyHeadings(input.chinese);
  const rules: string[] = [];

  if (preset.continuity) {
    const povRule =
      pov === "second"
        ? `While ${user} is alive, strictly keep second-person narration ("you"/"你") rather than drifting into ${user}'s proper name; only switch to objective third-person narration if ${user} explicitly requests a POV switch or after ${user} is confirmed dead in an aftermath/cut-away turn.`
        : `Keep the narrative point of view the card's instructions set for ${user} in every reply, unless ${user} explicitly requests a perspective shift or enters a post-mortem / cut-away scene.`;
    rules.push(
      `Continuity: keep established names, ages, appearances, relationships, injuries, worn armor/clothing damage, inventory, places and time consistent with the story so far, and never move time backward. ${povRule} ${user}'s latest message is authoritative for what ${user} says, does, achieves and where ${user} goes: honor and render the immediate outcome and other characters' reactions to actions ${user} explicitly performed this turn (never ignore or undo them, and never stall into unrelated filler subplots), while strictly never inventing unprompted new dialogue, internal decisions or future actions for ${user}. Do not repeat or pad what ${user} already said. When ${user} names a character, keep that name.`
    );
  }
  if (preset.epistemicFog !== false) {
    rules.push(
      "Information boundaries: each NPC knows only what occurs in their scene or plausibly reached them through established messengers or rumors; never let distant or newly met characters act with instant omniscient plot knowledge."
    );
  }
  if (preset.structuredThinking !== false) {
    rules.push(
      "Thinking discipline (when reasoning is active): perform at most 5 concise internal checks (~600-800 chars total): (1) state/injury/inventory diff, (2) causal continuity, (3) local information boundaries, (4) POV/agency boundaries, (5) scene pacing; never loop repetitively over conflicting rules."
    );
  }
  if (preset.sceneState) {
    rules.push(
      input.cardPanel
        ? `Scene state: the status panel defined by the card or active world information is authoritative. After the narrative, emit it cleanly every reply keeping every section, heading, field, order and faction line intact; list only characters currently present with ${user} at this moment.`
        : `Scene state: after the narrative, add a short Markdown panel under a "## ${heading.status}" heading with the current time, place, weather, characters present and notable items.`
    );
  }
  if (preset.suggestions) {
    rules.push(
      `Reply options: end every reply with a "### ${heading.options}" heading followed by three short numbered options under 40 characters each in ${
        pov === "second" ? "second-person / protagonist voice" : `${user}'s voice`
      }.`
    );
  }
  return rules.join("\n\n");
}

export function roleplayReminder(
  preset: Preset,
  input: { user: string; chinese: boolean; cardPanel: boolean; pov?: CardPov }
): string {
  const { user } = input;
  const pov = input.pov ?? "auto";
  const heading = replyHeadings(input.chinese);
  const parts: string[] = [];

  if (input.chinese) {
    const selfRef = pov === "second" ? "你（主角）" : user;
    if (preset.continuity) {
      const povHint =
        pov === "second"
          ? "主角存活期间严格保持第二人称“你”，勿改称姓名（除非玩家明确要求切第三人称或角色已阵亡进入死后余波）"
          : "保持角色卡规定的人称视角（除非玩家要求切换或已进入死后余波）";
      parts.push(
        `${povHint}；正面承接并写出${selfRef}本轮已声明行动的结果及众人反应，仅禁止替${selfRef}擅自决定后续新行动或新台词，也不复述玩家原话；时间不倒退`
      );
    }
    if (preset.epistemicFog !== false) parts.push("严守信息差，NPC不知晓未传递的远方情报");
    if (preset.structuredThinking !== false) parts.push("若思考请简明5步收束（约600-800字，勿反复背规则拖延）");
    if (preset.sceneState) {
      parts.push(
        input.cardPanel
          ? "正文后完整输出角色卡状态栏，情报覆盖全部主要势力各一行，在场角色仅列此刻同处者"
          : `正文后附简短的“## ${heading.status}”`
      );
    }
    if (preset.suggestions) parts.push(`最后给出“### ${heading.options}”三条（40字内）`);
    return parts.length ? `【回复要求：${parts.join("；")}。】` : "";
  }

  const selfRef = pov === "second" ? "you (protagonist)" : user;
  if (preset.continuity) {
    parts.push(
      `keep ${
        pov === "second" ? 'second-person "you" while alive' : "the card's POV"
      } (allow switch if explicitly requested or post-mortem); render outcomes of ${selfRef}'s stated actions without inventing unprompted new actions/lines; time never goes back`
    );
  }
  if (preset.epistemicFog !== false) parts.push("respect local NPC knowledge bounds");
  if (preset.structuredThinking !== false) parts.push("keep internal reasoning concise (<=5 checks)");
  if (preset.sceneState) {
    parts.push(
      input.cardPanel
        ? "after the narrative, output the full status panel covering every major faction and only present characters"
        : `after the narrative, add a short "## ${heading.status}"`
    );
  }
  if (preset.suggestions) parts.push(`end with "### ${heading.options}" and three options`);
  return parts.length ? `[Reply format: ${parts.join("; ")}.]` : "";
}

export function assembleRoleplay(input: AssembleInput): Assembled {
  const { character, preset, persona } = input;
  const user = (persona?.name || input.userName).trim().slice(0, 60) || "User";
  const raw = {
    char: character.name,
    user,
    persona: persona?.description ?? "",
    description: character.description,
    personality: character.personality,
    scenario: character.scenario,
  };
  const fill = (text: string): string => fillMacros(fillMacros(text, raw, input.seed, input.now), raw, input.seed, input.now).trim();
  const greetings = greetingsOf(character);
  const greeting = fill(greetings[Math.max(0, Math.min(greetings.length - 1, Math.trunc(input.greeting) || 0))] ?? "");

  const sourced: SourcedEntry[] = [
    ...(preset.worldInfo.includeCharacterBook ? character.book.map((entry) => ({ entry, source: character.name, protectedSource: true })) : []),
    ...input.books.flatMap((book) => book.entries.map((entry) => ({ entry, source: book.name, protectedSource: false }))),
  ];
  const recent = input.history.slice(-preset.worldInfo.scanDepth).map((message) => message.content);
  if (input.history.length < preset.worldInfo.scanDepth && greeting) recent.unshift(greeting);
  const world = activateWorldInfo(sourced, recent, preset.worldInfo, input.seed);
  const worldText = (items: readonly Activated[]): string => items.map((item) => fill(item.entry.content)).join("\n\n");
  const atDepthEntries: AssembledAtDepth[] = world.atDepth
    .map((item) => ({
      name: item.entry.comment || item.entry.keys[0] || "World Rule",
      content: fill(item.entry.content),
      depth: item.entry.depth ?? 4,
      role: item.entry.role ?? "system",
    }))
    .filter((item) => item.content.length > 0);

  const main =
    preset.preferCardSystemPrompt && character.systemPrompt.trim()
      ? fill(character.systemPrompt.replace(/\{\{original\}\}/gi, preset.mainPrompt))
      : fill(preset.mainPrompt);

  const bodies: Readonly<Record<SectionId, string>> = {
    main,
    persona: fill(persona?.description ?? ""),
    description: fill(character.description),
    personality: fill(character.personality),
    scenario: fill(character.scenario),
    worldBefore: worldText(world.before),
    examples: fill(character.exampleMessages.replace(/<START>/gi, "")),
    worldAfter: worldText(world.after),
  };
  const sections: AssembledSection[] = preset.sections
    .filter((section) => section.enabled && bodies[section.id].trim())
    .map((section) => ({ id: section.id, title: fill(TITLES[section.id]), text: bodies[section.id] }));

  const postHistory = fill(
    preset.preferCardPostHistory && character.postHistoryInstructions.trim()
      ? character.postHistoryInstructions.replace(/\{\{original\}\}/gi, preset.postHistory)
      : preset.postHistory
  );
  const note = fill(preset.authorNote.text);
  const chinese = storyIsChinese(character, greeting);
  const pov = detectCardPov(character);
  const cardPanel = [...Object.values(bodies), ...atDepthEntries.map((e) => e.content), postHistory, note, greeting].some((text) =>
    STATUS_TEMPLATE.test(text)
  );
  const rules = roleplayRules(preset, { user, chinese, cardPanel, pov });
  const reminder = roleplayReminder(preset, { user, chinese, cardPanel, pov });
  const body = sections.map((section) => (section.title ? `## ${section.title}\n${section.text}` : section.text)).join("\n\n");
  const memory = input.memory?.text.trim() ? input.memory : null;
  const tail = [memory ? `## ${memory.title}\n${memory.text}` : "", rules ? `## Roleplay rules\n${rules}` : ""].filter(Boolean).join("\n\n");
  const system = tail ? `${body.slice(0, MAX_SYSTEM_CHARS - tail.length - 32)}\n\n${tail}`.trim() : body.slice(0, MAX_SYSTEM_CHARS);
  if (memory) sections.push({ id: "memory", title: memory.title, text: memory.text });
  if (rules) sections.push({ id: "rules", title: "Roleplay rules", text: rules });

  return {
    system,
    sections,
    greeting,
    authorNote: note ? { text: note, depth: preset.authorNote.depth } : null,
    postHistory,
    reminder,
    atDepthEntries,
    activated: [...world.before, ...world.after, ...world.atDepth].map((item) => ({
      name: item.entry.comment || item.entry.keys[0] || item.entry.content.slice(0, 40),
      source: item.source,
      reason: item.reason,
      key: item.key,
      position: item.entry.position ?? "before",
      content: fill(item.entry.content).slice(0, 2000),
    })),
    droppedEntries: world.dropped,
    droppedNames: world.droppedNames,
  };
}

function appendToMessage(messages: ApiMessage[], index: number, text: string): void {
  const target = messages[index]!;
  messages[index] = { ...target, content: `${target.content}\n\n${text}` };
}

function mergeAlternating(raw: readonly { role: "user" | "assistant"; content: string }[]): ApiMessage[] {
  const out: ApiMessage[] = [];
  for (const item of raw) {
    const content = item.role === "assistant" ? stripRoleplayThinking(item.content) : item.content.trim();
    if (!content) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === item.role) {
      prev.content = `${prev.content}\n\n${content}`.trim();
    } else {
      out.push({ role: item.role, content });
    }
  }
  return out;
}

export function buildRoleplayPayload(params: {
  playthrough: Playthrough;
  character: Character;
  preset: Preset;
  persona: Persona | null;
  books: readonly WorldBook[];
  messages: readonly ChatMessage[];
  memory: StoryMemory | null;
  compactWindowTurns?: number | null;
}): PreparedRoleplayPayload {
  const { playthrough, character, preset, persona, books, memory } = params;
  const fullNormalized = mergeAlternating(
    params.messages.map((m) => ({ role: m.role, content: m.content }))
  );

  // Determine compaction if raw history is large or explicit window requested
  const rawChars = fullNormalized.reduce((acc, m) => acc + m.content.length, 0);
  let history: ApiMessage[];
  let historyMode = "full";
  const forceWindow = params.compactWindowTurns ?? null;
  if (forceWindow !== null || rawChars > RAW_HISTORY_COMPACT_CHARS) {
    const win = Math.max(4, forceWindow ?? DEFAULT_WINDOW_TURNS);
    // Keep last `win * 2` messages (starting from a user turn)
    let cutIdx = Math.max(0, fullNormalized.length - win * 2);
    while (cutIdx < fullNormalized.length && fullNormalized[cutIdx]!.role !== "user") {
      cutIdx += 1;
    }
    if (cutIdx > 0) {
      historyMode = `compacted:w=${win}`;
      const archived = [
        { role: "user" as const, content: `[前序 ${Math.ceil(cutIdx / 2)} 轮对话已归档至上方故事记忆]` },
        { role: "assistant" as const, content: `[前序剧情已归档至故事记忆，以下保留近 ${Math.ceil((fullNormalized.length - cutIdx) / 2)} 轮完整上下文]` },
      ];
      history = [...archived, ...fullNormalized.slice(cutIdx).map((m) => ({ ...m }))];
    } else {
      history = fullNormalized.map((m) => ({ ...m }));
    }
  } else {
    history = fullNormalized.map((m) => ({ ...m }));
  }

  const inferredUserName = persona?.name || inferUserNameFromHistory(fullNormalized, "User");
  const turn = fullNormalized.filter((m) => m.role === "user").length;
  const greetings = greetingsOf(character);
  const opening = greetings[Math.max(0, Math.min(greetings.length - 1, Math.trunc(playthrough.greeting) || 0))] ?? "";
  const chinese = storyIsChinese(character, opening);
  const memSec = memory ? memorySection(memory, turn, chinese) : null;

  const assembled = assembleRoleplay({
    character,
    persona,
    userName: inferredUserName,
    preset,
    books,
    greeting: playthrough.greeting,
    history: fullNormalized,
    seed: `${playthrough.id}:${turn}`,
    memory: memSec,
  });

  const body: ApiMessage[] = history.map((m) => ({ ...m }));
  if (preset.greetingInHistory && assembled.greeting && body[0]?.role === "user") {
    body.unshift({ role: "assistant", content: assembled.greeting });
  }
  const users = body.map((m, idx) => (m.role === "user" ? idx : -1)).filter((idx) => idx >= 0);

  if (assembled.authorNote && users.length) {
    const goal = body.length - 1 - assembled.authorNote.depth;
    const target = [...users].reverse().find((idx) => idx <= goal) ?? users[0]!;
    appendToMessage(body, target, `[Author's note: ${assembled.authorNote.text}]`);
  }

  if (assembled.atDepthEntries.length && users.length) {
    const sorted = [...assembled.atDepthEntries].sort((a, b) => b.depth - a.depth);
    for (const entry of sorted) {
      const target =
        entry.depth <= 0
          ? users[users.length - 1]!
          : [...users].reverse().find((idx) => idx <= body.length - 1 - entry.depth) ?? users[0]!;
      const tag = entry.role !== "system" ? `World Rule (${entry.name}, ${entry.role})` : `World Rule: ${entry.name}`;
      appendToMessage(body, target, `[${tag}]\n${entry.content}`);
    }
  }

  if (assembled.postHistory && users.length) appendToMessage(body, users[users.length - 1]!, assembled.postHistory);
  if (assembled.reminder && users.length) appendToMessage(body, users[users.length - 1]!, assembled.reminder);

  const finalMessages: ApiMessage[] = [{ role: "system", content: assembled.system }, ...body];
  const promptChars = finalMessages.reduce((acc, m) => acc + m.content.length, 0);

  const sampling = preset.sampling;
  const effectiveEffort =
    playthrough.reasoningEffort !== undefined ? playthrough.reasoningEffort : sampling?.reasoningEffort;

  return {
    messages: finalMessages,
    systemPrompt: assembled.system,
    options: {
      ...(sampling?.temperature != null ? { temperature: sampling.temperature } : {}),
      ...(sampling?.topP != null ? { topP: sampling.topP } : {}),
      ...(sampling?.maxOutputTokens != null ? { maxOutputTokens: sampling.maxOutputTokens } : {}),
      ...(effectiveEffort != null ? { reasoningEffort: effectiveEffort } : {}),
    },
    tavernMeta: {
      inferredUserName,
      droppedEntries: assembled.droppedEntries,
      droppedNames: assembled.droppedNames,
      activatedCount: assembled.activated.length,
      atDepthCount: assembled.atDepthEntries.length,
      activatedNames: assembled.activated.map((a) => a.name),
      historyMode,
      promptChars,
    },
    assembled,
  };
}
