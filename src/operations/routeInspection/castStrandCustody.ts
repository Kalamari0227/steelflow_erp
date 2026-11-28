import type { CastStrandVolumes } from './castStrandState';

export type CastStrandCustody = {
  readonly key: string;
  readonly volumes: () => CastStrandVolumes;
  readonly measuredVolume: () => number;
  readonly owner: () => string;
  readonly form: () => string;
  readonly onRevoke: () => void;
};
