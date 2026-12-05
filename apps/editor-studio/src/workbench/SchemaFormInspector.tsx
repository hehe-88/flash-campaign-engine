import {
  type ComponentNode,
  type MaterialFieldSpec,
  materialRegistry,
} from '@flash/schema-protocol';
import React from 'react';

export interface ProviderOptionItem {
  id: string;
  label: string;
  subtitle: string;
  statusTag?: {
    text: string;
    tone: 'ok' | 'warn' | 'danger';
  };
  raw: Record<string, unknown>;
}

export type OptionsByProviderMap = Record<
  string,
  {
    title: string;
    items: ProviderOptionItem[];
  }
>;

export interface SchemaFormInspectorProps {
  node: ComponentNode;
  optionsByProvider: OptionsByProviderMap;
  onUpdateProps: (partialProps: Record<string, unknown>) => void;
  onMutateLiveProduct?: (skuId: string, patch: { priceCents?: number; stock?: number }) => void;
}

/**
 * 微内核通用元数据驱动属性面板（Zero Component Hardcoding）：
 * 直接读取 `materialRegistry.get(node.type).fields` 动态生成文本、数值、分段枚举、色板、时间戳及外部数据源引用选择器。
 * 新增任意业务物料插件时，无需修改本组件一行代码即可自动获得完整配置面板。
 */
