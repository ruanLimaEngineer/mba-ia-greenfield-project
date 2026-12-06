import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { BEARER_PREFIX } from '../auth.constants';
import { JwtPayload } from '../auth.types';

/**
 * For `@Public()` routes whose response depends on who is asking (e.g. the
 * owner may see a non-ready video). Never rejects: a missing or invalid token
 * simply leaves `request.user` undefined.
 */
@Injectable()
export class OptionalJwtAuthGuard implements CanActivate {
  constructor(private readonly jwtService: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string>; user?: JwtPayload }>();
    const authHeader = request.headers?.authorization;

    if (authHeader?.startsWith(BEARER_PREFIX)) {
      try {
        request.user = await this.jwtService.verifyAsync<JwtPayload>(
          authHeader.slice(BEARER_PREFIX.length),
        );
      } catch {
        // invalid token on an optional-auth route: treat as anonymous
      }
    }
    return true;
  }
}
