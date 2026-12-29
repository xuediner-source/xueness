import React, { useEffect, useState } from 'react';
import { Check, Cpu, Eye, EyeOff, KeyRound, LoaderCircle, Radio, RefreshCw, Trash2 } from 'lucide-react';
import type { ProviderCompatibilityCheckRecord, ProviderCompatibilityDiagnosticGroup, ProviderCompatibilityTest, ProviderCompatibilityTestMode, ProviderConnectionTest, ProviderDiscoveredModel, ProviderSummary } from '../../xuenessApi';
import { Select } from '../../ui/Select';
import { t as tr, tf } from '../../i18n';
import { LocalRuntimeProbe } from './LocalRuntimeProbe';
import { ProviderCompatibilitySettings } from './ProviderCompatibilitySettings';
import { ProviderConnection } from './ProviderConnection';
import { ProviderLightweightAdvanced } from './ProviderLightweightAdvanced';
import { ProviderSetupGuide } from './ProviderPanels';
import { protocolInfo, useProtocols, type ModelKind } from './protocols';
import {
  adjustedLightweightOutput, originOf, CAPABILITIES, draftsEqual, LIGHTWEIGHT_DEFAULT_CONTEXT, plainHttpReach,
  LIGHTWEIGHT_DEFAULT_OUTPUT, MAX_CONTEXT_WINDOW, MIN_CONTEXT_WINDOW, newProviderDraftChanged, providerDraftFromSummary,
  REASONING_LEVELS, UNSAVED_ACTIONS_HELP_ID, validateProviderDraft,
} from './providerDraft';
import type { ProviderDraft } from './providerDraft';
import { modelProblemText } from './modelProblem';

/** What a kind of model is tested with, how a good answer reads, and where the model is put to use. */
const BY_KIND: Record<ModelKind, { test: string; note: string; passed: string; use: string }> = {
  chat: { test: '测试对话', note: '对话测试只检查一次简短文本回复，不验证工具调用；服务商可能收取少量费用。', passed: '对话测试成功，响应时间 {0} ms（未验证工具）', use: '用于当前运行' },
  decision: { test: '测试接口', note: '测试会问它一道答案是「对」的是非题，看它给的概率；服务商可能收取少量费用。', passed: '接口测试成功，响应时间 {0} ms。答案是「对」的那道题，它给了 {1}%。', use: '用来判定工具调用' },
  transcription: { test: '测试接口', note: '测试会发半秒钟的提示音，看地址和密钥对不对；服务商可能收取少量费用。', passed: '接口测试成功，响应时间 {0} ms。', use: '用来听写语音' },
};

