import { ExecutionContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OptionalJwtAuthGuard } from './optional-jwt-auth.guard';

function contextWith(request: object): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('OptionalJwtAuthGuard', () => {
  let jwtService: { verifyAsync: jest.Mock };
  let guard: OptionalJwtAuthGuard;

  beforeEach(() => {
    jwtService = { verifyAsync: jest.fn() };
    guard = new OptionalJwtAuthGuard(jwtService as unknown as JwtService);
  });

  it('allows anonymous requests without setting user', async () => {
    const request: { headers: object; user?: unknown } = { headers: {} };

    await expect(guard.canActivate(contextWith(request))).resolves.toBe(true);
    expect(request.user).toBeUndefined();
  });

  it('sets request.user for a valid token', async () => {
    const payload = { sub: 'u1', email: 'a@b.c' };
    jwtService.verifyAsync.mockResolvedValue(payload);
    const request: { headers: object; user?: unknown } = {
      headers: { authorization: 'Bearer good' },
    };

    await expect(guard.canActivate(contextWith(request))).resolves.toBe(true);
    expect(request.user).toEqual(payload);
  });

  it('treats an invalid token as anonymous', async () => {
    jwtService.verifyAsync.mockRejectedValue(new Error('bad'));
    const request: { headers: object; user?: unknown } = {
      headers: { authorization: 'Bearer bad' },
    };

    await expect(guard.canActivate(contextWith(request))).resolves.toBe(true);
    expect(request.user).toBeUndefined();
  });
});
