import React from 'react';
import {
  defineMaterial,
  designContractSchema,
  designDraftType,
  designType,
  z,
  type ComponentTask,
  type DesignContract,
  type designStackProps,
  type designTextProps,
  type designImageProps,
} from '@flash/schema-protocol';
import type { MaterialRendererFn } from '../PageRenderer.js';
import * as releases from './published/index.js';

export interface DesignRelease {
  manifest: DesignContract;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  render: (props: Record<string, any>) => React.ReactElement;
}

const contracts = new Map<string, DesignContract>();
const draftContracts = new Map<string, DesignContract>();

export function getDesignContracts(): DesignContract[] {
  return [...contracts.values()];
}

export function getDesignDrafts(): DesignContract[] {
  return [...draftContracts.values()];
}

export function clearDesignDrafts(): void {
  draftContracts.clear();
}

function schemaForFieldType(fieldType: DesignContract['fields'][number]['type']) {
  switch (fieldType) {
    case 'number':
      return z.number();
    case 'boolean':
      return z.boolean();
    case 'list':
      return z.array(z.string());
    case 'image':
    case 'text':
    default:
      return z.string();
  }
}

function inspectorSpecForField(f: DesignContract['fields'][number]) {
  const desc = f.helpText ? { aiDescription: f.helpText } : {};
  switch (f.type) {
    case 'number':
      return { key: f.key, label: f.label, kind: 'number' as const, ...desc };
    case 'boolean':
      return { key: f.key, label: f.label, kind: 'boolean' as const, ...desc };
    case 'image':
      return { key: f.key, label: f.label, kind: 'image' as const, ...desc };
    case 'list':
      return { key: f.key, label: f.label, kind: 'string-list' as const, ...desc };
    case 'text':
    default:
      return { key: f.key, label: f.label, kind: 'text' as const, ...desc };
  }
}

function registerDesignContractMaterial(
  raw: DesignRelease,
  type: string,
  titleSuffix: string,
  register: (type: string, fn: MaterialRendererFn) => void,
): DesignContract {
  const c = designContractSchema.parse(raw.manifest);
  const sample = Object.fromEntries(c.fields.map((f) => [f.key, f.sample]));
  defineMaterial({
    type,
    title: c.title + titleSuffix,
    category: 'interactive',
    layer: 'flow',
    isContainer: false,
    aiHint: c.purpose,
    propsSchema: z
      .object(Object.fromEntries(c.fields.map((f) => [f.key, schemaForFieldType(f.type)])))
      .strict(),
    defaultProps: () => ({ ...sample }),
    fields: c.fields.map(inspectorSpecForField),
  });
  register(type, ({ effectiveProps }) => raw.render(effectiveProps));
  return c;
}

export function installDesignRelease(
  raw: DesignRelease,
  register: (type: string, fn: MaterialRendererFn) => void,
) {
  const c = designContractSchema.parse(raw.manifest);
  const type = designType(c);
  registerDesignContractMaterial(raw, type, '', register);
  contracts.set(type, c);
}

export function installDesignDraft(
  raw: DesignRelease,
  register: (type: string, fn: MaterialRendererFn) => void,
  draftTag?: string,
) {
  const c = designContractSchema.parse(raw.manifest);
  const type = draftTag ? `design.${c.key}@${draftTag}` : designDraftType(c);
  const suffix = draftTag && draftTag !== 'dev' ? ` (远程草稿 ${draftTag})` : ' (本地草稿)';
  registerDesignContractMaterial(raw, type, suffix, register);
  draftContracts.set(type, c);
}

export function registerDesignRenderers(register: (type: string, fn: MaterialRendererFn) => void) {
  register('DesignStack', ({ effectiveProps, childElements }) => {
    const p = effectiveProps as z.infer<typeof designStackProps>;
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: p.direction,
          gap: p.gap,
          background: p.fill,
          ...(p.backgroundImage
            ? {
                backgroundImage: `url(${p.backgroundImage})`,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
              }
            : {}),
          padding: `${p.top}px ${p.right}px ${p.bottom}px ${p.left}px`,
          borderRadius: p.radius,
          borderTop: p.borderTopColor ? `1px solid ${p.borderTopColor}` : undefined,
          justifyContent: p.justify,
          alignItems: p.align,
          width: p.width,
          minHeight: p.minHeight,
          overflow: p.radius || p.backgroundImage ? 'hidden' : undefined,
          minWidth: 0,
        }}
      >
        {childElements}
      </div>
    );
  });
  register('DesignText', ({ effectiveProps }) => {
    const p = effectiveProps as z.infer<typeof designTextProps>;
    return (
      <div
        style={{
          fontSize: p.size,
          fontWeight: p.weight,
          color: p.color,
          lineHeight: 1.35,
          minWidth: 0,
          whiteSpace: p.nowrap ? 'nowrap' : 'pre-wrap',
          overflowWrap: p.nowrap ? 'normal' : 'anywhere',
        }}
      >
        {p.text}
      </div>
    );
  });
  register('DesignImage', ({ effectiveProps }) => {
    const p = effectiveProps as z.infer<typeof designImageProps>;
    const fixedSmall = Boolean(p.width && p.height && p.width <= 160);
    return (
      <img
        src={p.src}
        alt={p.alt}
        style={{
          width: fixedSmall ? p.width : '100%',
          height: fixedSmall ? p.height : undefined,
          aspectRatio: fixedSmall ? undefined : String(p.ratio),
          borderRadius: p.radius,
          objectFit: p.fit ?? 'contain',
          flexShrink: fixedSmall ? 0 : undefined,
          display: 'block',
        }}
      />
    );
  });
  register('DesignGap', ({ effectiveProps }) => (
    <div style={{ border: '1px dashed #aa7950', padding: 16, color: '#80552e' }}>
      {(effectiveProps.task as ComponentTask).name} · 待开发
    </div>
  ));
  for (const release of Object.values(releases))
    installDesignRelease(release as DesignRelease, register);
}