export function SchemaFormInspector({
  node,
  optionsByProvider,
  onUpdateProps,
  onMutateLiveProduct,
}: SchemaFormInspectorProps) {
  const manifest = materialRegistry.get(node.type);
  if (!manifest) {
    return (
      <div style={{ fontSize: '12px', color: '#dc2626' }}>
        未知组件 {node.type}
      </div>
    );
  }

  const propsRecord = node.props as Record<string, unknown>;

  const renderFieldControl = (field: MaterialFieldSpec) => {
    const val = propsRecord[field.key];

    switch (field.kind) {
      case 'text':
        return (
          <input
            type="text"
            placeholder={field.placeholder}
            value={typeof val === 'string' ? val : ''}
            onChange={(e) => {
              const nextVal = e.target.value;
              onUpdateProps({
                [field.key]: field.optional && nextVal === '' ? undefined : nextVal,
              });
            }}
            style={inputStyle}
          />
        );

      case 'number':
        return (
          <input
            type="number"
            min={field.min}
            max={field.max}
            step={field.step ?? 1}
            value={typeof val === 'number' ? val : ''}
            onChange={(e) => {
              const num = Number(e.target.value);
              if (Number.isFinite(num) && (field.min === undefined || num >= field.min)) {
                onUpdateProps({ [field.key]: num });
              }
            }}
            style={inputStyle}
          />
        );

      case 'color':
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {(field.presets ?? ['#e02e24', '#2563eb', '#7c3aed', '#0f172a']).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onUpdateProps({ [field.key]: preset })}
                style={{
                  width: '26px',
                  height: '26px',
                  borderRadius: '6px',
                  backgroundColor: preset,
                  border: val === preset ? '2px solid #2563eb' : '1px solid #cbd5e1',
                  cursor: 'pointer',
                }}
              />
            ))}
            <input
              type="text"
              value={typeof val === 'string' ? val : ''}
              onChange={(e) => onUpdateProps({ [field.key]: e.target.value })}
              style={{ ...inputStyle, width: '96px', padding: '4px 7px' }}
            />
          </div>
        );

      case 'segmented':
        return (
          <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
            {field.options.map((opt) => {
              const active = val === opt.value;
              return (
                <button
                  key={String(opt.value)}
                  type="button"
                  onClick={() => onUpdateProps({ [field.key]: opt.value })}
                  style={{
                    flex: 1,
                    minWidth: '72px',
                    padding: '6px 8px',
                    borderRadius: '6px',
                    border: active ? '2px solid #2563eb' : '1px solid #cbd5e1',
                    backgroundColor: active ? '#eff6ff' : '#ffffff',
                    color: active ? '#1d4ed8' : '#334155',
                    fontSize: '12px',
                    fontWeight: active ? 700 : 500,
                    cursor: 'pointer',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        );

      case 'timestamp':
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ display: 'flex', gap: '6px' }}>
              {(field.presetHours ?? [2, 6, 12, 24]).map((hrs) => (
                <button
                  key={hrs}
                  type="button"
                  onClick={() => onUpdateProps({ [field.key]: Date.now() + hrs * 3600_000 })}
                  style={chipBtnStyle}
                >
                  +{hrs}h
                </button>
              ))}
            </div>
            <div style={{ fontSize: '11px', color: '#64748b' }}>
              目标时刻：{typeof val === 'number' ? new Date(val).toLocaleString() : '--'}
            </div>
          </div>
        );

      case 'image':
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <input
              type="text"
              placeholder={field.placeholder ?? 'https://...'}
              value={typeof val === 'string' ? val : ''}
              onChange={(e) => onUpdateProps({ [field.key]: e.target.value })}
              style={inputStyle}
            />
            {typeof val === 'string' && /^(?:https?:\/\/|data:image\/)/i.test(val) && (
              <img
                src={val}
                alt={field.label}
                style={{
                  width: '100%',
                  maxHeight: '110px',
                  objectFit: 'cover',
                  borderRadius: '6px',
                  border: '1px solid #e2e8f0',
                }}
              />
            )}
          </div>
        );

      case 'boolean':
        return (
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              fontSize: '12px',
              color: '#334155',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={Boolean(val)}
              onChange={(e) => onUpdateProps({ [field.key]: e.target.checked })}
            />
            <span>{Boolean(val) ? '已开启' : '未开启'}</span>
          </label>
        );

      case 'string-list': {
        const items = Array.isArray(val) ? (val as string[]) : [];
        return (
          <textarea
            rows={Math.min(6, Math.max(3, items.length + 1))}
            placeholder={field.placeholder ?? '每行输入一项'}
            value={items.join('\n')}
            onChange={(e) =>
              onUpdateProps({
                [field.key]: e.target.value
                  .split('\n')
                  .map((line) => line.trim())
                  .filter(Boolean),
              })
            }
            style={{ ...inputStyle, fontFamily: 'inherit', resize: 'vertical' }}
          />
        );
      }

      case 'tabs-list': {
        const tabs = Array.isArray(val)
          ? (val as Array<{ id: string; label: string }>)
          : [];
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {tabs.map((tab, idx) => (
              <div key={tab.id} style={{ display: 'flex', gap: '6px' }}>
                <input
                  type="text"
                  value={tab.label}
                  onChange={(e) => {
                    const next = tabs.map((t, i) =>
                      i === idx ? { ...t, label: e.target.value } : t,
                    );
                    onUpdateProps({ [field.key]: next });
                  }}
                  style={{ ...inputStyle, flex: 1 }}
                />
                {tabs.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = tabs.filter((_, i) => i !== idx);
                      onUpdateProps({ [field.key]: next, defaultActiveIndex: 0 });
                    }}
                    style={{ ...chipBtnStyle, color: '#dc2626' }}
                  >
                    删
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              onClick={() => {
                const next = [
                  ...tabs,
                  {
                    id: `tab_${Date.now().toString(36).slice(-3)}`,
                    label: `新专场 ${tabs.length + 1}`,
                  },
                ];
                onUpdateProps({ [field.key]: next });
              }}
              style={{ ...chipBtnStyle, width: '100%', padding: '6px' }}
            >
              + 新增分栏标签
            </button>
          </div>
        );
      }

      case 'resource-ref': {
        const providerMeta = optionsByProvider[field.provider];
        const items = providerMeta?.items ?? [];

        if (!field.multiple) {
          return (
            <select
              value={typeof val === 'string' ? val : ''}
              onChange={(e) => onUpdateProps({ [field.key]: e.target.value })}
              style={inputStyle}
            >
              {items.length === 0 && <option value={String(val ?? '')}>{String(val ?? '暂无数据源选项')}</option>}
              {items.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label} ({opt.subtitle}
                  {opt.statusTag ? ` · ${opt.statusTag.text}` : ''})
                </option>
              ))}
            </select>
          );
        }

        const selectedIds = Array.isArray(val) ? (val as string[]) : [];
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {items.map((opt) => {
              const checked = selectedIds.includes(opt.id);
              const rawStock = Number(opt.raw.stock ?? 0);
              const rawPrice = Number(opt.raw.priceCents ?? 0);

              return (
                <div
                  key={opt.id}
                  style={{
                    padding: '8px',
                    borderRadius: '8px',
                    border: checked ? '1px solid #93c5fd' : '1px solid #e2e8f0',
                    backgroundColor: checked ? '#f8fafc' : '#ffffff',
                  }}
                >
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      cursor: 'pointer',
                      fontWeight: 600,
                      fontSize: '12px',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...selectedIds, opt.id]
                          : selectedIds.filter((id) => id !== opt.id);
                        if (next.length === 0) return;
                        onUpdateProps({ [field.key]: next });
                      }}
                    />
                    <span>{opt.label}</span>
                  </label>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginTop: '5px',
                      fontSize: '11px',
                      color: '#64748b',
                    }}
                  >
                    <span>
                      {opt.subtitle}
                      {opt.statusTag && (
                        <strong
                          style={{
                            marginLeft: '6px',
                            color:
                              opt.statusTag.tone === 'danger'
                                ? '#dc2626'
                                : opt.statusTag.tone === 'warn'
                                  ? '#d97706'
                                  : '#16a34a',
                          }}
                        >
                          {opt.statusTag.text}
                        </strong>
                      )}
                    </span>

                    {field.provider === 'product' && onMutateLiveProduct && (
                      <div style={{ display: 'flex', gap: '4px' }}>
                        <button
                          type="button"
                          onClick={() =>
                            onMutateLiveProduct(opt.id, { stock: rawStock > 0 ? 0 : 50 })
                          }
                          style={chipBtnStyle}
                        >
                          {rawStock > 0 ? '设售罄' : '补货'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onMutateLiveProduct(opt.id, {
                              priceCents: Math.max(1900, rawPrice - 2000),
                            })
                          }
                          style={chipBtnStyle}
                        >
                          -¥20
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        );
      }
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {manifest.fields.map((field) => (
        <div key={field.key}>
          <label
            style={{
              display: 'block',
              fontSize: '11px',
              fontWeight: 700,
              color: '#475569',
              marginBottom: '5px',
            }}
          >
            {field.label}
            {field.kind === 'resource-ref' && (
              <span style={{ color: '#2563eb', fontWeight: 600, marginLeft: '4px' }}>
                [$ref:{field.provider}]
              </span>
            )}
          </label>
          {renderFieldControl(field)}
          {field.aiDescription && (
            <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px', lineHeight: 1.4 }}>
              {field.aiDescription}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '7px 9px',
  borderRadius: '6px',
  border: '1px solid #cbd5e1',
  fontSize: '12px',
  boxSizing: 'border-box',
};

const chipBtnStyle: React.CSSProperties = {
  border: '1px solid #cbd5e1',
  borderRadius: '6px',
  padding: '3px 7px',
  fontSize: '11px',
  backgroundColor: '#f8fafc',
  color: '#334155',
  cursor: 'pointer',
};
