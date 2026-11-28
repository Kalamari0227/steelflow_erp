import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from 'three';
import { lfTundishLiquidShape } from './lfTundishLiquid';

describe('gravity clipped liquid in the original closed bowl', () => {
  it('keeps a horizontal free surface, exact volume and no vertices in the solid walls during tilt', () => {
    for (const angle of [0, .3, 1.3, Math.atan(32), 1.56, Math.PI / 2]) {
      const volume = angle > Math.atan(32) ? .000256 / Math.tan(angle) : 8e-6;
      const shape = lfTundishLiquidShape(angle, volume), rotation = new Matrix4().makeRotationZ(-angle);
      expect(shape.volume_m3).toBeCloseTo(volume, 13);
      let signedVolume = 0;
      const p = shape.geometry.getAttribute('position');
      for (let i = 0; i < p.count; i += 3) {
        const a = new Vector3().fromBufferAttribute(p, i), b = new Vector3().fromBufferAttribute(p, i + 1), c = new Vector3().fromBufferAttribute(p, i + 2);
        signedVolume += a.dot(b.clone().cross(c)) / 6;
      }
      expect(Math.abs(signedVolume)).toBeCloseTo(volume, 11);
      const levels = shape.surface.map(point => new Vector3(...point).applyMatrix4(rotation).y);
      expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(1e-9);
      for (const vertex of shape.polygon) {
        expect(vertex[0]).toBeGreaterThanOrEqual(-.040000001);
        expect(vertex[0]).toBeLessThanOrEqual(.040000001);
        expect(vertex[1]).toBeGreaterThanOrEqual(-.030000001);
        expect(vertex[1]).toBeLessThanOrEqual(.050000001);
      }
      shape.geometry.dispose();
    }
  });
  it('rejects liquid that would exceed the low open lip instead of leaking through a wall', () => {
    expect(() => lfTundishLiquidShape(1.56, 8e-6)).toThrow();
    expect(() => lfTundishLiquidShape(0, -1)).toThrow();
  });
});
