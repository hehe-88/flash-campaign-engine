import { z } from 'zod';

/**
 * 编辑器通用属性面板（SchemaFormInspector）与 AI 契约内省共用的字段描述符：
 * 单源声明字段的 UI 控件形态及关联的外部 ResourceProvider，彻底消灭手写属性表单与防线 if-else。
 */
export type MaterialFieldSpec =
  | {
      key: string;
      label: string;
      kind: 'text';
      placeholder?: string;
      optional?: boolean;
      aiDescription?: string;
    }
  | {
      key: string;
      label: string;
      kind: 'number';
      min?: number;
      max?: number;
      step?: number;
      optional?: boolean;
      aiDescription?: string;
    }
  | {
      key: string;
      label: string;
      kind: 'color';
      presets?: string[];
      optional?: boolean;
      aiDescription?: string;
    }
  | {
      key: string;
      label: string;
      kind: 'segmented';
      options: Array<{ label: string; value: string | number }>;
      aiDescription?: string;
    }
  | {
      key: string;
      label: string;
      kind: 'timestamp';
      presetHours?: number[];
      aiDescription?: string;
    }
  | {
      key: string;
      label: string;
      kind: 'tabs-list';
      aiDescription?: string;
    }
  | {
      key: string;
      label: string;
      kind: 'image';
      placeholder?: string;
      aiDescription?: string;
    }
  | {
      key: string;
      label: string;
      kind: 'boolean';
      aiDescription?: string;
    }
  | {
      key: string;
      label: string;
      kind: 'string-list';
      placeholder?: string;
      aiDescription?: string;
    }
  | {
      key: string;
      label: string;
      kind: 'resource-ref';
      /** 关联的后端通用数据源名称，如 'product' | 'coupon' | 'points_task' */
      provider: string;
      /** true 表示绑定 ID 数组（如 skuIds: string[]），false 表示绑定单个 ID（如 couponId: string） */
      multiple: boolean;
      aiDescription?: string;
    };

/**
 * 组件自声明的多态预览场景（如主态/客态、未签到/已连签、待开抢/已售罄）
 * 平台底座无需知晓任何具体业务玩法，仅在选中该组件时动态渲染其声明的状态切换胶囊。
 */
export interface MaterialPreviewVariant<TProps = Record<string, unknown>> {
  id: string;
  label: string;
  mockProps?: Partial<TProps>;
  /** 注入给通用 resources[provider][resourceId] 的预览态模拟业务数据 */
  mockResources?: Record<string, Record<string, unknown>>;
}

export type MaterialLayer = 'flow' | 'overlay';

export interface MaterialManifest<
  TType extends string = string,
  TPropsSchema extends z.ZodTypeAny = z.ZodTypeAny,
> {
  type: TType;
  title: string;
  category: 'container' | 'marketing' | 'merchandise' | 'interactive';
  layer: MaterialLayer;
  isContainer: boolean;
  /** 供运行时编排 Agent 理解何时选用该物料及配置注意事项的语义摘要 */
  aiHint: string;
  propsSchema: TPropsSchema;
  defaultProps: () => z.infer<TPropsSchema>;
  fields: MaterialFieldSpec[];
  previewVariants?: MaterialPreviewVariant<z.infer<TPropsSchema>>[];
}

export interface AgentMaterialSchemaDoc {
  type: string;
  title: string;
  category: string;
  layer: MaterialLayer;
  isContainer: boolean;
  aiHint: string;
  propsFields: Array<{
    key: string;
    kind: MaterialFieldSpec['kind'];
    required: boolean;
    description: string;
    refProvider?: string;
    multiple?: boolean;
    allowedValues?: Array<string | number>;
  }>;
}

class MaterialRegistryStore {
  private readonly manifests = new Map<string, MaterialManifest>();

  public register<TType extends string, TPropsSchema extends z.ZodTypeAny>(
    manifest: MaterialManifest<TType, TPropsSchema>,
  ): MaterialManifest<TType, TPropsSchema> {
    this.manifests.set(manifest.type, manifest as unknown as MaterialManifest);
    return manifest;
  }

  public get(type: string): MaterialManifest | undefined {
    return this.manifests.get(type);
  }

  public getAll(): MaterialManifest[] {
    return Array.from(this.manifests.values());
  }

  public has(type: string): boolean {
    return this.manifests.has(type);
  }

  public isContainer(type: string): boolean {
    return Boolean(this.manifests.get(type)?.isContainer);
  }

  public isOverlay(type: string): boolean {
    return this.manifests.get(type)?.layer === 'overlay';
  }

  /**
   * 获取指定物料声明的所有外部数据源引用字段（供防线做通用外键核验、SSR 做按需批量水合）
   */
  public getResourceRefFields(
    type: string,
  ): Array<Extract<MaterialFieldSpec, { kind: 'resource-ref' }>> {
    const manifest = this.manifests.get(type);
    if (!manifest) return [];
    return manifest.fields.filter(
      (f): f is Extract<MaterialFieldSpec, { kind: 'resource-ref' }> => f.kind === 'resource-ref',
    );
  }

  /**
   * 动态内省全部已注册物料，导出供 Agent 消费的结构化契约字典（新增物料插件时 Agent 零代码改动自动感知）
   */
  public exportCatalogForAgent(): AgentMaterialSchemaDoc[] {
    return this.getAll()
      .filter((m) => m.type !== 'PageRoot')
      .map((m) => ({
        type: m.type,
        title: m.title,
        category: m.category,
        layer: m.layer,
        isContainer: m.isContainer,
        aiHint: m.aiHint,
        propsFields: m.fields.map((f) => ({
          key: f.key,
          kind: f.kind,
          required: !('optional' in f && f.optional),
          description: f.aiDescription ?? f.label,
          ...(f.kind === 'resource-ref'
            ? { refProvider: f.provider, multiple: f.multiple }
            : {}),
          ...(f.kind === 'segmented'
            ? { allowedValues: f.options.map((o) => o.value) }
            : {}),
        })),
      }));
  }
}

export const materialRegistry = new MaterialRegistryStore();

export function defineMaterial<TType extends string, TPropsSchema extends z.ZodTypeAny>(
  manifest: MaterialManifest<TType, TPropsSchema>,
): MaterialManifest<TType, TPropsSchema> {
  return materialRegistry.register(manifest);
}
