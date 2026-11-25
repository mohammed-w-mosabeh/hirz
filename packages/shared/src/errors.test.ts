import { describe, expect, it } from 'vitest';
import { HirzError, isProblem, problemType } from './errors.ts';

describe('HirzError', () => {
  it('maps to RFC 9457 problem', () => {
    const p = new HirzError('csrf_invalid').toProblem('/api/v1/me');
    expect(p).toEqual({
      type: problemType('csrf_invalid'),
      title: 'csrf_invalid',
      status: 403,
      code: 'csrf_invalid',
      instance: '/api/v1/me',
    });
    expect(isProblem(p)).toBe(true);
    expect(isProblem({})).toBe(false);
  });
  it('includes detail and field errors', () => {
    const p = new HirzError('validation', 'bad', [{ path: 'a', message: 'b' }]).toProblem();
    expect(p.detail).toBe('bad');
    expect(p.errors).toHaveLength(1);
  });
});