export function ProviderEditor({
  draft,
  original,
  hasKey,
  busy,
  testing,
  testResult,
  testError,
  compatibilityMode = 'conversation',
  compatibilityResult = null,
  compatibilityError = '',
  compatibilityTesting = false,
  compatibilityTestReady = false,
  compatibilityHistory = [],
  compatibilityGroups = [],
  compatibilityAdoptionReady = false,
  adoptingCompatibility = false,
  onCompatibilityModeChange = () => undefined,
  onCompatibilityTest = () => undefined,
  onAdoptCompatibility = () => undefined,
  onLoadCompatibilityCandidate = () => undefined,
  discovering = false,
  discoveredModels = null,
  discoveryError = '',
  deleting,
  onDraftChange,
  runtimeMonitorEnabled = false,
  onSave,
  onUse,
  onTest,
  onDiscover = () => undefined,
  onSelectDiscoveredModel = () => undefined,
  onDelete,
  onCancelDelete,
  onCancelEdit,
}: {
  draft: ProviderDraft;
  original: ProviderSummary | null;
  hasKey: boolean;
  busy: boolean;
  testing: boolean;
  testResult: ProviderConnectionTest | null;
  testError: string;
  compatibilityMode?: ProviderCompatibilityTestMode;
  compatibilityResult?: ProviderCompatibilityTest | null;
  compatibilityError?: string;
  compatibilityTesting?: boolean;
  compatibilityTestReady?: boolean;
  compatibilityHistory?: ProviderCompatibilityCheckRecord[];
  compatibilityGroups?: ProviderCompatibilityDiagnosticGroup[];
  compatibilityAdoptionReady?: boolean;
  adoptingCompatibility?: boolean;
  onCompatibilityModeChange?: (mode: ProviderCompatibilityTestMode) => void;
  onCompatibilityTest?: () => void;
  onAdoptCompatibility?: () => void;
  onLoadCompatibilityCandidate?: (compatibility: NonNullable<ProviderSummary['compatibility']>) => void;
  discovering?: boolean;
  discoveredModels?: ProviderDiscoveredModel[] | null;
  discoveryError?: string;
  deleting: boolean;
  onDraftChange: (draft: ProviderDraft) => void;
  runtimeMonitorEnabled?: boolean;
  onSave: (event: React.FormEvent<HTMLFormElement>) => void;
  onUse: () => void;
  onTest: () => void;
  onDiscover?: () => void;
  onSelectDiscoveredModel?: (model: string) => void;
  onDelete: () => void;
  onCancelDelete: () => void;
  onCancelEdit: () => void;
}) {
  const [keyVisible, setKeyVisible] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  useProtocols();
  const protocol = protocolInfo(draft.protocol), chat = protocol.kind === 'chat', words = BY_KIND[protocol.kind];
  const validationError = validateProviderDraft(draft);
  const isNew = original === null;
  // A saved key stays with the server it was entered for.
  const moved = original !== null && originOf(original.baseUrl) !== originOf(draft.baseUrl);
  const changed = isNew ? newProviderDraftChanged(draft) : !draftsEqual(draft, providerDraftFromSummary(original));
  const locked = busy || testing || compatibilityTesting || adoptingCompatibility;
  const canSave = !locked && changed && !validationError;
  const update = <K extends keyof ProviderDraft>(field: K, value: ProviderDraft[K]) => onDraftChange({ ...draft, [field]: value });
  const runtimeProfile = draft.runtimeProfile ?? 'standard', reach = plainHttpReach(draft.baseUrl);
  const changeRuntimeProfile = (value: 'standard' | 'lightweight') => {
    if (value === 'standard' && draft.toolCalling === 'json') return;
    onDraftChange({
      ...draft,
      runtimeProfile: value,
      ...(value === 'lightweight' ? {
        contextWindow: draft.contextWindow ?? LIGHTWEIGHT_DEFAULT_CONTEXT,
        maxOutputTokens: draft.maxOutputTokens ?? LIGHTWEIGHT_DEFAULT_OUTPUT,
        toolCalling: draft.toolCalling ?? 'native',
      } : {}),
    });
  };
  const changeContextWindow = (value: number | undefined) => {
    const next: ProviderDraft = { ...draft, contextWindow: value };
    if (runtimeProfile === 'lightweight') next.maxOutputTokens = adjustedLightweightOutput(value, draft.maxOutputTokens);
    onDraftChange(next);
  };

  useEffect(() => { setKeyVisible(false); }, [draft.id, isNew]);

  // 轻量设置页的「高级」分组：只调整展示，字段、取值和保存行为保持不变。
  const advancedRuntimeSettings = (
    <>
      {draft.protocol === 'openai' && <ProviderCompatibilitySettings
        draft={draft} original={original} isNew={isNew} locked={locked} runtimeProfile={runtimeProfile} onDraftChange={onDraftChange}
        compatibilityMode={compatibilityMode} compatibilityResult={compatibilityResult} compatibilityError={compatibilityError}
        compatibilityTesting={compatibilityTesting} compatibilityTestReady={compatibilityTestReady} compatibilityHistory={compatibilityHistory}
        compatibilityGroups={compatibilityGroups} compatibilityAdoptionReady={compatibilityAdoptionReady} adoptingCompatibility={adoptingCompatibility}
        onCompatibilityModeChange={onCompatibilityModeChange} onCompatibilityTest={onCompatibilityTest}
        onAdoptCompatibility={onAdoptCompatibility} onLoadCompatibilityCandidate={onLoadCompatibilityCandidate}
        toolCalling={draft.toolCalling} onSwitchToNative={() => update('toolCalling', 'native')}
      />}
      {draft.protocol === 'anthropic' && <p className="xn-provider-hint">{tr('stream_usage 与 JSON 工具模式仅适用于 OpenAI-compatible API。')}</p>}

      {runtimeProfile === 'lightweight' && <ProviderLightweightAdvanced
        draft={draft} locked={locked} runtimeProfile={runtimeProfile} advancedOpen={advancedOpen} onAdvancedToggle={setAdvancedOpen}
        runtimeMonitorEnabled={runtimeMonitorEnabled} onDraftChange={onDraftChange}
      />}
    </>
  );

  return <form className="xn-provider-editor" onSubmit={onSave} data-testid="model-provider-editor">
    <header className="xn-provider-editor__header">
      <div className="xn-provider-editor__title-row">
        <span className="xn-provider-editor__icon"><Cpu size={19} aria-hidden="true" /></span>
        <div className="xn-provider-editor__title-copy">
          <h3 title={isNew ? tr('新建配置') : (draft.name || original.name)}>{isNew ? tr('新建配置') : (draft.name || original.name)}</h3>
          <p>{isNew ? tr('配置一个可用于当前运行的模型服务商。') : `${tr('自定义模型服务商')} · ${original.id}`}</p>
        </div>
      </div>
      {!isNew && <div className="xn-provider-editor__header-actions">
        <button type="button" className="xn-provider-button" disabled={locked || changed} title={changed ? tr('请先保存更改，再测试或使用此配置。') : undefined} aria-describedby={changed ? UNSAVED_ACTIONS_HELP_ID : undefined} onClick={onTest}>
          {testing ? <LoaderCircle size={14} className="xn-provider-spin" aria-hidden="true" /> : <Radio size={14} aria-hidden="true" />}
          {tr(testing ? '正在测试连接' : words.test)}
        </button>
        <button type="button" className="xn-provider-button" disabled={locked || changed} title={changed ? tr('请先保存更改，再测试或使用此配置。') : undefined} aria-describedby={changed ? UNSAVED_ACTIONS_HELP_ID : undefined} onClick={onUse}>{tr(words.use)}</button>
        <button type="button" className="xn-provider-icon-button xn-provider-icon-button--danger" disabled={busy || testing} aria-label={tr('删除配置')} title={tr('删除配置')} onClick={onDelete}><Trash2 size={16} aria-hidden="true" /></button>
      </div>}
    </header>
    {original && changed && <p className="xn-provider-hint" id={UNSAVED_ACTIONS_HELP_ID} role="status">{tr('请先保存更改，再测试或使用此配置。')}</p>}
    {isNew && <ProviderSetupGuide />}
    {!isNew && <p className="xn-provider-test-note">{tr(words.note)}</p>}
    {testResult && <p className="xn-provider-test-feedback" role="status"><Check size={15} aria-hidden="true" />{tf(words.passed, [testResult.latencyMs, testResult.probability === undefined ? '?' : Math.round(testResult.probability * 100)])}</p>}{testResult && chat && original && !changed && <LocalRuntimeProbe providerId={original.id} runKey={testResult} disabled={busy || locked} onApply={s => onDraftChange({ ...draft, ...(s.contextWindow ? { contextWindow: s.contextWindow, maxOutputTokens: runtimeProfile === 'lightweight' ? adjustedLightweightOutput(s.contextWindow, draft.maxOutputTokens) : draft.maxOutputTokens } : {}), ...(s.toolCalling ? { toolCalling: s.toolCalling } : {}) })} />}
    {original?.problem && !changed && <p className="xn-provider-test-feedback xn-provider-test-feedback--error" role="alert" data-testid="provider-problem"><Radio size={15} aria-hidden="true" />{tf('这个配置还不能用：{0}', [modelProblemText(original.problem)])}</p>}
    {testError && <p className="xn-provider-test-feedback xn-provider-test-feedback--error" role="alert"><Radio size={15} aria-hidden="true" />{tr('连接测试失败：')}{testError}</p>}

    <section className="xn-provider-section">
      <div className="xn-provider-section__heading"><h4>{tr('基本信息')}</h4><p>{tr(isNew ? '填写显示名称；配置 ID 已自动生成，通常无需修改。' : '为配置指定稳定的 ID 和显示名称。')}</p></div>
      <div className="xn-provider-fields xn-provider-fields--identity">
        <label className="xn-provider-field">
          <span>{tr('显示名称')}</span>
          <input autoComplete="off" disabled={locked} value={draft.name} onChange={event => update('name', event.currentTarget.value)} required aria-label={tr('显示名称')} />
        </label>
        <label className="xn-provider-field">
          <span>{tr('配置 ID')}</span>
          <input autoComplete="off" disabled={locked || !isNew} value={draft.id} onChange={event => update('id', event.currentTarget.value)} required aria-label={tr('配置 ID')} spellCheck={false} />
          <small>{tr(isNew ? '自动生成的 ID 可手动修改；保存后不能修改。' : '配置 ID 不能修改。')}</small>
        </label>
      </div>
    </section>

    <ProviderConnection draft={draft} locked={locked} onDraftChange={onDraftChange} />

    <section className="xn-provider-section">
      <div className="xn-provider-section__heading xn-provider-section__heading--split">
        <div><h4>{tr('API 密钥')}</h4><p>{tr(moved && hasKey ? '已保存的密钥只给原来那个地址用。换了地址，要重新填。' : '留空保留已有密钥；服务器不会返回或回显密钥。')}</p></div>
        <span className="xn-provider-key-status" data-configured={hasKey}>
          <span aria-hidden="true" />{hasKey ? tr('已配置密钥') : tr('未配置密钥')}
        </span>
      </div>
      <div className="xn-provider-key-input">
        <input
          autoComplete="new-password"
          disabled={locked}
          type={keyVisible ? 'text' : 'password'}
          value={draft.apiKey}
          onChange={event => update('apiKey', event.currentTarget.value)}
          placeholder={tr(isNew ? '粘贴服务商提供的 API 密钥' : moved ? '换了地址，请填这个地址的密钥' : '留空保留已有密钥')}
          aria-label={tr('API 密钥')}
          spellCheck={false}
        />
        <button type="button" className="xn-provider-icon-button" disabled={locked} aria-label={tr(keyVisible ? '隐藏密钥' : '显示密钥')} title={tr(keyVisible ? '隐藏密钥' : '显示密钥')} onClick={() => setKeyVisible(value => !value)}>
          {keyVisible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
        </button>
      </div>
      {(reach === 'computer' || reach === 'network') && <p className="xn-provider-hint">{tr('本机和局域网里的服务通常不需要密钥，可以留空；留空仍会保留已保存的密钥。')}</p>}
    </section>

    <section className="xn-provider-section">
      <div className="xn-provider-section__heading"><h4>{tr('模型')}</h4><p>{tr('每个自定义配置对应一个模型 ID。')}</p></div>
      <label className="xn-provider-field">
        <span>{tr('模型名称')}</span>
        <input autoComplete="off" disabled={locked} value={draft.model} onChange={event => update('model', event.currentTarget.value)} required aria-label={tr('模型名称')} spellCheck={false} />
      </label>
      <div className="xn-provider-discovery" data-testid="provider-model-discovery">
        <div className="xn-provider-discovery__actions">
          <button type="button" className="xn-provider-button" disabled={locked || discovering || !original || !protocol.lists || changed} onClick={onDiscover}>
            {discovering ? <LoaderCircle size={14} className="xn-provider-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
            {tr(discovering ? '正在发现模型' : '发现模型')}
          </button>
          <span>{tr('只读取已保存配置的模型列表，不会发送聊天请求。')}</span>
        </div>
        {!original && <p className="xn-provider-hint">{tr('请先保存配置，再发现模型。')}</p>}
        {!protocol.lists && <p className="xn-provider-hint">{tr('这个服务不提供模型列表，请照它的文档填模型名称。')}</p>}
        {original && protocol.lists && changed && <p className="xn-provider-hint">{tr('当前更改尚未保存；请先保存配置，再发现模型。')}</p>}
        {discovering && <p className="xn-provider-hint" role="status">{tr('正在读取服务商提供的模型列表…')}</p>}
        {discoveryError && <p className="xn-provider-feedback xn-provider-feedback--error" role="alert">{discoveryError}</p>}
        {!discovering && discoveredModels && discoveredModels.length === 0 && !discoveryError && <p className="xn-provider-hint" role="status">{tr('服务商没有返回可用模型。')}</p>}
        {discoveredModels && discoveredModels.length > 0 && <ul className="xn-provider-discovery__list" aria-label={tr('发现的模型')}>
          {discoveredModels.map(model => <li key={model.id}>
            <button type="button" className="xn-provider-discovery__model" data-selected={draft.model === model.id} disabled={locked} onClick={() => onSelectDiscoveredModel(model.id)}>
              <span>{model.id}</span>
              {(model.note || model.ownedBy || model.created !== undefined) && <small>{[model.note, model.ownedBy, model.created !== undefined ? String(model.created) : ''].filter(Boolean).join(' · ')}</small>}
            </button>
          </li>)}
        </ul>}
      </div>
    </section>

    {chat ? <>
    <section className="xn-provider-section" data-testid="provider-runtime-settings">
      <div className="xn-provider-section__heading"><h4>{tr('运行配置')}</h4><p>{tr('轻量配置为本地或小上下文模型限制输入预算与输出长度。')}</p></div>
      {runtimeProfile === 'lightweight' && <p className="xn-provider-common__label">{tr('常用')}</p>}
      <fieldset className="xn-provider-option-list" disabled={locked}>
        <legend>{tr('运行档位')}</legend>
        <label>
          <input type="radio" name={`provider-runtime-${draft.id || 'new'}`} value="standard" checked={runtimeProfile === 'standard'} disabled={draft.toolCalling === 'json'} onChange={() => changeRuntimeProfile('standard')} />
          <span>{tr('标准')}</span>
        </label>
        <label>
          <input type="radio" name={`provider-runtime-${draft.id || 'new'}`} value="lightweight" checked={runtimeProfile === 'lightweight'} onChange={() => changeRuntimeProfile('lightweight')} />
          <span>{tr('本地轻量')}</span>
        </label>
      </fieldset>
      {draft.toolCalling === 'json' && <p className="xn-provider-hint">{tr('JSON 工具模式仅适用于 OpenAI-compatible 本地轻量配置；先切回原生工具调用，才能选择标准。')}</p>}
      <div className="xn-provider-fields xn-provider-runtime-fields">
        <label className="xn-provider-field">
          <span>{tr('上下文窗口（tokens）')}</span>
          <input type="number" inputMode="numeric" min={MIN_CONTEXT_WINDOW} max={MAX_CONTEXT_WINDOW} step={1} disabled={locked} value={draft.contextWindow ?? ''} placeholder={runtimeProfile === 'lightweight' ? String(LIGHTWEIGHT_DEFAULT_CONTEXT) : tr('留空使用服务默认')}
            onChange={event => changeContextWindow(event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber)} aria-label={tr('上下文窗口（tokens）')} />
          <small>{tr('按实际部署的模型填写，范围 16384–262144；轻量留空时按 16384。')}</small>
          {draft.protocol === 'ollama' && <small>{tr('Ollama 会按这个大小载入模型；留空就用它自己的默认值，通常很小。')}</small>}
        </label>
        <label className="xn-provider-field">
          <span>{tr('最大输出（tokens）')}</span>
          <input type="number" inputMode="numeric" min={128} max={32768} step={1} disabled={locked} value={draft.maxOutputTokens ?? ''} placeholder={runtimeProfile === 'lightweight' ? String(LIGHTWEIGHT_DEFAULT_OUTPUT) : tr('留空不额外限制')}
            onChange={event => update('maxOutputTokens', event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber)} aria-label={tr('最大输出（tokens）')} />
          <small>{tr('有效范围 128–32768；轻量默认 1024，且不超过上下文的一半。')}</small>
        </label>
      </div>
      {draft.protocol === 'openai' && <>
        <label className="xn-provider-field xn-provider-runtime-select">
          <span>{tr('工具调用')}</span>
          <Select aria-label={tr('工具调用')} disabled={locked} value={draft.toolCalling ?? 'native'} onChange={event => update('toolCalling', event.currentTarget.value as NonNullable<ProviderDraft['toolCalling']>)}>
            <option value="native">{tr('原生工具调用')}</option>
            <option value="json" disabled={runtimeProfile !== 'lightweight'}>{tr('JSON 工具模式')}</option>
          </Select>
        </label>
        {runtimeProfile !== 'lightweight' && <p className="xn-provider-hint">{tr('JSON 工具模式仅适用于 OpenAI-compatible 本地轻量配置。')}</p>}
      </>}
      <details className="xn-provider-advanced" data-testid="provider-advanced-settings">
        <summary>{tr('高级')}</summary>
        <p className="xn-provider-advanced__intro">{tr('高级项默认折叠；展开后的字段、取值和保存行为保持不变。')}</p>
        {advancedRuntimeSettings}
      </details>
      {runtimeProfile !== 'lightweight' && Boolean(draft.lightweightOptions && Object.keys(draft.lightweightOptions).length > 0) && <p className="xn-provider-hint">{tr('已保存的轻量选项会保留；标准运行配置不会应用这些选项。')}</p>}
    </section>

    <section className="xn-provider-section">
      <div className="xn-provider-section__heading"><h4>{tr('模型能力')}</h4><p>{tr('只声明此模型和服务端确实支持的输入类型。')}</p></div>
      <fieldset className="xn-provider-option-list" disabled={locked}>
        <legend>{tr('支持的附件类型')}</legend>
        {CAPABILITIES.map(capability => <label key={capability.id}>
          <input type="checkbox" checked={draft.capabilities.includes(capability.id)} onChange={event => update('capabilities', event.currentTarget.checked ? [...draft.capabilities, capability.id] : draft.capabilities.filter(value => value !== capability.id))} />
          <span>{tr(capability.label)}</span>
        </label>)}
      </fieldset>
      {protocol.effort && <fieldset className="xn-provider-option-list" disabled={locked}>
        <legend>{tr('支持的推理等级')}</legend>
        {REASONING_LEVELS.map(level => <label key={level}>
          <input type="checkbox" checked={draft.reasoningLevels.includes(level)} onChange={event => update('reasoningLevels', event.currentTarget.checked ? [...draft.reasoningLevels, level] : draft.reasoningLevels.filter(value => value !== level))} />
          <span>{level}</span>
        </label>)}
      </fieldset>}
      {draft.protocol === 'anthropic' && <p className="xn-provider-hint">{tr('当前 API 不接受 Anthropic 推理等级声明。')}</p>}
    </section>
    </> : <section className="xn-provider-section" data-testid="provider-helper-use">
      <div className="xn-provider-section__heading"><h4>{tr('用在哪里')}</h4><p>{tr(protocol.kind === 'decision' ? '决策模型不聊天，对话的模型列表里不会出现它。保存后点「用来判定工具调用」，高风险的工具调用执行前就先问它。' : '转写模型不聊天，对话的模型列表里不会出现它。保存后点「用来听写语音」，测地线和系综的实时语音就用它。')}</p></div>
    </section>}

    {validationError && changed && <p className="xn-provider-validation" role="status">{tr(validationError)}</p>}
    {deleting && <div className="xn-provider-delete-confirm" role="alertdialog" aria-modal="false" aria-label={tr('确认删除配置')}>
      <div><strong>{tf('删除 {0}？', [original?.name ?? draft.id])}</strong><p>{tr('删除后不能恢复此模型配置。')}</p></div>
      <div><button type="button" className="xn-provider-button" disabled={busy} onClick={onCancelDelete}>{tr('取消')}</button><button type="button" className="xn-provider-button xn-provider-button--danger" disabled={busy} onClick={onDelete}>{busy ? tr('正在删除') : tr('确认删除')}</button></div>
    </div>}
    <footer className="xn-provider-editor__footer">
      {original && <span className="xn-provider-save-note"><KeyRound size={14} aria-hidden="true" />{tr('密钥留空保留已有值，服务器不会回显密钥。')}</span>}
      <div className="xn-provider-editor__footer-actions">
        {original && <button type="button" className="xn-provider-button" disabled={locked || changed} title={changed ? tr('请先保存更改，再测试或使用此配置。') : undefined} aria-describedby={changed ? UNSAVED_ACTIONS_HELP_ID : undefined} onClick={onUse}>{tr(words.use)}</button>}
        {changed && <button type="button" className="xn-provider-button" disabled={locked} onClick={onCancelEdit}>{tr(isNew ? '取消' : '放弃更改')}</button>}
        <button type="submit" className="xn-provider-button xn-provider-button--primary" disabled={!canSave}>
          {busy ? <LoaderCircle size={15} className="xn-provider-spin" aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
          {tr(busy ? '正在保存' : '保存配置')}
        </button>
      </div>
    </footer>
  </form>;
}
