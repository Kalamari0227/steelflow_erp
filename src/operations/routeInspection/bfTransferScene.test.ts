// @vitest-environment node
import { Box3, BoxGeometry, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { BF_TRANSFER_DURATION_S, BF_TRANSFER_START_M, sampleBFTransfer } from './bfTransferMotion';
import { createBFTransferScene } from './bfTransferScene';

it('moves the supplied actual sample and stable apparatus meshes without creating a second sample', () => {
  const sample = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
  sample.scale.setScalar(.02); sample.position.fromArray(BF_TRANSFER_START_M);
  const uuid = sample.uuid, layer = createBFTransferScene(sample);
  try {
    for (const time of [0, BF_TRANSFER_DURATION_S / 2, BF_TRANSFER_DURATION_S]) {
      const pose = sampleBFTransfer(time), actual = layer.apply(pose);
      expect(sample.uuid).toBe(uuid);
      expect(sample.getWorldPosition(new Vector3()).toArray()).toEqual(pose.position_m);
      for (const value of new Box3().setFromObject(sample).getSize(new Vector3()).toArray()) expect(value).toBeCloseTo(.02, 10);
      for (const part of actual) {
        const object = layer.group.getObjectByName(part.id);
        expect(object?.uuid).toBe(part.mesh_uuid);
        expect(object?.getWorldPosition(new Vector3()).toArray()).toEqual(part.position_m);
      }
    }
    expect(layer.group.getObjectByProperty('uuid', uuid)).toBeUndefined();
  } finally { layer.dispose(); sample.geometry.dispose(); sample.material.dispose(); }
});
