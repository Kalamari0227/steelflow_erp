export type BFTransferPoint = readonly [number, number, number];
export type BFTransferPose = {
  readonly position_m: BFTransferPoint;
  readonly rotation_xyz_rad: BFTransferPoint;
};
export type BFTransferPrimitive = BFTransferPose & {
  readonly id: string;
  readonly role: string;
  readonly shape: 'box';
  readonly size_m: BFTransferPoint;
};

export const BF_TRANSFER_DESIGN = {
  revision: 'task7-bf-transfer-v1',
  status: 'CONDITIONAL_PROJECT_DESIGN',
  physical_admitted: false,
  path_admitted: false,
  wll_kg: null,
  throughput_kg_s: null,
  sample_size_m: [.02, .02, .02] as BFTransferPoint,
  source_hold_s: 461.930314559,
  native_gate: { node: 'charge_gate', clip_closed_s: 0, clip_open_s: 1.5, clip_return_s: 3, travel_m: .45 },
  grip: { kind: 'opposed_force_closing', axis: 'Z', friction_and_clamping_force: 'PENDING', mass_kg: null },
  sources: {
    charge_sha256: 'bd8dcd6862d5d6efd8862eb38875e47760686a4173fc4f90996c32d153f620ad',
    bf_sha256: 'ac75de1bc3e14a91620f3fb5cc7c9f0149dd5e27845d7c21b47e59d7569a29a9',
    topology_sha256: '3528d27d9c75ff50b9968b37f141d7d88ffc5963a7b7fdedeb5c03efdc0c65f6',
  },
} as const;

export function bfTransferBox(id: string, role: string, position_m: BFTransferPoint, size_m: BFTransferPoint, yaw = 0): BFTransferPrimitive {
  return { id: `bf-transfer:${id}`, role, shape: 'box', position_m, size_m, rotation_xyz_rad: [0, yaw, 0] };
}

const staticParts: BFTransferPrimitive[] = [
  bfTransferBox('rail', 'supported_monorail', [88.75, 13, 10.11], [62, .12, .18]),
  bfTransferBox('travel-rack', 'longitudinal_drive_rack', [88.75, 12.92, 10.11], [62, .04, .035]),
];
for (let index = 0; index < 7; index++) {
  const x = 58.75 + index * 10;
  staticParts.push(
    bfTransferBox(`support:${index}:foot`, 'grounded_foot', [x, .075, 14.5], [.55, .15, .55]),
    bfTransferBox(`support:${index}:column`, 'grounded_column', [x, 6.774, 14.5], [.18, 13.252, .18]),
    bfTransferBox(`support:${index}:crossmember`, 'connected_crossmember', [x, 13.3, 12.305], [.18, .2, 4.57]),
    bfTransferBox(`support:${index}:knee`, 'column_knee_connection', [x, 13.05, 14.25], [.18, .5, .5]),
    bfTransferBox(`support:${index}:rail-lug`, 'top_rail_support_lug', [x, 13.15, 10.11], [.12, .20, .08]),
  );
}

export type BFTransferMechanismPose = {
  readonly carriage_x_m: number;
  readonly head_y_m: number;
  readonly extension_m: number;
  readonly yaw_rad: number;
  readonly jaw_gap_m: number;
};

export function bfTransferHead(pose: BFTransferMechanismPose): BFTransferPoint {
  return [pose.carriage_x_m - pose.extension_m * Math.cos(pose.yaw_rad), pose.head_y_m, 10.11 + pose.extension_m * Math.sin(pose.yaw_rad)];
}

