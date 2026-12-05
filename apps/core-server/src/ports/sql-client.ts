/**
 * 极简参数化 SQL 执行器抽象：
 * 生产环境基于 @prisma/client（运行 `prisma generate` 后自动生效）连接 PostgreSQL + pgvector；
 * 测试环境或 MySQL 适配层可直接注入自定义实现。
 */
export interface ISqlExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<number>;
}

interface PrismaLikeClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
}

export class PrismaSqlExecutor implements ISqlExecutor {
  private clientPromise?: Promise<PrismaLikeClient>;

  constructor(private readonly injected?: PrismaLikeClient) {}

  private async getClient(): Promise<PrismaLikeClient> {
    if (this.injected) return this.injected;
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const mod = (await import('@prisma/client')) as unknown as {
          PrismaClient?: new () => PrismaLikeClient;
        };
        if (typeof mod.PrismaClient !== 'function') {
          throw new Error(
            'PrismaClient 尚未生成，请在生产构建前运行 `pnpm --filter @flash/core-server exec prisma generate`',
          );
        }
        return new mod.PrismaClient();
      })();
    }
    return this.clientPromise;
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const client = await this.getClient();
    return client.$queryRawUnsafe<T[]>(sql, ...params);
  }

  async execute(sql: string, params: unknown[] = []): Promise<number> {
    const client = await this.getClient();
    return client.$executeRawUnsafe(sql, ...params);
  }
}
