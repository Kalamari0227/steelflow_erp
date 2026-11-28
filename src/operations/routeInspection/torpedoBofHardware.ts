import { Box3, BoxGeometry, CylinderGeometry, DoubleSide, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, Path, Raycaster, Shape, Vector3 } from 'three';
import type { BFTappingScene } from './bfTappingScene';
import type { sampleTorpedoBof } from './torpedoBofState';
import { routePalette } from './routeScene';

export const TORPEDO_BOF_DRAIN = { x: -.25, width: .008, gateTop: -.020, gateBottom: -.023, stroke: .022 } as const;
type Point = readonly [number, number, number];
function perforatedPlate(outline: readonly (readonly [number, number])[], holes: readonly (readonly [number, number, number, number])[], depth: number) {
  const shape = new Shape();
  outline.forEach(([x, z], index) => index === 0 ? shape.moveTo(x, -z) : shape.lineTo(x, -z)); shape.closePath();
  for (const [x, z, width, length] of holes) {
    const path = new Path();
    path.moveTo(x - width / 2, -z - length / 2).lineTo(x + width / 2, -z - length / 2).lineTo(x + width / 2, -z + length / 2).lineTo(x - width / 2, -z + length / 2).closePath();
    shape.holes.push(path);
  }
  return new ExtrudeGeometry(shape, { depth, bevelEnabled: false });
}