export function bfTransferMovingParts(pose: BFTransferMechanismPose): readonly BFTransferPrimitive[] {
  const { carriage_x_m: x, head_y_m: y, yaw_rad: yaw } = pose;
  const head = bfTransferHead(pose);
  const parts: BFTransferPrimitive[] = [];
  const local = (id: string, role: string, dx: number, dy: number, dz: number, size: BFTransferPoint) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    parts.push(bfTransferBox(id, role, [head[0] + dx * c + dz * s, y + dy, head[2] - dx * s + dz * c], size, yaw));
  };
  parts.push(
    bfTransferBox('trolley', 'captive_rail_trolley', [x, 12.74, 10.11], [.40, .08, .25]),
    bfTransferBox('trolley-drive', 'rack_pinion_motor', [x, 12.86, 10.11], [.22, .08, .035]),
    bfTransferBox('trolley-drive-mount', 'fixed_trolley_motor_mount', [x, 12.80, 10.11], [.16, .04, .035]),
    bfTransferBox('trolley-yoke:left', 'rail_capture_side_yoke', [x, 12.925, 10.00], [.40, .31, .035]),
    bfTransferBox('trolley-yoke:right', 'rail_capture_side_yoke', [x, 12.925, 10.22], [.40, .31, .035]),
    bfTransferBox('trolley-connection', 'trolley_mast_connection', [x, 12.65, 10.11], [.16, .18, .12]),
  );
  for (const sign of [-1, 1]) {
    parts.push(
      bfTransferBox(`rail-top-shoe:${sign}`, 'load_bearing_rail_top_contact', [x, 13.07, 10.11 + sign * .08875], [.36, .02, .0775]),
      bfTransferBox(`rail-bottom-shoe:${sign}`, 'captive_rail_bottom_contact', [x, 12.925, 10.11 + sign * .08875], [.36, .03, .0775]),
      bfTransferBox(`winch-beam:${sign}`, 'finite_winch_support_beam', [x, 12.50, 10.11 + sign * .12], [5.6, .08, .03]),
      bfTransferBox(`spreader-beam:${sign}`, 'finite_hoist_spreader_beam', [x, y + .36, 10.11 + sign * .12], [5.6, .04, .03]),
    );
    for (const end of [-1, 1]) {
      const anchorX = x + end * 2.7, anchorZ = 10.11 + sign * .12;
      const bottom = y + .38, top = 12.46;
      parts.push(
        bfTransferBox(`winch:${sign}:${end}`, 'powered_winch_drum_housing', [anchorX, 12.51, anchorZ], [.08, .10, .05]),
        bfTransferBox(`winch-motor:${sign}:${end}`, 'winch_gear_motor', [anchorX + end * .07, 12.51, anchorZ], [.06, .08, .05]),
        bfTransferBox(`rope:${sign}:${end}`, 'reeled_taut_hoist_line', [anchorX, (bottom + top) / 2, anchorZ], [.006, top - bottom, .006]),
      );
    }
  }
  parts.push(
    bfTransferBox('winch-frame', 'trolley_winch_beam_connection', [x, 12.62, 10.11], [.2, .24, .27]),
    bfTransferBox('spreader-crossmember', 'hoist_spreader_connection', [x, y + .36, 10.11], [.2, .04, .27]),
    bfTransferBox('lift-connection', 'spreader_ram_connection', [x, y + .265, 10.11], [.16, .15, .12]),
    bfTransferBox('ram-mount', 'rigid_ram_guide_mount', [x, y + .16, 10.11], [.26, .08, .16], yaw),
    bfTransferBox('ram-guide-bottom', 'open_ram_guide_bottom', [x, y + .0575, 10.11], [.32, .01, .09], yaw),
    bfTransferBox('ram-bearing-bottom', 'ram_lower_slide_contact', [x, y + .07, 10.11], [.2, .015, .035], yaw),
    bfTransferBox('ram-motor', 'ram_rack_pinion_drive', [x, y + .18, 10.11], [.08, .06, .08], yaw),
    bfTransferBox('ram-pinion', 'ram_rack_contact_pinion', [x, y + .1315, 10.11], [.04, .037, .025], yaw),
  );
  for (const sign of [-1, 1]) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    parts.push(
      bfTransferBox(`ram-guide-side:${sign}`, 'open_ram_side_guide', [x + sign * .035 * s, y + .09, 10.11 + sign * .035 * c], [.32, .065, .01], yaw),
      bfTransferBox(`ram-guide-top:${sign}`, 'slotted_ram_guide_top', [x + sign * .1 * c, y + .1225, 10.11 - sign * .1 * s], [.12, .01, .09], yaw),
      bfTransferBox(`ram-bearing-side:${sign}`, 'ram_side_slide_contact', [x + sign * .02375 * s, y + .09, 10.11 + sign * .02375 * c], [.2, .02, .0125], yaw),
    );
  }
  local('ram', 'finite_five_metre_ram', 2.5, .09, 0, [5, .025, .035]);
  local('ram-rack', 'finite_ram_drive_rack', 2.5, .108, 0, [5, .01, .025]);
  local('head-connection', 'ram_head_connection', -.008, .08875, 0, [.016, .0275, .035]);
  local('jaw-guide', 'open_opposed_jaw_slide_face', -.012, .065, 0, [.008, .02, .10]);
  local('clamp-screw', 'opposed_thread_clamp_spindle', .004, .061, 0, [.008, .008, .1]);
  local('clamp-motor', 'clamp_screw_motor', .004, .061, .065, [.026, .026, .03]);
  for (const sign of [-1, 1]) {
    const dz = sign * (pose.jaw_gap_m / 2 + .004);
    local(`jaw:${sign}`, 'sample_opposed_contact_jaw', 0, 0, dz, [.018, .014, .008]);
    local(`jaw-link:${sign}`, 'guided_jaw_stem', 0, .031, dz, [.008, .048, .008]);
    local(`jaw-nut:${sign}`, 'clamp_spindle_nut', .004, .061, dz, [.024, .012, .012]);
  }
  return parts;
}

export function buildBFTransferMeshes(sample: { readonly parts: readonly BFTransferPrimitive[] }): {
  readonly static: readonly BFTransferPrimitive[];
  readonly dynamic: readonly BFTransferPrimitive[];
} {
  return { static: staticParts, dynamic: sample.parts };
}
