/** How a service is spoken to and where it is: the protocol, the services known to speak it, the address, and leave for plain HTTP. */
import React from 'react';
import { t as tr } from '../../i18n';
import { Select } from '../../ui/Select';
import { protocolOptions, ServiceChips } from './ProtocolChoice';
import { protocolInfo, said, useProtocols } from './protocols';
import { LOCAL_ENDPOINTS, plainHttpReach, providerDraftWithEndpoint, providerDraftWithLocalEndpoint, providerDraftWithProtocol, providerDraftWithService, type ProviderDraft } from './providerDraft';

export function ProviderConnection({ draft, locked, onDraftChange }: { draft: ProviderDraft; locked: boolean; onDraftChange(draft: ProviderDraft): void }): React.JSX.Element {
  const rows = useProtocols(), protocol = protocolInfo(draft.protocol), reach = plainHttpReach(draft.baseUrl), hint = said(protocol.hint);
  // The servers of this computer have templates of their own below, which also set the light profile.
  const local = protocol.id === 'openai', services = local ? protocol.services.filter(item => !LOCAL_ENDPOINTS.some(known => known.url === item.baseUrl)) : protocol.services;
  return <section className="xn-provider-section">
    <div className="xn-provider-section__heading"><h4>{tr('连接设置')}</h4><p>{tr('指定兼容协议和服务 API 地址。')}</p></div>
    <div className="xn-provider-fields">
      <label className="xn-provider-field">
        <span>{tr('接口协议')}</span>
        <Select aria-label={tr('接口协议')} disabled={locked} value={draft.protocol} onChange={event => onDraftChange(providerDraftWithProtocol(draft, event.currentTarget.value))}>{protocolOptions(rows)}</Select>
        {hint && <small>{hint}</small>}
      </label>
      <label className="xn-provider-field">
        <span>{tr('API 地址')}</span>
        <input autoComplete="off" disabled={locked} value={draft.baseUrl} onChange={event => onDraftChange(providerDraftWithEndpoint(draft, event.currentTarget.value))} placeholder="https://api.example.com/v1" required aria-label={tr('API 地址')} spellCheck={false} />
      </label>
    </div>
    <ServiceChips services={services} address={draft.baseUrl} disabled={locked} onPick={service => onDraftChange(providerDraftWithService(draft, service))} />
    {reach === 'computer' && <fieldset className="xn-provider-option-list xn-provider-loopback-http" disabled={locked} data-testid="provider-loopback-http-opt-in">
      <legend>{tr('本机 HTTP 安全授权')}</legend>
      <label>
        <input type="checkbox" checked={draft.allowLoopbackHttp} onChange={event => onDraftChange({ ...draft, allowLoopbackHttp: event.currentTarget.checked })} aria-describedby="provider-loopback-http-help" />
        <span>{tr('允许此配置通过未加密 HTTP 连接到本机回环地址')}</span>
      </label>
      <small id="provider-loopback-http-help">{tr('只对这台电脑有效：127.0.0.1、::1 或 localhost。此授权只作用于当前配置。')}</small>
    </fieldset>}
    {reach === 'network' && <fieldset className="xn-provider-option-list xn-provider-loopback-http" disabled={locked} data-testid="provider-lan-http-opt-in">
      <legend>{tr('局域网 HTTP 授权')}</legend>
      <label>
        <input type="checkbox" checked={draft.allowLanHttp} onChange={event => onDraftChange({ ...draft, allowLanHttp: event.currentTarget.checked })} aria-describedby="provider-lan-http-help" />
        <span>{tr('这台机器在我自己的网络里，允许此配置用未加密 HTTP 连接它')}</span>
      </label>
      <small id="provider-lan-http-help">{tr('密钥和对话会以明文经过你的网络。地址如果通向公网，会拒绝连接；公网服务请用 https。')}</small>
    </fieldset>}
    {local && <div className="xn-provider-local-endpoints" role="group" aria-label={tr('本地服务地址模板')}>
      <span>{tr('本地服务地址模板')}</span>
      <div>{LOCAL_ENDPOINTS.map(endpoint => <button key={endpoint.label} type="button" className="xn-provider-button" disabled={locked} onClick={() => onDraftChange(providerDraftWithLocalEndpoint(draft, endpoint.url))} title={endpoint.url}>{endpoint.label}</button>)}</div>
      <small>{tr('只填入地址并切换到本地轻量；不会填写模型名称或发送请求。')}</small>
    </div>}
  </section>;
}
