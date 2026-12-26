import { useEffect, useState } from 'react';
import { post } from '../../xuenessApi';
import { t, tf } from '../../i18n';
import './CompletionChecks.css';

export type DeliveryRequirement = { id: string; label: string; path?: string | null; contains: string[]; min_links: number; headings?: string[]; unchecked?: string[] };
export type CompletionAssessment = {
  verified?: boolean; tool_execution_success?: boolean; delivery_status?: string;
  status?: "verified" | "unverified" | "not_applicable" | "incomplete";
  verification_status?: "verified" | "unverified" | "not_applicable" | "incomplete";
  tool_execution_status?: "succeeded" | "failed" | "incomplete" | "not_applicable";
  delivery_checks?: Record<string, { status: string; reason?: string; scope?: string; items?: (DeliveryRequirement & { passed: boolean; missing: string[] })[] }>;
};

const DETAILS = ['目标文件：{0}', '缺少内容：{0}', '缺少章节：{0}', '只在注释里出现，不算完成：{0}', '来源链接不足：{0}'];
/** The host's words, in the reader's language; what follows the colon is the person's or the model's own. */
function checkText(text: string): string {
  const known = DETAILS.find(detail => text.startsWith(detail.slice(0, -3)));
  return known ? tf(known, [text.slice(known.length - 3)]) : t(text);
}

