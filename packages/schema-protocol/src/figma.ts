import { z } from 'zod';
import { designFrameSchema, designStackProps, type DesignFrame, type DesignLayer } from './design.js';

const rgb = z.object({ r: z.number(), g: z.number(), b: z.number(), a: z.number().nullish() });
const paint = z.object({
  type: z.string(),
  visible: z.boolean().nullish(),
  color: rgb.nullish(),
  opacity: z.number().nullish(),
  imgBase64: z.string().nullish(),
});
const vectorPath = z.object({
  data: z.string(),
  windingRule: z.string().nullish(),
});
const mixedNumber = z.union([z.number(), z.string()]).nullish();
const rawLayer = z.object({
  id: z.string().min(1),
  name: z.string().nullish(),
  type: z.string(),
  visible: z.boolean().nullish(),
  characters: z.string().nullish(),
  componentId: z.string().nullish(),
  children: z.array(z.unknown()).nullish(),
  fills: z.union([z.array(paint), z.string()]).nullish(),
  strokes: z.union([z.array(paint), z.string()]).nullish(),
  strokeWeight: mixedNumber,
  strokeTopWeight: mixedNumber,
  strokeCap: z.string().nullish(),
  strokeJoin: z.string().nullish(),
  vectorPaths: z.array(vectorPath).nullish(),
  fillGeometry: z.array(vectorPath).nullish(),
  style: z.object({ fontSize: z.number().nullish(), fontWeight: z.number().nullish() }).nullish(),
  fontSize: mixedNumber,
  fontWeight: mixedNumber,
  fontName: z
    .union([
      z.object({
        family: z.string().nullish(),
        style: z.string().nullish(),
        variationSettings: z.record(z.number()).nullish(),
      }),
      z.string(),
    ])
    .nullish(),
  componentProperties: z.record(z.object({ value: z.unknown().optional() }).passthrough()).nullish(),
  layoutMode: z.string().nullish(),
  itemSpacing: z.number().nullish(),
  cornerRadius: mixedNumber,
  paddingTop: z.number().nullish(),
  paddingRight: z.number().nullish(),
  paddingBottom: z.number().nullish(),
  paddingLeft: z.number().nullish(),
  x: z.number().nullish(),
  y: z.number().nullish(),
  width: z.number().nullish(),
  height: z.number().nullish(),
  absoluteBoundingBox: z.object({ width: z.number(), height: z.number() }).nullish(),
});
type RawLayer = z.infer<typeof rawLayer>;
type Paint = z.infer<typeof paint>;

const asNumber = (v: number | string | null | undefined): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const asPaints = (v: Paint[] | string | null | undefined): Paint[] =>
  Array.isArray(v) ? v : [];

