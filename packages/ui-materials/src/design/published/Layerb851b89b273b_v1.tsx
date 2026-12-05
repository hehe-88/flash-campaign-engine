import React from 'react';
export const manifest = {
  "key": "Layerb851b89b273b",
  "version": 1,
  "title": "可展开的材料清单",
  "purpose": "点击标题展开或收起正文",
  "matchKey": "example-disclosure-row",
  "fields": [
    {
      "key": "text1",
      "label": "标题",
      "sample": "需要带什么？",
      "textIndex": 0
    },
    {
      "key": "text2",
      "label": "展开说明",
      "sample": "带上笔记本和铅笔，其余材料由工作室提供。",
      "textIndex": 1
    }
  ]
};
type Props = { text1: string; text2: string };
function Component(props: Props): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  return (
    <div style={{ fontFamily: 'inherit', color: '#202124' }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
          gap: 12,
          padding: '12px 16px',
          margin: 0,
          background: 'transparent',
          border: 'none',
          borderRadius: 8,
          cursor: 'pointer',
          textAlign: 'left',
          fontSize: 16,
          fontWeight: 400,
          color: '#202124',
          fontFamily: 'inherit'
        }}
      >
        <span>{props.text1}</span>
        <span
          aria-hidden="true"
          style={{
            display: 'inline-block',
            transition: 'transform 160ms ease',
            transform: open ? 'rotate(90deg)' : 'rotate(0deg)',
            fontSize: 12,
            lineHeight: 1
          }}
        >
          ▶
        </span>
      </button>
      {open ? (
        <div
          style={{
            padding: '0 16px 12px 16px',
            fontSize: 16,
            fontWeight: 400,
            color: '#202124',
            lineHeight: 1.5
          }}
        >
          {props.text2}
        </div>
      ) : null}
    </div>
  );
}
const sample = {"text1":"需要带什么？","text2":"带上笔记本和铅笔，其余材料由工作室提供。"};
export default { manifest, render: (values: Record<string,string>) => <Component {...sample} {...values}/> };
