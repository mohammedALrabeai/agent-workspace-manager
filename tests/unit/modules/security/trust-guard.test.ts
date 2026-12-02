import { describe, expect, it } from 'vitest';
import { isAwmError } from '../../../../src/core/errors';
import { TrustGuard } from '../../../../src/modules/security/trust-guard';

describe('TrustGuard', () => {
  it('allows operations in trusted workspaces', () => {
    const guard = new TrustGuard(() => true);
    expect(guard.check()).toBe(true);
    expect(() => guard.assert('switch-account')).not.toThrow();
  });
  it('throws AWM-PERM-002 in Restricted Mode and re-evaluates trust on every call', () => {
    let trusted = false;
    const guard = new TrustGuard(() => trusted);
    try {
      guard.assert('import-session');
      expect.unreachable();
    } catch (e) {
      expect(isAwmError(e) && e.code).toBe('AWM-PERM-002');
      expect(isAwmError(e) && e.params.operation).toBe('import-session');
    }
    trusted = true;
    expect(() => guard.assert('import-session')).not.toThrow();
  });
});