const clamp = (value: number | null | undefined, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;

const envelope = z.object({
  document: z.record(z.unknown()),
  components: z.record(z.object({ key: z.string().optional() })).optional(),
});
const rasterKinds = new Set([
  'VECTOR',
  'RECTANGLE',
  'ELLIPSE',
  'LINE',
  'STAR',
  'BOOLEAN_OPERATION',
  'POLYGON',
]);
const SAFE_SVG_PATH = /^[\d\s.,eE+\-MmLlHhVvCcSsQqTtAaZz]+$/;

function paintToHex(p: Paint | undefined): string | undefined {
  const rgba = p?.color;
  if (!rgba) return undefined;
  return (
    '#' +
    [rgba.r, rgba.g, rgba.b, (rgba.a ?? 1) * (p?.opacity ?? 1)]
      .map((x) =>
        Math.round(Math.max(0, Math.min(1, x)) * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

function firstSolidHex(paints: Paint[] | null | undefined): string | undefined {
  const visible = paints?.filter((f) => f.visible !== false && f.color) ?? [];
  return paintToHex(visible[0]);
}

function inlineBase64Image(paints: Paint[] | null | undefined): string | undefined {
  const img = paints?.find((f) => f.visible !== false && f.type === 'IMAGE' && f.imgBase64);
  const raw = img?.imgBase64?.trim();
  if (!raw) return undefined;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(raw)) return raw;
  const cleaned = raw.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(cleaned)) return undefined;
  const mime = cleaned.startsWith('/9j/')
    ? 'image/jpeg'
    : cleaned.startsWith('UklGR')
      ? 'image/webp'
      : cleaned.startsWith('R0lGOD')
        ? 'image/gif'
        : 'image/png';
  return `data:${mime};base64,${cleaned}`;
}

function weightFromFontStyle(style: string | null | undefined): number | undefined {
  if (!style) return undefined;
  const s = style.toLowerCase();
  if (s.includes('black') || s.includes('heavy')) return 900;
  if (s.includes('extra bold') || s.includes('extrabold') || s.includes('ultrabold')) return 800;
  if (s.includes('semi bold') || s.includes('semibold') || s.includes('demibold')) return 600;
  if (s.includes('bold')) return 700;
  if (s.includes('medium')) return 500;
  if (s.includes('extra light') || s.includes('extralight') || s.includes('ultralight')) return 200;
  if (s.includes('light')) return 300;
  if (s.includes('thin') || s.includes('hairline')) return 100;
  if (s.includes('regular') || s.includes('normal')) return 400;
  return undefined;
}

function boxSize(n: RawLayer): { width: number; height: number } | undefined {
  if (typeof n.width === 'number' && typeof n.height === 'number' && n.width > 0 && n.height > 0)
    return { width: n.width, height: n.height };
  if (n.absoluteBoundingBox && n.absoluteBoundingBox.width > 0 && n.absoluteBoundingBox.height > 0)
    return { width: n.absoluteBoundingBox.width, height: n.absoluteBoundingBox.height };
  return undefined;
}

function isVectorTree(node: RawLayer): boolean {
  if (node.visible === false) return true;
  if (node.type === 'VECTOR') return true;
  if (!['FRAME', 'GROUP'].includes(node.type)) return false;
  const children = (node.children ?? [])
    .map((c) => rawLayer.safeParse(c))
    .filter((r): r is { success: true; data: RawLayer } => r.success && r.data.visible !== false)
    .map((r) => r.data);
  if (!children.length) return false;
  return children.every(isVectorTree);
}

function vectorPathElements(node: RawLayer, offsetX: number, offsetY: number): string[] {
  if (node.visible === false) return [];
  const ox = offsetX + (typeof node.x === 'number' ? node.x : 0);
  const oy = offsetY + (typeof node.y === 'number' ? node.y : 0);
  if (node.type !== 'VECTOR') {
    const out: string[] = [];
    for (const c of node.children ?? []) {
      const parsed = rawLayer.safeParse(c);
      if (parsed.success) out.push(...vectorPathElements(parsed.data, ox, oy));
    }
    return out;
  }
  const fillHex = firstSolidHex(asPaints(node.fills)) ?? 'none';
  const strokeHex = firstSolidHex(asPaints(node.strokes)) ?? 'none';
  const paths = node.vectorPaths?.length ? node.vectorPaths : (node.fillGeometry ?? []);
  if (!paths.length || (fillHex === 'none' && strokeHex === 'none')) return [];
  const swNum = asNumber(node.strokeWeight);
  const sw = swNum && swNum > 0 ? swNum : 1;
  const cap =
    node.strokeCap === 'ROUND' ? 'round' : node.strokeCap === 'SQUARE' ? 'square' : 'butt';
  const join =
    node.strokeJoin === 'ROUND' ? 'round' : node.strokeJoin === 'BEVEL' ? 'bevel' : 'miter';
  const transform =
    ox !== 0 || oy !== 0 ? ` transform="translate(${ox.toFixed(2)} ${oy.toFixed(2)})"` : '';
  const els: string[] = [];
  for (const p of paths) {
    if (!SAFE_SVG_PATH.test(p.data)) continue;
    const rule = p.windingRule === 'EVENODD' ? ' fill-rule="evenodd"' : '';
    const strokeAttrs =
      strokeHex !== 'none'
        ? ` stroke="${strokeHex}" stroke-width="${sw.toFixed(2)}" stroke-linecap="${cap}" stroke-linejoin="${join}"`
        : '';
    els.push(`<path d="${p.data}" fill="${fillHex}"${rule}${strokeAttrs}${transform}/>`);
  }
  return els;
}

function synthesizeVectorSvg(node: RawLayer, isCompositeFrame: boolean): string | undefined {
  const size = boxSize(node);
  const w = size?.width ?? Math.max(1, node.width ?? 16);
  const h = size?.height ?? Math.max(1, node.height ?? 16);
  const els = isCompositeFrame
    ? (node.children ?? []).flatMap((c) => {
        const parsed = rawLayer.safeParse(c);
        return parsed.success ? vectorPathElements(parsed.data, 0, 0) : [];
      })
    : vectorPathElements({ ...node, x: 0, y: 0 }, 0, 0);
  if (!els.length) return undefined;
  const pad = 1;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-pad} ${-pad} ${(w + pad * 2).toFixed(2)} ${(h + pad * 2).toFixed(2)}" width="${Math.ceil(w)}" height="${Math.ceil(h)}">${els.join('')}</svg>`;
  return 'data:image/svg+xml;base64,' + btoa(svg);
}

interface ChildLayoutHints {
  alignSelf?: 'stretch' | 'flex-start' | 'center' | 'flex-end';
  grow?: number;
}

interface InferredLayout {
  direction: 'row' | 'column';
  gap: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
  justify?: 'flex-start' | 'center' | 'flex-end' | 'space-between' | 'space-around';
  align?: 'stretch' | 'flex-start' | 'center' | 'flex-end';
  childHints: Map<string, ChildLayoutHints>;
}

function inferLayoutFromGeometry(parent: RawLayer, visibleChildren: RawLayer[]): InferredLayout | null {
  const pw = parent.width;
  const ph = parent.height;
  if (typeof pw !== 'number' || typeof ph !== 'number' || pw <= 0 || ph <= 0) return null;
  const boxes = visibleChildren.filter(
    (c) =>
      typeof c.x === 'number' &&
      typeof c.y === 'number' &&
      typeof c.width === 'number' &&
      typeof c.height === 'number',
  );
  if (!boxes.length) return null;

  const minX = Math.min(...boxes.map((c) => c.x!));
  const minY = Math.min(...boxes.map((c) => c.y!));
  const maxX = Math.max(...boxes.map((c) => c.x! + c.width!));
  const maxY = Math.max(...boxes.map((c) => c.y! + c.height!));
  const top = Math.round(clamp(minY, 0, 4000, 0));
  const left = Math.round(clamp(minX, 0, 4000, 0));
  let right = Math.round(clamp(pw - maxX, 0, 4000, 0));
  let bottom = Math.round(clamp(ph - maxY, 0, 4000, 0));

  const childHints = new Map<string, ChildLayoutHints>();
  if (boxes.length === 1) {
    const only = boxes[0]!;
    const centeredX = Math.abs(only.x! - (pw - (only.x! + only.width!))) <= 6 && only.width! < pw - 4;
    const centeredY = Math.abs(only.y! - (ph - (only.y! + only.height!))) <= 6 && only.height! < ph - 4;
    if (!centeredX && left <= 8 && right > left + 32) right = 0;
    if (!centeredY && top <= 8 && bottom > top + 32) bottom = 0;
    return {
      direction: 'column',
      gap: 0,
      top,
      right,
      bottom,
      left,
      justify: centeredY ? 'center' : undefined,
      align: centeredX ? 'center' : undefined,
      childHints,
    };
  }

  // Decide row vs column by comparing horizontal vs vertical non-overlap.
  const byX = [...boxes].sort((a, b) => a.x! - b.x!);
  const byY = [...boxes].sort((a, b) => a.y! - b.y!);
  let rowPairs = 0;
  let colPairs = 0;
  for (let i = 0; i < byX.length - 1; i++) {
    const a = byX[i]!;
    const b = byX[i + 1]!;
    if (b.x! >= a.x! + a.width! - 2) rowPairs++;
  }
  for (let i = 0; i < byY.length - 1; i++) {
    const a = byY[i]!;
    const b = byY[i + 1]!;
    if (b.y! >= a.y! + a.height! - 2) colPairs++;
  }
  const direction: 'row' | 'column' = rowPairs > colPairs ? 'row' : 'column';

  const ordered = direction === 'row' ? byX : byY;
  const gaps: number[] = [];
  for (let i = 0; i < ordered.length - 1; i++) {
    const a = ordered[i]!;
    const b = ordered[i + 1]!;
    const g = direction === 'row' ? b.x! - (a.x! + a.width!) : b.y! - (a.y! + a.height!);
    gaps.push(Math.max(0, Math.round(g)));
  }

  let justify: InferredLayout['justify'];
  let gap = gaps.length ? Math.round(gaps.reduce((s, v) => s + v, 0) / gaps.length) : 0;

  if (direction === 'row') {
    // Avoid converting trailing empty space in a left-aligned row into huge paddingRight.
    if (left <= 8 && right > left + 32) right = 0;
    const innerW = Math.max(1, pw - left - right);
    const totalChildW = ordered.reduce((s, c) => s + c.width!, 0);
    const allEqualWidth =
      ordered.length >= 3 &&
      ordered.every((c) => Math.abs(c.width! - ordered[0]!.width!) <= 2) &&
      Math.abs(totalChildW - innerW) <= 6;
    if (allEqualWidth) {
      gap = 0;
      for (const c of ordered) childHints.set(c.id, { grow: 1 });
    } else if (ordered.length === 2 && gaps[0]! > 40) {
      justify = 'space-between';
      gap = 8;
    } else if (ordered.length >= 2) {
      // If one child fills the majority of the row, let it flex-grow instead of overflowing.
      const wide = ordered.find((c) => c.width! / innerW >= 0.5 && c.width! < innerW - 24);
      if (wide && Math.abs(maxX - (pw - left)) <= 10) {
        childHints.set(wide.id, { grow: 1 });
        gap = Math.min(gap, 24);
      }
    }
    const avgCenterY = ordered.reduce((s, c) => s + (c.y! + c.height! / 2), 0) / ordered.length;
    const allVertCentered = ordered.every(
      (c) => Math.abs(c.y! + c.height! / 2 - avgCenterY) <= 4,
    );
    const align: InferredLayout['align'] = allVertCentered ? 'center' : 'flex-start';
    return { direction, gap: clamp(gap, 0, 4000, 0), top, right, bottom, left, justify, align, childHints };
  }

  // Column layout
  if (top <= 8 && bottom > top + 40) bottom = 0;
  if (ordered.length === 2 && gaps[0]! > 48 && ph <= 260) {
    justify = 'space-between';
    gap = 8;
  }
  const allCenteredInParent = ordered.every(
    (c) => c.width! < pw * 0.75 && Math.abs(c.x! + c.width! / 2 - pw / 2) <= 4,
  );
  if (allCenteredInParent) {
    return {
      direction,
      gap: clamp(gap, 0, 4000, 0),
      top,
      right: 0,
      bottom,
      left: 0,
      justify,
      align: 'center',
      childHints,
    };
  }
  const innerW = Math.max(1, pw - left - right);
  const align: InferredLayout['align'] = 'stretch';
  {
    for (const c of ordered) {
      if (c.width! < innerW * 0.75) {
        const distLeft = c.x! - left;
        const distRight = pw - right - (c.x! + c.width!);
        if (Math.abs(distLeft - distRight) <= 6) {
          childHints.set(c.id, { alignSelf: 'center' });
        } else if (distRight <= 6 && distLeft > 20) {
          childHints.set(c.id, { alignSelf: 'flex-end' });
        } else if (distLeft <= 6 && distRight > 20) {
          childHints.set(c.id, { alignSelf: 'flex-start' });
        }
      }
    }
  }
  return { direction, gap: clamp(gap, 0, 4000, 0), top, right, bottom, left, justify, align, childHints };
}

export function readFigmaFrame(
  fileKey: string,
  entry: unknown,
  images: Record<string, string> = {},
): DesignFrame {
  const wrapped = envelope.safeParse(entry);
  const document = wrapped.success ? wrapped.data.document : entry;
  const components = wrapped.success ? wrapped.data.components : undefined;

  const layers: DesignLayer[] = [];
  const seen = new Set<string>();
  function visit(raw: unknown, depth: number, hint?: ChildLayoutHints): string | undefined {
    if (depth > 30 || layers.length >= 1500)
      throw new Error('请选择较小的 Frame（最多 1500 层，嵌套 30 层）');
    const n = rawLayer.parse(raw);
    if (n.visible === false) return;
    if (seen.has(n.id)) throw new Error('设计文件包含重复节点');
    seen.add(n.id);
    const layer: DesignLayer = { id: n.id, name: n.name || n.type, kind: 'unknown', children: [] };
    layers.push(layer);

    const visibleFills = asPaints(n.fills).filter((f) => f.visible !== false);
    const hex = firstSolidHex(visibleFills);
    const inlineImg = inlineBase64Image(visibleFills);
    const hasImageFill = visibleFills.some((f) => f.type === 'IMAGE');
    const size = boxSize(n);
    const radiusVal = clamp(asNumber(n.cornerRadius), 0, 4000, 0);

    // Collapse nested small/fill-less all-vector icon frames that carry local SVG paths into a single crisp SVG image.
    const candidateIconFrame =
      depth > 0 &&
      ['FRAME', 'GROUP'].includes(n.type) &&
      Boolean(n.children?.length) &&
      !hex &&
      !hasImageFill &&
      (!size || (size.width <= 96 && size.height <= 96)) &&
      isVectorTree(n);
    const compositeIconSvg = candidateIconFrame ? synthesizeVectorSvg(n, true) : undefined;
    const isIconFrame = Boolean(compositeIconSvg);

    if (n.type === 'TEXT') {
      layer.kind = 'text';
      const fontMeta = typeof n.fontName === 'object' && n.fontName ? n.fontName : undefined;
      const weight =
        n.style?.fontWeight ??
        asNumber(n.fontWeight) ??
        fontMeta?.variationSettings?.wght ??
        weightFromFontStyle(fontMeta?.style);
      const fontSize = clamp(n.style?.fontSize ?? asNumber(n.fontSize), 1, 1000, 16);
      const textVal = n.characters ?? '';
      const isShortSingleLine =
        !textVal.includes('\n') &&
        Boolean(size) &&
        size!.height <= fontSize * 1.9 &&
        size!.width <= 200;
      layer.text = {
        text: textVal,
        size: fontSize,
        weight: clamp(weight, 1, 1000, 400),
        color: hex || '#202124',
        ...(hint?.grow ? { grow: hint.grow } : {}),
        ...(isShortSingleLine && !hint?.grow ? { nowrap: true } : {}),
      };
    } else if (
      (n.type === 'INSTANCE' || (n.type === 'COMPONENT' && (depth > 0 || !n.children?.length)))
    ) {
      layer.kind = 'instance';
      const componentId = n.componentId ?? n.id;
      layer.key = components?.[componentId]?.key || fileKey + ':component:' + componentId;
      layer.values = Object.fromEntries(
        Object.entries(n.componentProperties ?? {}).flatMap(([k, v]) =>
          typeof v.value === 'string' || typeof v.value === 'boolean' || typeof v.value === 'number'
            ? [[k, String(v.value)]]
            : [],
        ),
      );
    } else if (
      isIconFrame ||
      rasterKinds.has(n.type) ||
      (hasImageFill && !n.children?.length)
    ) {
      layer.kind = 'image';
      const src =
        images[n.id] ||
        inlineImg ||
        compositeIconSvg ||
        (n.type === 'VECTOR' ? synthesizeVectorSvg(n, false) : undefined);
      if (src) {
        layer.image = {
          src,
          alt: layer.name,
          ratio: size && size.width > 0 && size.height > 0 ? size.width / size.height : 1,
          ...(size ? { width: Math.round(clamp(size.width, 0, 4000, 0)), height: Math.round(clamp(size.height, 0, 4000, 0)) } : {}),
          ...(radiusVal > 0 ? { radius: radiusVal } : {}),
          ...(hasImageFill ? { fit: 'cover' as const } : {}),
        };
      }
      if (isIconFrame) return n.id;
    } else if (
      ['FRAME', 'GROUP', 'SECTION', 'COMPONENT_SET'].includes(n.type) ||
      (depth === 0 && n.type === 'COMPONENT')
    ) {
      layer.kind = 'stack';
      const parsedChildren = (n.children ?? [])
        .map((c) => rawLayer.safeParse(c))
        .filter((r): r is { success: true; data: RawLayer } => r.success && r.data.visible !== false)
        .map((r) => r.data);
      const hasExplicitLayout =
        n.layoutMode === 'HORIZONTAL' ||
        n.layoutMode === 'VERTICAL' ||
        n.itemSpacing !== undefined ||
        n.paddingTop !== undefined ||
        n.paddingLeft !== undefined;
      const inferred = hasExplicitLayout ? null : inferLayoutFromGeometry(n, parsedChildren);
      const bgImage = hasImageFill ? images[n.id] || inlineImg : undefined;
      const isDecorativeBar = !parsedChildren.length && Boolean(hex) && Boolean(size);
      const strokeHex = firstSolidHex(asPaints(n.strokes));
      const topStrokeWeight = asNumber(n.strokeTopWeight);
      const borderTopColor = strokeHex && topStrokeWeight && topStrokeWeight > 0 ? strokeHex : undefined;

      layer.stack = designStackProps.parse({
        direction: inferred
          ? inferred.direction
          : n.layoutMode === 'HORIZONTAL'
            ? 'row'
            : 'column',
        gap: inferred ? inferred.gap : clamp(n.itemSpacing, 0, 4000, 0),
        top: inferred ? inferred.top : clamp(n.paddingTop, 0, 4000, 0),
        right: inferred ? inferred.right : clamp(n.paddingRight, 0, 4000, 0),
        bottom: inferred ? inferred.bottom : clamp(n.paddingBottom, 0, 4000, 0),
        left: inferred ? inferred.left : clamp(n.paddingLeft, 0, 4000, 0),
        radius: radiusVal,
        fill: hex,
        ...(borderTopColor ? { borderTopColor } : {}),
        ...(inferred?.justify ? { justify: inferred.justify } : {}),
        ...(inferred?.align ? { align: inferred.align } : {}),
        ...(hint?.alignSelf ? { alignSelf: hint.alignSelf } : {}),
        ...(hint?.grow ? { grow: hint.grow } : {}),
        ...(isDecorativeBar && size ? { width: Math.round(clamp(size.width, 0, 4000, 0)), minHeight: Math.round(clamp(size.height, 0, 4000, 0)) } : {}),
        ...(bgImage ? { backgroundImage: bgImage, minHeight: size ? Math.round(clamp(size.height, 0, 4000, 0)) : undefined } : {}),
      });

      const orderedChildren = inferred
        ? [...parsedChildren].sort((a, b) =>
            inferred.direction === 'row' ? (a.x ?? 0) - (b.x ?? 0) : (a.y ?? 0) - (b.y ?? 0),
          )
        : (n.children ?? []);
      for (const child of orderedChildren) {
        const childHint =
          inferred && typeof child === 'object' && child && 'id' in child
            ? inferred.childHints.get(String((child as { id: string }).id))
            : undefined;
        const id = visit(child, depth + 1, childHint);
        if (id) layer.children.push(id);
      }
      return n.id;
    }

    for (const child of n.children ?? []) {
      const id = visit(child, depth + 1);
      if (id) layer.children.push(id);
    }
    return n.id;
  }
  const root = visit(document, 0);
  if (!root) throw new Error('所选节点不可见');
  return designFrameSchema.parse({ fileKey, root, layers, previewUrl: images[root] || undefined });
}
