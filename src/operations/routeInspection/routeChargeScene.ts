import { Box3, Box3Helper, BufferGeometry, Color, Float32BufferAttribute, Points, PointsMaterial, Vector3 } from 'three';
import type { Group } from 'three';
import type { ChargeIntake, ChargeView } from './routeCharge';
import { routePalette } from './routeScene';

export function chargeBounds(intake: ChargeIntake, view: ChargeView): Box3 {
  const bounds = new Box3();
  if (view === 'gap') {
    for (const point of [intake.final_gap.arrival_m, intake.receptor_m, ...intake.final_gap.blockers.map(row => row.position_m)]) bounds.expandByPoint(new Vector3(...point));
    return bounds.expandByScalar(8);
  }
  const position = new Vector3(...intake.equipment.position_m);
  return new Box3(new Vector3(...intake.equipment.native_bounds_m.min).add(position), new Vector3(...intake.equipment.native_bounds_m.max).add(position)).expandByScalar(1.5);
}

export function addChargeWitnesses(group: Group, intake: ChargeIntake) {
  const positions = [intake.final_gap.arrival_m, intake.receptor_m, ...intake.final_gap.blockers.map(row => row.position_m)];
  const geometry = new BufferGeometry(); geometry.setAttribute('position', new Float32BufferAttribute(positions.flat(), 3));
  const points = new Points(geometry, new PointsMaterial({ color: routePalette.blocked, size: 9, sizeAttenuation: false, depthTest: false, depthWrite: false }));
  points.name = 'chargeRefusalWitnesses'; points.renderOrder = 4; group.add(points);
  const rim = new Box3Helper(new Box3(new Vector3(...intake.rim_bounds_m.min), new Vector3(...intake.rim_bounds_m.max)), new Color(routePalette.focus));
  rim.name = 'chargeNativeRim'; group.add(rim);
  return [
    { id: 'charge-physical-arrival', text: '실제 덱 끝 · 장입 인계 차단', position: new Vector3(...intake.final_gap.arrival_m), endpoint: true },
    { id: 'charge-native-receptor', text: 'CHARGE 원본 호퍼 · 인계 누락', position: new Vector3(...intake.receptor_m), endpoint: true },
    ...intake.final_gap.blockers.map(row => ({ id: `charge-blocker:${row.reference_id}`, text: `간섭 근거 · ${row.reference_id}`, position: new Vector3(...row.position_m), endpoint: false })),
  ];
}

export function sampleChargeSource(context: Group, seconds: number): readonly number[] | null {
  const asset = context.getObjectByName('sourceCHARGE');
  if (!asset) return null;
  const sample: unknown = asset.userData.sampleSourceTime;
  if (typeof sample === 'function') sample(seconds);
  const gate = asset.getObjectByName('metering_slide');
  return gate ? gate.getWorldPosition(new Vector3()).toArray() : null;
}

export function disposeChargeSource(context: Group) {
  const dispose: unknown = context.getObjectByName('sourceCHARGE')?.userData.disposeSourceAnimation;
  if (typeof dispose === 'function') dispose();
}