export function CompletionChecks({ sessionId, completion, items, disabled, onSaved, onOpenFile, compact = false, openEditorRequest = 0 }: {
  sessionId: string; completion?: CompletionAssessment | null; items: DeliveryRequirement[];
  disabled?: boolean; onSaved: () => void;
  onOpenFile?: (path: string) => void;
  compact?: boolean; openEditorRequest?: number;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(items);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // The workbench can reconstruct an equivalent requirements array on each
  // render. Sync only when its content changes so a parent refresh does not
  // erase an in-progress edit.
  const itemsSignature = JSON.stringify(items);
  useEffect(() => {
    setDraft(JSON.parse(itemsSignature) as DeliveryRequirement[]);
    setEditing(false);
    setError('');
  }, [sessionId, itemsSignature]);
  const check = completion?.delivery_checks?.planning;
  const fileItems = items.map(item => ({ ...item, ...check?.items?.find(result => result.id === item.id) }))
    .concat((check?.items ?? []).filter(item => !items.some(requirement => requirement.id === item.id)))
    .filter(item => Boolean(item.path));
  const verificationStatus = completion?.status ?? completion?.verification_status;
  const toolFailed = completion?.tool_execution_status === 'failed' || completion?.tool_execution_status === 'incomplete';
  const toolNotApplicable = !toolFailed && (verificationStatus === 'not_applicable'
    || (verificationStatus === undefined && completion?.tool_execution_status === 'not_applicable'));
  useEffect(() => {
    if (openEditorRequest > 0) { setDraft(items); setEditing(true); }
  }, [sessionId, openEditorRequest]);
  if (compact && !items.length && !editing && !check?.items?.length
      && check?.status !== 'failed' && completion?.delivery_status !== 'failed') return null;
  const toolOk = toolNotApplicable ? undefined
    : toolFailed ? false
      : completion?.tool_execution_status === 'succeeded' ? true
        : completion?.tool_execution_status === 'not_applicable' && verificationStatus === 'unverified' ? false
          : completion?.tool_execution_success ?? completion?.verified;
  const toolBadgeStatus = toolNotApplicable ? 'not-applicable' : toolOk === true ? 'passed' : toolOk === false ? 'failed' : 'unchecked';
  const toolBadgeText = toolNotApplicable
    ? t('无需工具验证')
    : toolOk === true ? t('工具执行成功') : toolOk === false ? t('有工具调用没有成功') : t('还没核对工具结果');
  const update = (index: number, patch: Partial<DeliveryRequirement>) => setDraft(current => current.map((item, i) => i === index ? { ...item, ...patch } : item));
  const save = async () => {
    setSaving(true); setError('');
    try { await post(`/api/delivery/${encodeURIComponent(sessionId)}`, { items: draft }); setEditing(false); onSaved(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t('保存失败')); }
    finally { setSaving(false); }
  };
  const deliveryStatus = completion?.delivery_status ?? 'unchecked';
  const compactChat = verificationStatus === 'not_applicable' && !toolFailed && deliveryStatus === 'not_assessed'
    && items.length === 0 && !check?.reason && !check?.items?.length && !editing;
  if (compactChat) return <button className="xn-delivery-checks__button xn-delivery-checks__compact-entry"
    type="button" disabled={disabled || saving} aria-expanded={editing}
    onClick={() => { setDraft(items); setEditing(true); }}>
    {t('编辑交付清单')}
  </button>;
  return <><div className="xn-delivery-files" data-testid="delivery-files">
    {fileItems.map(item => <div className="xn-delivery-file" key={item.id}>
      <span className="xn-delivery-file__icon" aria-hidden="true">↗</span>
      <span className="xn-delivery-file__copy"><strong>{checkText(item.label)}</strong><span title={item.path ?? ''}>{item.path}</span></span>
      <span className="xn-delivery-file__status" data-status={item.passed === true ? 'passed' : item.passed === false ? 'failed' : 'unchecked'}>
        {t(item.passed === true ? '已检查' : item.passed === false ? '检查未通过' : '待检查')}
      </span>
      {onOpenFile && <button type="button" className="xn-delivery-checks__button" onClick={() => onOpenFile(item.path!)}>{t('打开文件')}</button>}
    </div>)}
  </div><details className="xn-delivery-checks" data-delivery-status={deliveryStatus}
    open={editing || deliveryStatus === 'failed'}>
    <summary className="xn-delivery-checks__summary">
      <span className="xn-delivery-checks__title">{t('交付检查')}</span>
      <span className="xn-delivery-checks__badges">
        <span className="xn-delivery-checks__badge" data-status={toolBadgeStatus}>
          {toolBadgeText}
        </span>
        <span className="xn-delivery-checks__badge" data-status={deliveryStatus === 'passed' ? 'passed' : deliveryStatus === 'failed' ? 'failed' : 'unchecked'}>
          {deliveryStatus === 'passed' ? t('交付检查通过') : deliveryStatus === 'failed' ? t('交付检查未通过') : t('交付内容尚未检查')}
        </span>
      </span>
    </summary>
    <div className="xn-delivery-checks__body">
      <p className="xn-delivery-checks__intro">{t('工具成功只证明引用的调用成功；交付检查另行核对文件、必需条目和链接数量。')}</p>
      {check?.reason && <p className="xn-delivery-checks__reason" role="status">{t(check.reason)}</p>}
      {check?.items?.map(item => <div className="xn-delivery-checks__item" data-status={item.passed ? 'passed' : 'failed'} key={item.id}>
        <strong>{item.passed ? '✓ ' : '○ '}{checkText(item.label)}</strong>
        {(item.missing ?? []).length > 0 && <ul>{(item.missing ?? []).map(reason => <li key={reason}>{checkText(reason)}</li>)}</ul>}
        {(item.unchecked ?? []).length > 0 && <small>{t('这些是描述，无法自动核对，请自己看一眼：')}{(item.unchecked ?? []).join('；')}</small>}
      </div>)}
      {check?.scope && <small className="xn-delivery-checks__scope">{t(check.scope)}</small>}
      {!completion && items.map(item => <p className="xn-delivery-checks__listed-item" key={item.id}>
        <strong>{checkText(item.label)}</strong>{item.path && <span>{item.path}</span>}
      </p>)}
      <button className="xn-delivery-checks__button" type="button" disabled={disabled || saving}
        onClick={() => { setDraft(items); setEditing(value => !value); }}>
        {t(editing ? '取消编辑' : '编辑交付清单')}
      </button>
      {editing && <div className="xn-delivery-checks__editor">
        {draft.map((item, index) => <fieldset className="xn-delivery-checks__requirement" key={item.id} disabled={disabled || saving}>
          <legend>{item.label || t('交付项目')}</legend>
          <label>{t('交付项目')}<input value={item.label} maxLength={500} onChange={event => update(index, { label: event.target.value })} /></label>
          <label>{t('目标文件（可选）')}<input value={item.path ?? ''} onChange={event => update(index, { path: event.target.value || null })} /></label>
          <label>{t('必须原样出现的文字（每行一项）')}<textarea value={(item.contains ?? []).join('\n')} onChange={event => update(index, { contains: event.target.value.split('\n').filter(Boolean) })} /></label>
          <label>{t('必须有的章节标题（每行一项）')}<textarea value={(item.headings ?? []).join('\n')} onChange={event => update(index, { headings: event.target.value.split('\n').filter(Boolean) })} /></label>
          <label>{t('最少来源链接')}<input type="number" min={0} max={100} value={item.min_links} onChange={event => update(index, { min_links: Number(event.target.value) })} /></label>
          <button className="xn-delivery-checks__button xn-delivery-checks__button--quiet" type="button"
            onClick={() => setDraft(current => current.filter((_, i) => i !== index))}>{t('移除')}</button>
        </fieldset>)}
        <div className="xn-delivery-checks__actions">
          <button className="xn-delivery-checks__button" type="button" disabled={disabled || saving || draft.length >= 40}
            onClick={() => setDraft(current => [...current, { id: `user_${Date.now()}`, label: '', path: null, contains: [], min_links: 0 }])}>
            {t('添加交付项目')}
          </button>
          <button className="xn-delivery-checks__button xn-delivery-checks__button--primary" type="button"
            disabled={disabled || saving} onClick={() => void save()}>
            {t(saving ? '保存中…' : '保存清单')}
          </button>
        </div>
      </div>}
      {error && <p className="xn-delivery-checks__error" role="alert">{error}</p>}
    </div>
  </details></>;
}
