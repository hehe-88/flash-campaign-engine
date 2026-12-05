import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { AuthRole } from '@flash/schema-protocol';

export const ROLES_KEY = 'flash_required_roles';
export const Roles = (...roles: AuthRole[]) => SetMetadata(ROLES_KEY, roles);

export interface AuthUser {
  sub: string;
  email?: string;
  role: AuthRole;
}

export interface AuthenticatedRequest {
  user?: AuthUser;
  socket?: { remoteAddress?: string };
  headers: Record<string, string | string[] | undefined>;
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64').toString('utf8');
}

/**
 * 零额外依赖 HS256 JWT 验签器（支持与 OIDC/API Gateway 签发的内部 JWT 集成）
 */
export function verifyHs256Jwt(token: string, secret: string): AuthUser {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new UnauthorizedException('无效的 Bearer Token 格式');
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const expectedSig = createHmac('sha256', secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    throw new UnauthorizedException('Token 签名校验失败');
  }

  let payload: { sub?: string; email?: string; role?: string; exp?: number };
  try {
    payload = JSON.parse(base64UrlDecode(payloadB64)) as typeof payload;
  } catch {
    throw new UnauthorizedException('Token 载荷解析失败');
  }

  if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) {
    throw new UnauthorizedException('Token 已过期，请重新登录');
  }
  if (!payload.sub) {
    throw new UnauthorizedException('Token 缺少 sub 用户标识');
  }
  const role: AuthRole =
    payload.role === 'admin' || payload.role === 'developer' || payload.role === 'ops'
      ? payload.role
      : 'ops';

  return { sub: payload.sub, email: payload.email, role };
}

/**
 * 签发 HS256 JWT（供单测与内部登录换票使用）
 */
export function signHs256Jwt(
  user: AuthUser,
  secret: string,
  expiresInSeconds = 3600,
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.sub,
      email: user.email,
      role: user.role,
      exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
    }),
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

function isLoopbackHost(host: string): boolean {
  return ['localhost', '127.0.0.1', '::1', '[::1]', '::ffff:127.0.0.1', ''].includes(host);
}

/**
 * 统一鉴权与 RBAC 守卫（替代旧 LocalDesignAccess）：
 * - AUTH_MODE=jwt: 强制 Bearer JWT 验签并按 @Roles(...) 校验角色
 * - AUTH_MODE=local-bypass (默认本地开发): 仅允许回环访问，支持通过 x-dev-role / x-dev-user 模拟角色
 */
@Injectable()
export class AuthRbacGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authMode = process.env.AUTH_MODE ?? 'local-bypass';

    if (authMode === 'jwt' || authMode === 'oidc') {
      const authHeader = String(req.headers['authorization'] ?? '');
      if (!authHeader.startsWith('Bearer ')) {
        throw new UnauthorizedException('缺少 Authorization: Bearer <token>');
      }
      const token = authHeader.slice(7).trim();
      const secret = process.env.AUTH_JWT_SECRET;
      if (!secret) {
        throw new UnauthorizedException('服务端未配置 AUTH_JWT_SECRET');
      }
      req.user = verifyHs256Jwt(token, secret);
    } else {
      const remoteAddr = req.socket?.remoteAddress ?? '';
      if (!isLoopbackHost(remoteAddr)) {
        throw new ForbiddenException('当前为本地开发模式，仅允许回环地址访问（线上请配置 AUTH_MODE=jwt）');
      }
      const origin = typeof req.headers['origin'] === 'string' ? req.headers['origin'] : undefined;
      if (origin) {
        try {
          if (!isLoopbackHost(new URL(origin).hostname)) {
            throw new ForbiddenException('非法跨域来源');
          }
        } catch {
          throw new ForbiddenException('非法 Origin 请求头');
        }
      }
      const rawRole = String(req.headers['x-dev-role'] ?? 'admin');
      const role: AuthRole =
        rawRole === 'ops' || rawRole === 'developer' || rawRole === 'admin' ? rawRole : 'admin';
      const sub = String(req.headers['x-dev-user'] ?? 'local-dev');
      req.user = { sub, role };
    }

    const handlerRoles = Reflect.getMetadata(ROLES_KEY, context.getHandler()) as
      | AuthRole[]
      | undefined;
    const classRoles = Reflect.getMetadata(ROLES_KEY, context.getClass()) as
      | AuthRole[]
      | undefined;
    const requiredRoles = handlerRoles ?? classRoles;

    if (requiredRoles && requiredRoles.length > 0 && req.user) {
      if (!requiredRoles.includes(req.user.role)) {
        throw new ForbiddenException(
          `权限不足：当前角色 "${req.user.role}" 无法执行该操作（需要角色: ${requiredRoles.join(' / ')}）`,
        );
      }
    }

    return true;
  }
}
