import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import type { ChargeTransferDesign } from './chargeTransferDesign';
import type { RouteTopology } from './routeTopology';
import { areaBox, routePalette } from './routeScene';

export function transferWallContext(design: ChargeTransferDesign, data: RouteTopology): Group {
  const group = new Group(); group.name = 'conditionalSourceHallWallReconstruction';
  const material = new MeshStandardMaterial({ color: routePalette.shedBlue, roughness: .85, transparent: true, opacity: .18, depthWrite: false });
  for (const aperture of design.apertures) {
    const hall = data.areas.find(area => area.id === aperture.source_hall_id);
    if (!hall) continue;
    const hallBox = areaBox(hall), opening = aperture.outer_bounds_m, z = (opening.min[2] + opening.max[2]) / 2;
    const panels = [
      [hallBox.min.x, opening.min[0], hallBox.min.y, hallBox.max.y],
      [opening.max[0], hallBox.max.x, hallBox.min.y, hallBox.max.y],
      [opening.min[0], opening.max[0], hallBox.min.y, opening.min[1]],
      [opening.min[0], opening.max[0], opening.max[1], hallBox.max.y],
    ];
    panels.forEach((panel, index) => {
      const [x0 = 0, x1 = 0, y0 = 0, y1 = 0] = panel;
      if (x1 <= x0 || y1 <= y0) return;
      const mesh = new Mesh(new BoxGeometry(x1 - x0, y1 - y0, aperture.wall_thickness_m), material);
      mesh.position.copy(new Vector3((x0 + x1) / 2, (y0 + y1) / 2, z)); mesh.name = `${aperture.id}:context-panel:${index}`;
      mesh.userData.origin = 'conditional_wall_reconstruction'; mesh.userData.sourceHallId = hall.id;
      group.add(mesh);
    });
  }
  return group;
}
