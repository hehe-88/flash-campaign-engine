import { BadGatewayException, Injectable } from '@nestjs/common';
import type { StoredMaterialVersion } from '../ports/interfaces.js';

export interface GitPrResult {
  mode: 'live' | 'dry-run';
  provider: 'github' | 'gitlab';
  branch: string;
  filePath: string;
  prUrl?: string;
  prNumber?: number;
  title: string;
  body: string;
}

/**
 * 路径 B：高复用组件 GitOps 自动提 PR 沉淀服务（支持 GitHub / GitLab API，无 Token 时提供 dry-run 预览）
 */
@Injectable()
export class GitPrService {
  async createMaterialPullRequest(
    version: StoredMaterialVersion,
    actor: string,
  ): Promise<GitPrResult> {
    const verNo = version.version ?? version.manifest.version;
    const branch = `feat/material-${version.componentKey.toLowerCase()}-v${verNo}`;
    const filePath = `packages/ui-materials/src/design/published/${version.componentKey}_v${verNo}.tsx`;
    const title = `feat(ui-materials): add ${version.componentKey}@${verNo} (${version.manifest.title})`;
    const body = [
      `## 远程物料沉淀 PR`,
      `- **组件标识**: \`${version.type}\``,
      `- **标题**: ${version.manifest.title}`,
      `- **用途**: ${version.manifest.purpose}`,
      `- **触发人**: ${actor}`,
      `- **CDN 产物**: ${version.bundleUrl}`,
      `- **完整性校验**: \`${version.bundleIntegrity}\``,
      `- **门禁指标**: SSR=${version.verification.ssrDualModePassed ? 'PASS' : 'FAIL'}, Prop灵敏度=${version.verification.propSensitivity.rate}%, 人工改稿率=${version.editDiffRatio}%`,
    ].join('\n');

    const provider = (process.env.GIT_PROVIDER === 'gitlab' ? 'gitlab' : 'github') as
      | 'github'
      | 'gitlab';
    const token = process.env.GIT_TOKEN;
    const repo = process.env.GIT_REPO; // e.g. "org/flash-campaign-engine"
    const baseBranch = process.env.GIT_BASE_BRANCH ?? 'main';

    if (!token || !repo) {
      return {
        mode: 'dry-run',
        provider,
        branch,
        filePath,
        title,
        body,
      };
    }

    if (provider === 'github') {
      const apiBase = (process.env.GIT_API_BASE || 'https://api.github.com').replace(/\/$/, '');
      const headers = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      };

      const refRes = await fetch(`${apiBase}/repos/${repo}/git/ref/heads/${baseBranch}`, { headers });
      if (!refRes.ok) {
        throw new BadGatewayException(`读取 GitHub 基线分支失败: HTTP ${refRes.status}`);
      }
      const refData = (await refRes.json()) as { object?: { sha?: string } };
      const baseSha = refData.object?.sha;
      if (!baseSha) throw new BadGatewayException('无法解析基线分支 SHA');

      await fetch(`${apiBase}/repos/${repo}/git/refs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseSha }),
      });

      const putFileRes = await fetch(`${apiBase}/repos/${repo}/contents/${filePath}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          message: title,
          content: Buffer.from(version.sourceCode, 'utf8').toString('base64'),
          branch,
        }),
      });
      if (!putFileRes.ok) {
        throw new BadGatewayException(`提交组件文件至分支失败: HTTP ${putFileRes.status}`);
      }

      const prRes = await fetch(`${apiBase}/repos/${repo}/pulls`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title, body, head: branch, base: baseBranch }),
      });
      if (!prRes.ok) {
        throw new BadGatewayException(`创建 GitHub PR 失败: HTTP ${prRes.status}`);
      }
      const pr = (await prRes.json()) as { html_url?: string; number?: number };
      return {
        mode: 'live',
        provider,
        branch,
        filePath,
        prUrl: pr.html_url,
        prNumber: pr.number,
        title,
        body,
      };
    }

    // GitLab REST API v4
    const apiBase = (process.env.GIT_API_BASE || 'https://gitlab.com/api/v4').replace(/\/$/, '');
    const projectId = encodeURIComponent(repo);
    const headers = { 'PRIVATE-TOKEN': token, 'Content-Type': 'application/json' };

    const commitRes = await fetch(`${apiBase}/projects/${projectId}/repository/commits`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        branch,
        start_branch: baseBranch,
        commit_message: title,
        actions: [{ action: 'create', file_path: filePath, content: version.sourceCode }],
      }),
    });
    if (!commitRes.ok) {
      throw new BadGatewayException(`GitLab 创建提交失败: HTTP ${commitRes.status}`);
    }

    const mrRes = await fetch(`${apiBase}/projects/${projectId}/merge_requests`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        source_branch: branch,
        target_branch: baseBranch,
        title,
        description: body,
      }),
    });
    if (!mrRes.ok) {
      throw new BadGatewayException(`创建 GitLab MR 失败: HTTP ${mrRes.status}`);
    }
    const mr = (await mrRes.json()) as { web_url?: string; iid?: number };
    return {
      mode: 'live',
      provider,
      branch,
      filePath,
      prUrl: mr.web_url,
      prNumber: mr.iid,
      title,
      body,
    };
  }
}
