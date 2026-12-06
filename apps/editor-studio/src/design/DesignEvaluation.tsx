import React, { useEffect, useState } from 'react';

interface EvalMetric {
  key: string;
  label: string;
  value: number | string | boolean;
  target?: string;
  passed: boolean;
  detail?: string;
}

interface EvalStage {
  stage: number;
  name: string;
  passed: boolean;
  durationMs: number;
  metrics: EvalMetric[];
}

interface EvalRunRecord {
  id: string;
  suite: string;
  model: string;
  overallPass: boolean;
  passRate: number;
  totalMs: number;
  stages: EvalStage[];
  diagnosis: string | null;
  createdAt: string;
}

interface EvalSummaryResponse {
  latestPlatformRun: EvalRunRecord | null;
  recentPlatformRuns: EvalRunRecord[];
  recentComponentPublishes: EvalRunRecord[];
  onlineMetrics: {
    totalSessions: number;
    publishedComponentRuns: number;
    avgDevEditDiffRatio: number | null;
    evalRunCount: number;
  };
  isRunning?: boolean;
}

export function DesignEvalDashboard({ apiBase }: { apiBase: string }) {
  const [data, setData] = useState<EvalSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [runLog, setRunLog] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const token =
        typeof window !== 'undefined' ? window.localStorage.getItem('flash_auth_token') : null;
      const res = await fetch(`${apiBase}/evals/summary`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      const body = (await res.json()) as EvalSummaryResponse & { message?: string };
      if (!res.ok) throw new Error(body.message ?? `HTTP ${res.status}`);
      setData(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function triggerEvalRun() {
    if (running) return;
    setRunning(true);
    setError('');
    setRunLog('');
    try {
      const token =
        typeof window !== 'undefined' ? window.localStorage.getItem('flash_auth_token') : null;
      const res = await fetch(`${apiBase}/evals/run`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      const body = (await res.json()) as {
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      if (!res.ok) throw new Error(body.message ?? `HTTP ${res.status}`);
      setRunLog([body.stdout, body.stderr].filter(Boolean).join('\n'));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }

  useEffect(() => {
    void load();
  }, [apiBase]);

  const latest = data?.latestPlatformRun ?? null;
  const online = data?.onlineMetrics;

  return (
    <section className="design-eval-page">
      <div className="design-eval-container">
        <div className="design-eval-header">
          <div>
            <h1>评测</h1>
          </div>
          <div className="design-row-actions">
            <button disabled={loading || running} onClick={() => void load()}>
              {loading ? '刷新中…' : '刷新报告'}
            </button>
            <button
              className="design-btn-agent"
              disabled={running}
              onClick={() => void triggerEvalRun()}
            >
              {running ? '运行中…' : '运行评测'}
            </button>
          </div>
        </div>

        {error && <div className="design-draft-error">{error}</div>}

        {online && (
          <div className="design-eval-kpi-grid">
            <div className="design-spec-card" style={{ marginBottom: 0 }}>
              <div className="design-spec-meta">会话</div>
              <div className="design-spec-title">{online.totalSessions}</div>
            </div>
            <div className="design-spec-card" style={{ marginBottom: 0 }}>
              <div className="design-spec-meta">评测次数</div>
              <div className="design-spec-title">{online.evalRunCount}</div>
            </div>
            <div className="design-spec-card" style={{ marginBottom: 0 }}>
              <div className="design-spec-meta">已发布</div>
              <div className="design-spec-title">{online.publishedComponentRuns}</div>
            </div>
            <div className="design-spec-card" style={{ marginBottom: 0 }}>
              <div className="design-spec-meta">返工率</div>
              <div className="design-spec-title">
                {online.avgDevEditDiffRatio !== null ? `${online.avgDevEditDiffRatio}%` : '--'}
              </div>
            </div>
          </div>
        )}

        {latest ? (
          <>
            <div
              className="design-spec-card"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div>
                <strong>最新回归基线（模型：{latest.model}）</strong>
                <div className="design-spec-meta">
                  {new Date(latest.createdAt).toLocaleString()} · 套件 <code>{latest.suite}</code> ·
                  总耗时 {(latest.totalMs / 1000).toFixed(2)}s
                </div>
              </div>
              <span
                className={`design-badge ${latest.overallPass ? 'is-published' : 'is-new'}`}
                style={{ fontSize: 12, padding: '4px 12px' }}
              >
                {latest.overallPass ? 'ALL PASS' : '有未通过项'} · {latest.passRate}%
              </span>
            </div>

            {latest.diagnosis && (
              <div className="design-draft-error">
                <strong>失败原因：</strong>
                {latest.diagnosis}
              </div>
            )}

            <div className="design-eval-stages">
              {latest.stages.map((st) => (
                <div key={st.stage} className="design-eval-stage-card">
                  <div className="design-eval-stage-head">
                    <span>
                      {st.passed ? '✅' : '❌'} {st.name}
                    </span>
                    <span className="design-comp-code">{st.durationMs} ms</span>
                  </div>
                  <table className="design-props-table" style={{ margin: 0 }}>
                    <thead>
                      <tr>
                        <th>评测指标</th>
                        <th>实测值</th>
                        <th>目标阈值</th>
                        <th>结果</th>
                        <th>详情</th>
                      </tr>
                    </thead>
                    <tbody>
                      {st.metrics.map((m) => (
                        <tr key={m.key}>
                          <td>{m.label}</td>
                          <td>
                            <code>{String(m.value)}</code>
                          </td>
                          <td>{m.target ?? '-'}</td>
                          <td>
                            <span
                              className={`design-badge ${m.passed ? 'is-matched' : 'is-new'}`}
                            >
                              {m.passed ? 'PASS' : 'FAIL'}
                            </span>
                          </td>
                          <td style={{ color: '#6b7280', fontSize: 11 }}>{m.detail ?? '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>

            {data && data.recentPlatformRuns.length > 1 && (
              <div className="design-eval-stage-card" style={{ marginTop: 14 }}>
                <div className="design-eval-stage-head">
                  <span>历史回归与多模型对比（最近 {data.recentPlatformRuns.length} 次）</span>
                </div>
                <table className="design-props-table" style={{ margin: 0 }}>
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th>模型</th>
                      <th>通过率</th>
                      <th>总耗时</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recentPlatformRuns.map((r) => (
                      <tr key={r.id}>
                        <td>{new Date(r.createdAt).toLocaleString()}</td>
                        <td>
                          <code>{r.model}</code>
                        </td>
                        <td>{r.passRate}%</td>
                        <td>{(r.totalMs / 1000).toFixed(2)}s</td>
                        <td>
                          <span
                            className={`design-badge ${r.overallPass ? 'is-matched' : 'is-new'}`}
                          >
                            {r.overallPass ? 'PASS' : 'FAIL'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          <div className="design-handoff-box">
            <div style={{ fontWeight: 600, fontSize: 14 }}>还没有评测记录</div>
          </div>
        )}

        {runLog && (
          <details className="design-details" open>
            <summary>本次评测控制台日志</summary>
            <pre className="design-cli-box" style={{ whiteSpace: 'pre-wrap', maxHeight: 280 }}>
              {runLog}
            </pre>
          </details>
        )}
      </div>
    </section>
  );
}
