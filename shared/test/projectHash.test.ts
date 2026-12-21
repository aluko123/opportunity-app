import { describe, expect, it } from 'vitest';
import { projectHash } from '../src/index.js';
describe('projectHash', () => {
  it('ignores key order at every level and undefined values', () => {
    expect(projectHash({ a: 1, b: { c: 2, d: [1, { x: 1, y: 2 }] } })).toBe(projectHash({ b: { d: [1, { y: 2, x: 1 }], c: 2 }, a: 1, z: undefined }));
  });
  it('changes when a value changes or array order changes', () => {
    expect(projectHash({ a: 1 })).not.toBe(projectHash({ a: 2 }));
    expect(projectHash({ a: [1, 2] })).not.toBe(projectHash({ a: [2, 1] }));
  });
});