export function buildTorpedoBofHardware(tapping: BFTappingScene, nativeBOF: Group) {
  const group = new Group(); group.name = 'newTorpedoBofSupportedTransfer';
  const steel = new MeshStandardMaterial({ color: routePalette.structuralSteel, metalness: .65, roughness: .5, side: DoubleSide });
  const drive = new MeshStandardMaterial({ color: routePalette.cranePaint, metalness: .4, roughness: .5, side: DoubleSide });
  const box = (parent: Group, name: string, size: Point, position: Point, material = steel) => {
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), material); mesh.name = name; mesh.scale.fromArray(size); mesh.position.fromArray(position); mesh.userData.origin = 'NEW_DESIGN'; parent.add(mesh); return mesh;
  };
  const floor = tapping.car.getObjectByName('receiverInteriorFloor'), chassis = tapping.car.getObjectByName('receiverChassis');
  if (!(floor instanceof Mesh) || !(chassis instanceof Mesh)) throw new RangeError('Same receiver floor and chassis required');
  const originalFloor = floor.geometry, originalChassis = chassis.geometry;
  const foundationDelta = tapping.receiverFloor - .34;
  const bfFoundationEnd = new Box3().setFromObject(tapping.foundation).max.x;
  const bofFoundation = nativeBOF.getObjectByName('foundation');
  if (!(bofFoundation instanceof Mesh)) throw new RangeError('Actual BOF foundation required');
  const bofFoundationStart = new Box3().setFromObject(bofFoundation).min.x;
  const ground = new Mesh(perforatedPlate([[bfFoundationEnd + .001, 7.6], [bofFoundationStart - .001, 7.6], [bofFoundationStart - .001, 10.7], [bfFoundationEnd + .001, 10.7]], [-1, 1].map(side => [172.3 + side * .64, 9.4, .058, .078] as const), .08), steel);
  ground.name = 'newGroundBearingBase'; ground.rotation.x = -Math.PI / 2; ground.position.y = -.08; ground.userData.origin = 'NEW_DESIGN'; group.add(ground);
  for (const z of [9.97, 10.25]) {
    box(group, `lowTravelRail:${z}`, [171.7 - 119, .02, .025], [(119 + 171.7) / 2, .19 + foundationDelta, z]);
    box(group, `lowTravelRailGirder:${z}`, [171.6 - bfFoundationEnd, .06, .06], [(bfFoundationEnd + 171.6) / 2, .15 + foundationDelta, z]);
    for (let x = 120.5; x < 171.7; x += 2) {
      box(group, `railSupportFoot:${x}:${z}`, [.16, .04, .16], [x, .02, z]);
      box(group, `railSupportPier:${x}:${z}`, [.08, .08 + foundationDelta, .08], [x, .08 + foundationDelta / 2, z]);
    }
    box(group, `railEndBearingFoot:${z}`, [.16, .04, .16], [171.5, .02, z]);
    box(group, `railEndBearingPier:${z}`, [.08, .08 + foundationDelta, .08], [171.5, .08 + foundationDelta / 2, z]);
  }
  const platform = new Group(); platform.name = 'sameMovableRailPlatform'; group.add(platform);
  for (const side of [-1, 1]) {
    box(platform, `platformRail:${side}`, [1.2, .02, .025], [0, .19, side * .14]);
    box(platform, `platformStringer:${side}`, [1.2, .04, .04], [0, .16, side * .14]);
    box(platform, `platformEndTie:${side}`, [.06, .04, .34], [side * .52, .12, 0]);
    box(platform, `liftGuideShoe:${side}`, [.08, .12, .12], [side * .64, .12, 0]);
    box(platform, `liftShoeConnector:${side}`, [.05, .04, .08], [side * .575, .12, 0]);
    box(platform, `platformWheelLock:${side}`, [.022, .022, .34], [side * .378, .20 + .022 / 2, 0], drive);
    box(platform, `wheelLockBearingTable:${side}`, [.05, .02, .43], [side * .378, .19, -.375]);
    box(platform, `wheelLockTableBracket:${side}`, [.05, .04, .43], [side * .378, .16, -.375]);
  }
  const lowSlide = new Group(); lowSlide.name = 'lowCrossSlideBase'; group.add(lowSlide);
  for (const side of [-1, 1]) {
    box(lowSlide, `crossSlideGuide:${side}`, [.06, .04, 1.14], [172.3 + side * .52, .06 + foundationDelta, 9.755]);
    box(lowSlide, `crossSlideFoot:${side}`, [.14, .04 + foundationDelta, 1.20], [172.3 + side * .52, (.04 + foundationDelta) / 2, 9.755]);
    const mastX = 172.3 + side * .74, guideTop = 4.70 + foundationDelta, mastTop = 4.28 + foundationDelta;
    box(group, `liftMast:${side}`, [.08, mastTop - .05, .16], [mastX, (mastTop + .05) / 2, 9.4]);
    box(group, `liftMastReceiverBack:${side}`, [.02, .42, .16], [172.3 + side * .77, 4.49 + foundationDelta, 9.4]);
    for (const face of [-1, 1]) {
      box(group, `liftMastReceiverSide:${side}:${face}`, [.06, .42, .02], [172.3 + side * .73, 4.49 + foundationDelta, 9.4 + face * .07]);
      box(group, `liftGuideFace:${side}:${face}`, [.02, guideTop - .05, .03], [172.3 + side * .69, (guideTop + .05) / 2, 9.4 + face * .045], drive);
    }
    const foot = new Mesh(perforatedPlate([[-.12, -.15], [.12, -.15], [.12, .15], [-.12, .15]], [[-side * .08, 0, .058, .078]], .05), steel);
    foot.name = `liftMastFoot:${side}`; foot.rotation.x = -Math.PI / 2; foot.position.set(172.3 + side * .72, 0, 9.4); foot.userData.origin = 'NEW_DESIGN'; group.add(foot);
    const ramX = 172.3 + side * .64;
    box(group, `liftRamWellBase:${side}`, [.16, .04, .20], [ramX, -5.02, 9.4]);
    for (const face of [-1, 1]) {
      box(group, `liftRamCylinderX:${side}:${face}`, [.008, 5.05, .076], [ramX + face * .024, -2.475, 9.4], drive);
      box(group, `liftRamCylinderZ:${side}:${face}`, [.04, 5.05, .008], [ramX, -2.475, 9.4 + face * .034], drive);
    }
  }
  const mastHeads = [-1, 1].map(side => box(group, `liftMastHead:${side}`, [.06, .59, .118], [172.3 + side * .73, 4.795 + foundationDelta, 9.4]));
  const guideHeads = [-1, 1].map(side => box(group, `liftGuideHead:${side}`, [.02, .53, .058], [172.3 + side * .69, 4.765 + foundationDelta, 9.4], drive));
  const rams = [-1, 1].map(side => {
    const ram = box(group, `liftRam:${side}`, [.04, 5, .06], [172.3 + side * .64, .06, 9.4], drive);
    ram.geometry.translate(0, -.5, 0); return ram;
  });
  const highCarriage = new Group(); highCarriage.name = 'supportedUpperBeamCarriage'; group.add(highCarriage);
  const upperSpans = [[171.60, 171.887], [171.957, 172.643], [172.713, 179.15]] as const;
  for (const z of [8.80, 9.10]) {
    const beam = new Group(); beam.name = `upperGuideBeam:${z}`; group.add(beam);
    if (z === 8.80) box(beam, 'upperGuideBeam:8.8:continuousRear', [7.55, .08, .045], [175.375, 4.82 + foundationDelta, 8.7825]);
    for (const [index, [start, end]] of upperSpans.entries()) box(beam, `upperGuideBeam:${z}:segment:${index}`, [end - start, .08, z === 8.80 ? .035 : .08], [(start + end) / 2, 4.82 + foundationDelta, z === 8.80 ? 8.7825 + .045 / 2 + .035 / 2 : z]);
    for (const side of [-1, 1]) {
      if (z === 8.80) {
        box(highCarriage, `upperSlideShoe:${z}:${side}`, [.16, .04, .01], [side * .52, 4.88 + foundationDelta, 8.765]);
        box(highCarriage, `upperSlideShoeRear:${side}`, [.16, .04, .045], [side * .52, 4.88 + foundationDelta, 8.8175]);
      } else box(highCarriage, `upperSlideShoe:${z}:${side}`, [.16, .04, .08], [side * .52, 4.88 + foundationDelta, z]);
    }
  }
  box(group, 'upperRearSupportBeam', [179.07 - 171.68, .12, .10], [(171.68 + 179.07) / 2, 4.72 + foundationDelta, 8.5]);
  for (const x of [171.78, 172.3, 172.82, 175.375, 178.55]) box(group, `upperGuideBeamSupport:${x}`, [.08, .12, .59], [x, 4.72 + foundationDelta, (8.55 + 9.14) / 2]);
  const footContacts: { name: string; foundation_uuid: string | null; samples: { point_m: number[]; normal: number[] | null; triangle: number | undefined }[]; residual_m: number }[] = [];
  for (const x of [171.60, 179.15]) {
    const samples = [-.20, 0, .20].flatMap(dx => [-.20, 0, .20].map(dz => new Raycaster(new Vector3(x + dx, 1, 8 + dz), new Vector3(0, -1, 0), 0, 2).intersectObject(bofFoundation)[0]));
    if (samples.some(Boolean) && samples.some(hit => !hit)) throw new RangeError('Upper foot foundation coverage incomplete');
    const hits = samples.filter(hit => hit !== undefined), contactY = hits[0]?.point.y ?? 0;
    if (hits.some(hit => Math.abs(hit.point.y - contactY) > 1e-7 || (hit.face?.normal.y ?? 0) < .99)) throw new RangeError('Upper foot requires actual horizontal upward support triangles');
    box(group, `upperColumnFoot:${x}`, [.40, .12, .40], [x, contactY + .06, 8]);
    const bottom = contactY + .12, top = 4.66 + foundationDelta;
    box(group, `upperColumn:${x}`, [.16, top - bottom, .16], [x, (top + bottom) / 2, 8]);
    box(group, `upperSupportCrosshead:${x}`, [.16, .12, 1.32], [x, 4.72 + foundationDelta, 8.50]);
    footContacts.push({ name: `upperColumnFoot:${x}`, foundation_uuid: hits.length ? bofFoundation.uuid : null, samples: hits.map(hit => ({ point_m: hit.point.toArray(), normal: hit.face?.normal.toArray() ?? null, triangle: hit.faceIndex ?? undefined })), residual_m: hits.reduce((max, hit) => Math.max(max, Math.abs(hit.point.y - contactY)), 0) });
  }
  const arms = [-1, 1].map(side => box(highCarriage, `upperCantilever:${side}`, [.06, .04, .885], [side * .52, 4.92 + foundationDelta, 9.2025]));
  const lowerShoes = [-1, 1].map(side => box(platform, `lowerCrossSlideShoe:${side}`, [.06, .02, .08], [side * .52, .09, 0]));
  box(platform, 'platformCentralCrossmember', [.04, .04, .32], [0, .12, 0]);
  box(platform, 'lowCrossSlideDriveLug', [.04, .05, .04], [0, .075, 0]);
  const crossDrive = box(lowSlide, 'lowCrossSlideActuator', [.04, .04, .10], [172.3, .075, 9.15], drive);
  box(lowSlide, 'lowCrossSlideActuatorStand', [.04, .055, .10], [172.3, .0275, 9.15]);
  const crossStem = box(lowSlide, 'lowCrossSlideStem', [.018, .018, .7], [172.3, .075, 9.55], drive);
  const bridge = new Group(); bridge.name = 'upperCrossSlideBridge'; highCarriage.add(bridge);
  for (const [index, [start, end]] of ([[ -.44, -.413], [-.343, .343], [.413, .44]] as const).entries()) {
    box(bridge, `upperCrossSlideBridge:segment:${index}`, [end - start, .04, .08], [(start + end) / 2, 4.88 + foundationDelta, 9.1]);
  }
  box(highCarriage, 'upperCarriageRearTie', [1.2, .04, .06], [0, 4.88 + foundationDelta, 8.6]);
  for (const side of [-1, 1]) {
    box(highCarriage, `upperCarriageSideLink:${side}`, [.16, .04, .13], [side * .52, 4.88 + foundationDelta, (8.63 + 8.76) / 2]);
    box(highCarriage, `upperBridgeRearLink:${side}`, [.04, .02, .50], [side * .15, 4.91 + foundationDelta, 8.85]);
  }
  box(highCarriage, 'upperCrossSlideActuatorMount', [.06, .06, .10], [0, 4.93 + foundationDelta, 9.14]);
  const upperActuator = new Group(); upperActuator.name = 'upperCrossSlideActuator'; highCarriage.add(upperActuator);
  for (const side of [-1, 1]) {
    box(upperActuator, `upperCrossSlideActuatorWallX:${side}`, [.013, .04, .345], [side * .0135, 4.98 + foundationDelta, (8.855 + 9.20) / 2], drive);
    box(upperActuator, `upperCrossSlideActuatorWallY:${side}`, [.014, .013, .345], [0, 4.98 + foundationDelta + side * .0135, (8.855 + 9.20) / 2], drive);
  }
  box(upperActuator, 'upperCrossSlideActuatorBackCap', [.04, .04, .005], [0, 4.98 + foundationDelta, (8.85 + 8.855) / 2], drive);
  const upperCrossStem = box(highCarriage, 'upperCrossSlideStem', [.012, .012, .34], [0, 4.98 + foundationDelta, 9.20], drive);
  upperCrossStem.geometry.translate(0, 0, -.5);
  const highDrive = box(group, 'upperLongitudinalDrive', [7.35, .025, .025], [175.375, 4.88 + foundationDelta, 8.7825], drive);
  const driveBedBottom = 4.82 + foundationDelta + .04, driveBedTop = highDrive.position.y - .0125;
  const driveBedCenter = (driveBedTop + driveBedBottom) / 2, driveBedHeight = 2 * Math.min(driveBedCenter - driveBedBottom, driveBedTop - driveBedCenter);
  box(group, 'upperLongitudinalDriveBed', [7.35, driveBedHeight, .025], [175.375, driveBedCenter, 8.7825]);
  const traction = new Mesh(new CylinderGeometry(.02, .02, .02, 48), drive);
  traction.name = 'upperLongitudinalTractionRoller'; traction.position.set(0, 4.88 + foundationDelta, 8.815); highCarriage.add(traction);
  const shaft = new Mesh(new CylinderGeometry(.006, .006, .03, 32), drive);
  shaft.name = 'upperTractionShaft'; shaft.position.set(0, 4.905 + foundationDelta, 8.815); highCarriage.add(shaft);
  const bearingShape = new Shape().moveTo(-.02, -.02).lineTo(.02, -.02).lineTo(.02, .02).lineTo(-.02, .02).closePath(), bore = new Path();
  bore.absarc(0, 0, .0062, 0, Math.PI * 2, true); bearingShape.holes.push(bore);
  const bearing = new Mesh(new ExtrudeGeometry(bearingShape, { depth: .02, bevelEnabled: false, curveSegments: 32 }), steel);
  bearing.name = 'upperTractionBearing'; bearing.rotation.x = -Math.PI / 2; bearing.position.set(0, 4.90 + foundationDelta, 8.815); highCarriage.add(bearing);
  box(highCarriage, 'upperTractionBearingBracket', [.04, .01, 9.06 - 8.827], [0, 4.895 + foundationDelta, (9.06 + 8.827) / 2]);
  const motor = new Mesh(new CylinderGeometry(.014, .014, .03, 32), drive);
  motor.name = 'upperLongitudinalMotor'; motor.position.set(0, 4.935 + foundationDelta, 8.815); highCarriage.add(motor);
  for (const object of [traction, shaft, bearing, motor]) object.userData.origin = 'NEW_DESIGN';
  highDrive.userData.drive = 'side-contact traction roller'; crossDrive.userData.drive = 'linear actuator';
  const chocks = tapping.group.children.filter(object => object.name.startsWith('lockedWheelChock'));
  const chockPositions = chocks.map(object => object.position.clone());
  floor.geometry = perforatedPlate([[-.5, -.12], [-.4, -.18], [.4, -.18], [.5, -.12], [.5, .12], [.4, .18], [-.4, .18], [-.5, .12]], [[-.25, 0, .008, .008]], .02);
  chassis.geometry = perforatedPlate([[-.45, -.16], [.45, -.16], [.45, .16], [-.45, .16]], [[-.25, 0, .020, .020]], .03);
  chassis.rotation.x = -Math.PI / 2; chassis.position.y = -.07;
  const modification = new Group(); modification.name = 'newBottomDischargeModification'; tapping.car.add(modification);
  for (const side of [-1, 1]) {
    box(modification, `drainSleeveX:${side}`, [.003, .020, .014], [-.25 + side * .0055, -.010, 0]);
    box(modification, `drainSleeveZ:${side}`, [.008, .020, .003], [-.25, -.010, side * .0055]);
    box(modification, `bottomGateGuide:${side}`, [.004, .003, .058], [-.25 + side * .010, -.0215, .015], drive);
    box(modification, `bottomGateLedge:${side}`, [.006, .002, .058], [-.25 + side * .009, -.024, .015], drive);
  }
  const gate = box(modification, 'bottomDischargeSlideGate', [.016, .003, .016], [-.25, -.0215, 0], drive);
  const gateActuator = new Group(); gateActuator.name = 'bottomGateActuator'; modification.add(gateActuator);
  for (const side of [-1, 1]) {
    box(gateActuator, `bottomGateActuatorWallX:${side}`, [.005, .012, .042], [-.25 + side * .0045, -.026, .074], drive);
    box(gateActuator, `bottomGateActuatorWallY:${side}`, [.004, .004, .042], [-.25, -.026 + side * .004, .074], drive);
  }
  box(gateActuator, 'bottomGateActuatorBackCap', [.014, .012, .005], [-.25, -.026, .0975], drive);
  const stem = box(modification, 'bottomGateStem', [.003, .003, .060], [-.25, -.026, .012], drive);
  stem.geometry.translate(0, 0, .5);
  const clevis = box(modification, 'bottomGateClevis', [.006, .007, .004], [-.25, -.024, .008], drive);
  clevis.geometry.translate(0, 0, .5);
  box(modification, 'newPoweredAxleMotor', [.04, .04, .01], [.33, -.105, .175], drive);
  box(modification, 'newAxleMotorMount', [.02, .015, .03], [.33, -.0775, .1681]);
  const apply = (frame: ReturnType<typeof sampleTorpedoBof>) => {
    const p = frame.position, lift = p.y - .34;
    const platformZ = p.x < 172.3 - 1e-8 ? 10.11 : p.z;
    platform.position.set(Math.max(172.3, p.x), lift + foundationDelta, platformZ);
    highCarriage.position.x = Math.max(172.3, p.x);
    const onUpper = lift >= 4.86 - 1e-8;
    arms.forEach(arm => { const length = .10 + frame.upperEngagement * .785; arm.scale.z = length; arm.position.z = 8.76 + length / 2; });
    highCarriage.visible = true;
    mastHeads.forEach(head => { head.position.y = 4.795 + foundationDelta - frame.liftRelease * .20; });
    guideHeads.forEach(head => { head.position.y = 4.765 + foundationDelta - frame.liftRelease * .20; });
    rams.forEach(ram => { ram.position.y = platform.position.y + .12 - .06 - frame.liftRelease * .03; });
    lowerShoes.forEach(shoe => { shoe.userData.support = onUpper ? 'upperCantilever' : lift > 0 ? 'liftRam' : 'crossSlideGuide'; });
    crossStem.scale.z = platformZ - .02 - 9.2; crossStem.position.z = (9.2 + platformZ - .02) / 2;
    upperCrossStem.position.z = frame.upperEngagement === 1 ? platformZ - .16 : 9.20 + .04 * frame.upperEngagement;
    gate.position.z = frame.gate * TORPEDO_BOF_DRAIN.stroke;
    clevis.position.z = gate.position.z + .008; stem.position.z = clevis.position.z + .004;
    chocks.forEach((chock, index) => { const origin = chockPositions[index]; if (origin) chock.position.copy(origin).add(new Vector3(0, 0, (1 - frame.chock) * .07)); });
    platform.children.filter(object => object.name.startsWith('platformWheelLock')).forEach(object => { object.position.z = -.4 * (1 - frame.platformLock); });
    group.updateMatrixWorld(true); modification.updateWorldMatrix(true, true);
  };
  for (const moving of [platform, highCarriage, ...mastHeads, ...guideHeads, ...rams, crossStem, upperCrossStem, gate, clevis, stem, ...chocks]) moving.userData.routeSceneKind = 'moving-solid';
  return { group, platform, gate, modification, footContacts, apply,
    dispose: () => { floor.geometry.dispose(); floor.geometry = originalFloor; chassis.geometry.dispose(); chassis.geometry = originalChassis; chassis.rotation.x = 0; chassis.position.y = -.055; chocks.forEach((object, index) => { const p = chockPositions[index]; if (p) object.position.copy(p); }); },
  };
}
